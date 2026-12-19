import {
  ALL_FORMATS,
  AudioBufferSource,
  BlobSource,
  BufferTarget,
  canEncodeAudio,
  CanvasSink,
  CanvasSource,
  getFirstEncodableAudioCodec,
  getFirstEncodableVideoCodec,
  Input,
  Mp4OutputFormat,
  Output,
  Quality,
} from 'mediabunny';
import { clearDecodedAudioCache, renderMixedAudioForExport } from '../audio/audioMixer';
import { detectGunshotsOnTimeline } from '../audio/gunshotDetector';
import { getOverlayTimeAtMainTime } from '../timeline/trimLogic';
import type {
  AudioMixSettings,
  ExportProgress,
  ExportResolution,
  GunshotAnalysisResult,
  LogoOverlayInfo,
  LogoPlacement,
  OverlayPlacement,
  ShotTimerSettings,
  TrimSettings,
  VideoClipInfo,
} from '../types';
import {
  drawCompositeFrame,
  type LogoRenderSpec,
  type ShotTimerRenderSpec,
} from '../ui/compositorDraw';
import {
  createHdrToneMappedCanvasIterator,
  isVideoTrackHdrOrDolbyVision,
} from './hdrToneMapper';

type HwAccelPreference = 'no-preference' | 'prefer-hardware' | 'prefer-software';

function computeOutputDimensions(
  mainW: number,
  mainH: number,
  resolution: ExportResolution,
): { width: number; height: number } {
  let targetMaxLongEdge = Math.max(mainW, mainH);
  if (resolution === '1080p') {
    targetMaxLongEdge = Math.min(targetMaxLongEdge, 1920);
  } else if (resolution === '720p') {
    targetMaxLongEdge = Math.min(targetMaxLongEdge, 1280);
  }

  const currentLong = Math.max(mainW, mainH);
  const scale = currentLong > targetMaxLongEdge ? targetMaxLongEdge / currentLong : 1;

  // Ensure even dimensions required by hardware H.264 / YUV420 encoders
  const width = Math.max(2, Math.round((mainW * scale) / 2) * 2);
  const height = Math.max(2, Math.round((mainH * scale) / 2) * 2);
  return { width, height };
}

export function isRecoverableCodecError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  if (err instanceof DOMException && err.name === 'AbortError') return false;
  const name = 'name' in err && typeof err.name === 'string' ? err.name : '';
  const msg = 'message' in err && typeof err.message === 'string' ? err.message : String(err);
  return /decoder|decode|encoder|encode|encodingerror|invalidstate|operationerror|videodecoder|videoencoder|hardware|mediaserver/i.test(
    `${name} ${msg}`,
  );
}

/**
 * Suspends execution whenever `document.visibilityState !== 'visible'` (e.g. user switched to
 * another mobile app mid-export), waiting until the browser returns to the foreground plus a short
 * `settleMs` grace period so mobile GPU drivers (iOS VideoToolbox) restore hardware codec access.
 */
export async function waitForForegroundIfHidden(
  signal?: AbortSignal,
  settleMs = 450,
  onPausedInBackground?: () => void,
): Promise<boolean> {
  if (typeof document === 'undefined' || document.visibilityState === 'visible') {
    return false;
  }

  onPausedInBackground?.();

  await new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      document.removeEventListener('visibilitychange', onVis);
      signal?.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      cleanup();
      reject(new DOMException('Export canceled by user.', 'AbortError'));
    };
    const onVis = () => {
      if (document.visibilityState === 'visible') {
        cleanup();
        resolve();
      }
    };

    if (signal?.aborted) {
      onAbort();
      return;
    }
    document.addEventListener('visibilitychange', onVis);
    signal?.addEventListener('abort', onAbort, { once: true });
  });

  if (settleMs > 0) {
    await new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        clearTimeout(timer);
        reject(new DOMException('Export canceled by user.', 'AbortError'));
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      }, settleMs);
      if (signal?.aborted) {
        onAbort();
        return;
      }
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  return true;
}

function disposeInputSafe(inp: Input): void {
  try {
    if ('dispose' in inp && typeof (inp as { dispose?: () => void }).dispose === 'function') {
      (inp as { dispose: () => void }).dispose();
    } else if (typeof Symbol.dispose === 'symbol') {
      inp[Symbol.dispose]?.();
    }
  } catch {
    // Ignore disposal errors
  }
}

export interface ExportJobOptions {
  mainClip: VideoClipInfo;
  overlayClip?: VideoClipInfo | null;
  syncOffset: number;
  beepTimeMain?: number;
  placement: OverlayPlacement;
  logoClip?: LogoOverlayInfo | null;
  logoPlacement?: LogoPlacement;
  shotTimer?: ShotTimerSettings;
  trim: TrimSettings;
  audioMix: AudioMixSettings;
  resolution: ExportResolution;
  toneMapHdr?: boolean;
  signal?: AbortSignal;
  onProgress?: (progress: ExportProgress) => void;
}

export interface ExportJobResult {
  blob: Blob;
  gunshotAnalysis: GunshotAnalysisResult | null;
}

/**
 * Composites Main + Overlay clips (+ optional transparent Logo & export-only Shot Timer HUD)
 * at exact frame timestamps and mixes synced audio into a downloadable H.264/AAC `.mp4` Blob.
 */
export async function exportCombinedMp4(options: ExportJobOptions): Promise<ExportJobResult> {
  const {
    mainClip,
    overlayClip,
    syncOffset,
    beepTimeMain = 0,
    placement,
    logoClip,
    logoPlacement,
    shotTimer,
    trim,
    audioMix,
    resolution,
    signal,
    onProgress,
  } = options;

  const checkAbort = () => {
    if (signal?.aborted) {
      throw new DOMException('Export canceled by user.', 'AbortError');
    }
  };

  onProgress?.({
    phase: 'preparing',
    fraction: 0.02,
    renderedFrames: 0,
    totalFrames: 0,
    fps: 0,
    message: 'Initializing hardware MP4 encoders…',
  });

  // Give mobile/desktop OS video driver (e.g. iOS VideoToolbox) a brief tick to finish tearing
  // down suspended <video> preview decoder sessions before opening WebCodecs codecs.
  await new Promise<void>((r) => setTimeout(r, 80));
  checkAbort();

  const { width: outW, height: outH } = computeOutputDimensions(
    mainClip.width,
    mainClip.height,
    resolution,
  );
  const exportFps = Math.min(60, Math.max(24, Math.round(mainClip.fps || 30)));
  const frameDuration = 1 / exportFps;
  const exportDuration = Math.max(0.2, trim.end - trim.start);
  const totalFrames = Math.max(1, Math.round(exportDuration * exportFps));

  const probeFormat = new Mp4OutputFormat({ fastStart: 'in-memory' });
  const videoCodec = await getFirstEncodableVideoCodec(probeFormat.getSupportedVideoCodecs(), {
    width: outW,
    height: outH,
    quality: new Quality('high'),
  });

  if (!videoCodec) {
    throw new Error(
      'Your browser does not support WebCodecs MP4 video encoding at this resolution. Try Chrome, Edge, or Safari, or select 720p.',
    );
  }

  checkAbort();

  // Export-only Gunshot & Shot Timer calculation (never runs during live editing/preview)
  let gunshotAnalysis: GunshotAnalysisResult | null = null;
  if (shotTimer?.enabled) {
    onProgress?.({
      phase: 'preparing',
      fraction: 0.04,
      renderedFrames: 0,
      totalFrames,
      fps: 0,
      message: 'Detecting gunshots & final shot time from audio…',
    });
    await new Promise<void>((r) => setTimeout(r, 0));

    gunshotAnalysis = detectGunshotsOnTimeline({
      mainPcm: mainClip.pcmMono,
      mainSampleRate: mainClip.sampleRate,
      overlayPcm: overlayClip?.pcmMono ?? null,
      overlaySampleRate: overlayClip?.sampleRate ?? 48000,
      syncOffset,
      beepTimeMain,
      endTimeMain: Math.min(mainClip.duration, trim.end),
      preferOverlayAudio:
        Boolean(overlayClip) && !audioMix.mainEnabled && audioMix.overlayEnabled,
      sensitivity: shotTimer.sensitivity ?? 'normal',
    });
  }

  checkAbort();

  // Probe audio codec availability once; mix & immediately release large float32 AudioBuffers
  // inside the mux attempt so uncompressed audio does not stay pinned in RAM during video encoding.
  const wantAudio =
    (audioMix.mainEnabled && audioMix.mainVolume > 0.001) ||
    (Boolean(overlayClip) && audioMix.overlayEnabled && audioMix.overlayVolume > 0.001);

  let selectedAudioCodec: 'aac' | 'mp3' | null = null;
  if (wantAudio) {
    const audioConfigCheck = {
      numberOfChannels: 2,
      sampleRate: 48000,
      quality: new Quality('high'),
    };

    if (!(await canEncodeAudio('aac', audioConfigCheck))) {
      const { registerAacEncoder } = await import('@mediabunny/aac-encoder');
      registerAacEncoder();
    }

    selectedAudioCodec = (await getFirstEncodableAudioCodec(
      ['aac', 'mp3'],
      audioConfigCheck,
    )) as 'aac' | 'mp3' | null;
  }

  // Build monotonically non-decreasing timestamp schedules once
  const mainTimestamps = new Float64Array(totalFrames);
  const activeOverlayFrames = new Uint8Array(totalFrames);
  const overlayTimestamps: number[] = [];

  for (let i = 0; i < totalFrames; i++) {
    const tMain = Math.min(mainClip.duration, Math.max(0, trim.start + i * frameDuration));
    mainTimestamps[i] = tMain;

    if (overlayClip) {
      const tOv = getOverlayTimeAtMainTime(tMain, syncOffset, overlayClip.duration);
      if (tOv !== null) {
        activeOverlayFrames[i] = 1;
        overlayTimestamps.push(tOv);
      }
    }
  }

  const overlayAspect = overlayClip
    ? overlayClip.width / Math.max(1, overlayClip.height)
    : 16 / 9;
  const estOverlayWidth = overlayClip
    ? Math.min(
        overlayClip.width,
        Math.max(160, Math.ceil(outW * placement.widthRatio * 1.15)),
      )
    : 160;
  const enableToneMap = options.toneMapHdr !== false;

  const effectiveLogoPlacement: LogoPlacement | undefined =
    logoPlacement && !overlayClip && logoPlacement.anchor === 'overlay'
      ? { ...logoPlacement, anchor: 'main' }
      : logoPlacement;

  const logoRenderSpec: LogoRenderSpec | null =
    logoClip && effectiveLogoPlacement
      ? {
          source: logoClip.image,
          aspect: logoClip.width / Math.max(1, logoClip.height),
          placement: effectiveLogoPlacement,
        }
      : null;

  const runSingleVideoMuxAttempt = async (
    mainHwAccel: HwAccelPreference,
    overlayHwAccel: HwAccelPreference,
  ): Promise<ArrayBuffer> => {
    const mp4Format = new Mp4OutputFormat({ fastStart: 'in-memory' });
    const target = new BufferTarget();
    const output = new Output({
      format: mp4Format,
      target,
    });

    let audioSource: AudioBufferSource | null = null;
    if (wantAudio && selectedAudioCodec) {
      audioSource = new AudioBufferSource({
        codec: selectedAudioCodec,
        quality: new Quality('high'),
      });
      output.addAudioTrack(audioSource);
    }

    const compositeCanvas =
      typeof OffscreenCanvas !== 'undefined'
        ? new OffscreenCanvas(outW, outH)
        : Object.assign(document.createElement('canvas'), { width: outW, height: outH });
    const ctx = compositeCanvas.getContext('2d', { alpha: false }) as
      | CanvasRenderingContext2D
      | OffscreenCanvasRenderingContext2D
      | null;
    if (!ctx) {
      throw new Error('Could not create 2D compositing context for video export.');
    }

    const videoSource = new CanvasSource(compositeCanvas, {
      codec: videoCodec,
      quality: new Quality('high'),
      keyFrameInterval: 2,
    });
    output.addVideoTrack(videoSource, { frameRate: exportFps });

    const mainInput = new Input({
      formats: ALL_FORMATS,
      source: new BlobSource(mainClip.file),
    });
    const overlayInput = overlayClip
      ? new Input({
          formats: ALL_FORMATS,
          source: new BlobSource(overlayClip.file),
        })
      : null;

    type FrameYield = { canvas: HTMLCanvasElement | OffscreenCanvas; timestamp: number } | null;
    let mainIter: AsyncGenerator<FrameYield, void, unknown> | null = null;
    let overlayIter: AsyncGenerator<FrameYield, void, unknown> | null = null;
    let outputStarted = false;

    try {
      const [mainVideoTrack, overlayVideoTrack] = await Promise.all([
        mainInput.getPrimaryVideoTrack(),
        overlayInput ? overlayInput.getPrimaryVideoTrack() : Promise.resolve(null),
      ]);

      if (!mainVideoTrack || (overlayClip && !overlayVideoTrack)) {
        throw new Error('Video file must contain a decodable video track.');
      }

      const [mainHdrInfo, overlayHdrInfo] = await Promise.all([
        isVideoTrackHdrOrDolbyVision(mainVideoTrack, mainClip.file),
        overlayClip && overlayVideoTrack
          ? isVideoTrackHdrOrDolbyVision(overlayVideoTrack, overlayClip.file)
          : Promise.resolve({
              isHdr: false,
              isDolbyVision: false,
              transfer: null,
              primaries: null,
            }),
      ]);

      await output.start();
      outputStarted = true;

      if (audioSource) {
        onProgress?.({
          phase: 'audio',
          fraction: 0.06,
          renderedFrames: 0,
          totalFrames,
          fps: 0,
          message: overlayClip ? 'Mixing synchronized audio tracks…' : 'Preparing audio track…',
        });
        let mixedAudioBuffer: AudioBuffer | null = await renderMixedAudioForExport({
          mainFile: mainClip.file,
          overlayFile: overlayClip?.file ?? null,
          syncOffset,
          trimStart: trim.start,
          trimEnd: trim.end,
          mix: audioMix,
          sampleRate: 48000,
        });
        // Immediately drop cached decoded source AudioBuffers before video decoding starts
        clearDecodedAudioCache();

        if (mixedAudioBuffer) {
          await audioSource.add(mixedAudioBuffer);
          mixedAudioBuffer = null; // Free mixed float32 PCM right away
        }
        audioSource.close();
      }

      // Use poolSize: 2 to keep VRAM usage constant (~2 canvases instead of 600+) and
      // verifyKeyPackets: true to prevent stss/keyframe mismatch decoder errors on MOV/MP4 files.
      mainIter =
        enableToneMap && mainHdrInfo.isHdr
          ? createHdrToneMappedCanvasIterator(mainVideoTrack, mainTimestamps, {
              width: outW,
              height: outH,
              fit: 'contain',
              fallbackTransfer: mainHdrInfo.transfer,
              fallbackPrimaries: mainHdrInfo.primaries,
              hardwareAcceleration: mainHwAccel,
            })
          : new CanvasSink(mainVideoTrack, {
              width: outW,
              height: outH,
              fit: 'contain',
              poolSize: 2,
              decoderOptions: { hardwareAcceleration: mainHwAccel },
            }).canvasesAtTimestamps(mainTimestamps, { verifyKeyPackets: true });

      overlayIter =
        !overlayVideoTrack || overlayTimestamps.length === 0
          ? null
          : enableToneMap && overlayHdrInfo.isHdr
            ? createHdrToneMappedCanvasIterator(overlayVideoTrack, overlayTimestamps, {
                width: estOverlayWidth,
                fit: 'contain',
                fallbackTransfer: overlayHdrInfo.transfer,
                fallbackPrimaries: overlayHdrInfo.primaries,
                hardwareAcceleration: overlayHwAccel,
              })
            : new CanvasSink(overlayVideoTrack, {
                width: estOverlayWidth,
                poolSize: 2,
                decoderOptions: { hardwareAcceleration: overlayHwAccel },
              }).canvasesAtTimestamps(overlayTimestamps, { verifyKeyPackets: true });

      const startWall = performance.now();
      let lastMainCanvas: CanvasImageSource | null = null;
      let lastOverlayCanvas: CanvasImageSource | null = null;

      for (let i = 0; i < totalFrames; i++) {
        if (signal?.aborted) {
          throw new DOMException('Export canceled by user.', 'AbortError');
        }

        // Never invoke WebCodecs VideoDecoder/VideoEncoder while backgrounded on iOS/Android
        if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
          const pausedFrac = 0.1 + 0.85 * (i / totalFrames);
          await waitForForegroundIfHidden(signal, 450, () => {
            onProgress?.({
              phase: 'video',
              fraction: pausedFrac,
              renderedFrames: i,
              totalFrames,
              fps: 0,
              message: 'Paused in background — return to browser to continue export…',
            });
          });
        }

        const mainStep = await mainIter.next();
        if (!mainStep.done && mainStep.value) {
          lastMainCanvas = mainStep.value.canvas;
        }

        let overlayDrawable: CanvasImageSource | null = null;
        if (activeOverlayFrames[i] && overlayIter) {
          const ovStep = await overlayIter.next();
          if (!ovStep.done && ovStep.value) {
            lastOverlayCanvas = ovStep.value.canvas;
          }
          overlayDrawable = lastOverlayCanvas;
        }

        const shotTimerSpec: ShotTimerRenderSpec | null =
          shotTimer?.enabled && gunshotAnalysis
            ? {
                analysis: gunshotAnalysis,
                position: shotTimer.position,
                showSplits: shotTimer.showSplits !== false,
                splitsPosition: shotTimer.splitsPosition ?? 'with-timer',
                tMain: mainTimestamps[i],
              }
            : null;

        drawCompositeFrame(
          ctx,
          outW,
          outH,
          lastMainCanvas,
          overlayDrawable,
          overlayAspect,
          placement,
          logoRenderSpec,
          shotTimerSpec,
        );

        if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
          const pausedFrac = 0.1 + 0.85 * (i / totalFrames);
          await waitForForegroundIfHidden(signal, 450, () => {
            onProgress?.({
              phase: 'video',
              fraction: pausedFrac,
              renderedFrames: i,
              totalFrames,
              fps: 0,
              message: 'Paused in background — return to browser to continue export…',
            });
          });
        }

        await videoSource.add(i * frameDuration, frameDuration);

        if (i % 3 === 0 || i === totalFrames - 1) {
          const elapsedSec = Math.max(0.001, (performance.now() - startWall) / 1000);
          const currentFps = Math.round((i + 1) / elapsedSec);
          const videoFrac = (i + 1) / totalFrames;
          onProgress?.({
            phase: 'video',
            fraction: 0.1 + 0.85 * videoFrac,
            renderedFrames: i + 1,
            totalFrames,
            fps: currentFps,
            message: `Encoding frame ${i + 1} of ${totalFrames} (${currentFps} fps)…`,
          });
        }
      }

      videoSource.close();

      onProgress?.({
        phase: 'finalizing',
        fraction: 0.97,
        renderedFrames: totalFrames,
        totalFrames,
        fps: 0,
        message: 'Finalizing MP4 container (FastStart)…',
      });

      await output.finalize();
      outputStarted = false;

      if (!target.buffer) {
        throw new Error('MP4 muxer finished without producing an output buffer.');
      }

      return target.buffer;
    } catch (err) {
      await mainIter?.return?.().catch(() => {});
      await overlayIter?.return?.().catch(() => {});
      if (outputStarted) {
        await output.cancel().catch(() => {});
      }
      throw err;
    } finally {
      compositeCanvas.width = 1;
      compositeCanvas.height = 1;
      disposeInputSafe(mainInput);
      if (overlayInput) disposeInputSafe(overlayInput);
    }
  };

  // Foreground fallback tiers handle genuine dual-4K decoder contention, while background-induced
  // OS codec revocations (switching apps on iOS/Android) wait for foreground return without
  // burning foreground hardware tiers.
  const foregroundTiers: Array<{ main: HwAccelPreference; overlay: HwAccelPreference }> = [
    { main: 'no-preference', overlay: 'no-preference' },
    { main: 'no-preference', overlay: 'prefer-software' },
    { main: 'prefer-software', overlay: 'prefer-software' },
  ];
  const MAX_BACKGROUND_RECOVERIES = 15;

  let foregroundTierIdx = 0;
  let backgroundRecoveries = 0;
  let mp4Buffer: ArrayBuffer | null = null;
  let lastError: unknown = null;

  while (foregroundTierIdx < foregroundTiers.length) {
    checkAbort();
    await waitForForegroundIfHidden(signal, 450, () => {
      onProgress?.({
        phase: 'preparing',
        fraction: 0.09,
        renderedFrames: 0,
        totalFrames,
        fps: 0,
        message: 'Paused in background — return to browser to continue export…',
      });
    });

    let sawBgThisAttempt =
      typeof document !== 'undefined' && document.visibilityState !== 'visible';
    const onVisChange = () => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
        sawBgThisAttempt = true;
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisChange);
    }

    const tier = foregroundTiers[foregroundTierIdx]!;
    try {
      mp4Buffer = await runSingleVideoMuxAttempt(tier.main, tier.overlay);
      break;
    } catch (err) {
      lastError = err;
      const currentlyHidden =
        typeof document !== 'undefined' && document.visibilityState !== 'visible';
      const causedByBackgroundSwitch = sawBgThisAttempt || currentlyHidden;

      if (signal?.aborted || !isRecoverableCodecError(err)) {
        throw err;
      }

      if (causedByBackgroundSwitch) {
        backgroundRecoveries++;
        if (backgroundRecoveries > MAX_BACKGROUND_RECOVERIES) {
          throw new Error(
            'Export was interrupted too many times by switching apps. Please keep the browser open in front until export finishes.',
            { cause: err },
          );
        }

        onProgress?.({
          phase: 'preparing',
          fraction: 0.09,
          renderedFrames: 0,
          totalFrames,
          fps: 0,
          message: currentlyHidden
            ? 'Paused in background — return to browser to resume export…'
            : 'Resuming hardware video decoder after app switch…',
        });

        // Never spin retries while still backgrounded; wait for foreground + VideoToolbox settle
        const waitedForVis = await waitForForegroundIfHidden(signal, 500);
        if (!waitedForVis) {
          await new Promise<void>((r) => setTimeout(r, 450));
        }
        continue;
      }

      foregroundTierIdx++;
      if (foregroundTierIdx >= foregroundTiers.length) {
        throw err;
      }

      onProgress?.({
        phase: 'preparing',
        fraction: 0.09,
        renderedFrames: 0,
        totalFrames,
        fps: 0,
        message: 'Recovering hardware video decoder, retrying automatically…',
      });
      await new Promise<void>((r) => setTimeout(r, 300));
    } finally {
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisChange);
      }
    }
  }

  if (!mp4Buffer) {
    throw lastError instanceof Error ? lastError : new Error('MP4 export failed.');
  }

  onProgress?.({
    phase: 'done',
    fraction: 1,
    renderedFrames: totalFrames,
    totalFrames,
    fps: 0,
    message: 'MP4 export complete!',
  });

  return {
    blob: new Blob([mp4Buffer], { type: 'video/mp4' }),
    gunshotAnalysis,
  };
}

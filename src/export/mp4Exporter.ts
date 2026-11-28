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
import { renderMixedAudioForExport } from '../audio/audioMixer';
import { getOverlayTimeAtMainTime } from '../timeline/trimLogic';
import type {
  AudioMixSettings,
  ExportProgress,
  ExportResolution,
  LogoOverlayInfo,
  LogoPlacement,
  OverlayPlacement,
  TrimSettings,
  VideoClipInfo,
} from '../types';
import { drawCompositeFrame, type LogoRenderSpec } from '../ui/compositorDraw';
import {
  createHdrToneMappedCanvasIterator,
  isVideoTrackHdrOrDolbyVision,
} from './hdrToneMapper';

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

export interface ExportJobOptions {
  mainClip: VideoClipInfo;
  overlayClip: VideoClipInfo;
  syncOffset: number;
  placement: OverlayPlacement;
  logoClip?: LogoOverlayInfo | null;
  logoPlacement?: LogoPlacement;
  trim: TrimSettings;
  audioMix: AudioMixSettings;
  resolution: ExportResolution;
  toneMapHdr?: boolean;
  signal?: AbortSignal;
  onProgress?: (progress: ExportProgress) => void;
}

/**
 * Composites Main + Overlay clips (+ optional transparent Logo) at exact frame timestamps
 * and mixes synced audio into a downloadable H.264/AAC `.mp4` Blob using WebCodecs + Mediabunny.
 */
export async function exportCombinedMp4(options: ExportJobOptions): Promise<Blob> {
  const {
    mainClip,
    overlayClip,
    syncOffset,
    placement,
    logoClip,
    logoPlacement,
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

  const { width: outW, height: outH } = computeOutputDimensions(
    mainClip.width,
    mainClip.height,
    resolution,
  );
  const exportFps = Math.min(60, Math.max(24, Math.round(mainClip.fps || 30)));
  const frameDuration = 1 / exportFps;
  const exportDuration = Math.max(0.2, trim.end - trim.start);
  const totalFrames = Math.max(1, Math.round(exportDuration * exportFps));

  const mp4Format = new Mp4OutputFormat({ fastStart: 'in-memory' });
  const target = new BufferTarget();
  const output = new Output({
    format: mp4Format,
    target,
  });

  const videoCodec = await getFirstEncodableVideoCodec(mp4Format.getSupportedVideoCodecs(), {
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

  // Render sample-accurate mixed audio first via OfflineAudioContext
  onProgress?.({
    phase: 'audio',
    fraction: 0.06,
    renderedFrames: 0,
    totalFrames,
    fps: 0,
    message: 'Mixing synchronized audio tracks…',
  });

  const mixedAudioBuffer = await renderMixedAudioForExport({
    mainFile: mainClip.file,
    overlayFile: overlayClip.file,
    syncOffset,
    trimStart: trim.start,
    trimEnd: trim.end,
    mix: audioMix,
    sampleRate: 48000,
  });

  checkAbort();

  let audioSource: AudioBufferSource | null = null;
  if (mixedAudioBuffer) {
    const audioConfigCheck = {
      numberOfChannels: mixedAudioBuffer.numberOfChannels,
      sampleRate: mixedAudioBuffer.sampleRate,
      quality: new Quality('high'),
    };

    // Safari / iOS Safari / Firefox often lack native WebCodecs AAC encoding and would otherwise
    // fall back to Opus or ISO-PCM ('ipcm'), which Apple QuickTime / iPhone Photos play silently!
    // Registering @mediabunny/aac-encoder guarantees universal AAC-LC ('mp4a.40.2') audio in MP4.
    if (!(await canEncodeAudio('aac', audioConfigCheck))) {
      const { registerAacEncoder } = await import('@mediabunny/aac-encoder');
      registerAacEncoder();
    }

    const audioCodec = await getFirstEncodableAudioCodec(
      ['aac', 'mp3'],
      audioConfigCheck,
    );

    if (audioCodec) {
      audioSource = new AudioBufferSource({
        codec: audioCodec,
        quality: new Quality('high'),
      });
      output.addAudioTrack(audioSource);
    }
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
  const overlayInput = new Input({
    formats: ALL_FORMATS,
    source: new BlobSource(overlayClip.file),
  });

  try {
    const [mainVideoTrack, overlayVideoTrack] = await Promise.all([
      mainInput.getPrimaryVideoTrack(),
      overlayInput.getPrimaryVideoTrack(),
    ]);

    if (!mainVideoTrack || !overlayVideoTrack) {
      throw new Error('Both files must contain a decodable video track.');
    }

    // Size overlay decode sink near its actual PiP pixel width for faster decoding
    const overlayAspect = overlayClip.width / Math.max(1, overlayClip.height);
    const estOverlayWidth = Math.min(
      overlayClip.width,
      Math.max(160, Math.ceil(outW * placement.widthRatio * 1.15)),
    );

    const enableToneMap = options.toneMapHdr !== false;
    const [mainHdrInfo, overlayHdrInfo] = await Promise.all([
      isVideoTrackHdrOrDolbyVision(mainVideoTrack, mainClip.file),
      isVideoTrackHdrOrDolbyVision(overlayVideoTrack, overlayClip.file),
    ]);

    // Build monotonically non-decreasing timestamp schedules for sequential pre-decoded streaming
    const mainTimestamps = new Float64Array(totalFrames);
    const activeOverlayFrames = new Uint8Array(totalFrames);
    const overlayTimestamps: number[] = [];

    for (let i = 0; i < totalFrames; i++) {
      const tMain = Math.min(mainClip.duration, Math.max(0, trim.start + i * frameDuration));
      mainTimestamps[i] = tMain;

      const tOv = getOverlayTimeAtMainTime(tMain, syncOffset, overlayClip.duration);
      if (tOv !== null) {
        activeOverlayFrames[i] = 1;
        overlayTimestamps.push(tOv);
      }
    }

    await output.start();

    if (audioSource && mixedAudioBuffer) {
      await audioSource.add(mixedAudioBuffer);
      audioSource.close();
    }

    type FrameYield = { canvas: HTMLCanvasElement | OffscreenCanvas; timestamp: number } | null;

    const mainIter: AsyncGenerator<FrameYield, void, unknown> =
      enableToneMap && mainHdrInfo.isHdr
        ? createHdrToneMappedCanvasIterator(mainVideoTrack, mainTimestamps, {
            width: outW,
            height: outH,
            fit: 'contain',
            fallbackTransfer: mainHdrInfo.transfer,
            fallbackPrimaries: mainHdrInfo.primaries,
          })
        : new CanvasSink(mainVideoTrack, {
            width: outW,
            height: outH,
            fit: 'contain',
          }).canvasesAtTimestamps(mainTimestamps);

    const overlayIter: AsyncGenerator<FrameYield, void, unknown> | null =
      overlayTimestamps.length === 0
        ? null
        : enableToneMap && overlayHdrInfo.isHdr
          ? createHdrToneMappedCanvasIterator(overlayVideoTrack, overlayTimestamps, {
              width: estOverlayWidth,
              fit: 'contain',
              fallbackTransfer: overlayHdrInfo.transfer,
              fallbackPrimaries: overlayHdrInfo.primaries,
            })
          : new CanvasSink(overlayVideoTrack, {
              width: estOverlayWidth,
            }).canvasesAtTimestamps(overlayTimestamps);

    const logoRenderSpec: LogoRenderSpec | null =
      logoClip && logoPlacement
        ? {
            source: logoClip.image,
            aspect: logoClip.width / Math.max(1, logoClip.height),
            placement: logoPlacement,
          }
        : null;

    const startWall = performance.now();
    let lastMainCanvas: CanvasImageSource | null = null;
    let lastOverlayCanvas: CanvasImageSource | null = null;

    for (let i = 0; i < totalFrames; i++) {
      if (signal?.aborted) {
        await mainIter.return?.();
        await overlayIter?.return?.();
        await output.cancel();
        throw new DOMException('Export canceled by user.', 'AbortError');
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

      drawCompositeFrame(
        ctx,
        outW,
        outH,
        lastMainCanvas,
        overlayDrawable,
        overlayAspect,
        placement,
        logoRenderSpec,
      );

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

    if (!target.buffer) {
      throw new Error('MP4 muxer finished without producing an output buffer.');
    }

    onProgress?.({
      phase: 'done',
      fraction: 1,
      renderedFrames: totalFrames,
      totalFrames,
      fps: 0,
      message: 'MP4 export complete!',
    });

    return new Blob([target.buffer], { type: 'video/mp4' });
  } finally {
    for (const inp of [mainInput, overlayInput]) {
      if ('dispose' in inp && typeof (inp as { dispose?: () => void }).dispose === 'function') {
        (inp as { dispose: () => void }).dispose();
      } else if (typeof Symbol.dispose === 'symbol') {
        inp[Symbol.dispose]?.();
      }
    }
  }
}

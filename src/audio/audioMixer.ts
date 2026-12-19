import {
  ALL_FORMATS,
  AudioBufferSink,
  BlobSource,
  BufferTarget,
  EncodedAudioPacketSource,
  EncodedPacketSink,
  Input,
  Mp4OutputFormat,
  Output,
} from 'mediabunny';
import type { AudioMixSettings } from '../types';

let audioBufferCache = new WeakMap<File, Promise<AudioBuffer | null>>();

/**
 * Releases cached uncompressed stereo AudioBuffers before heavy WebCodecs video export
 * so mobile browsers (iOS Safari) have maximum RAM headroom.
 */
export function clearDecodedAudioCache(): void {
  audioBufferCache = new WeakMap<File, Promise<AudioBuffer | null>>();
}

function createEmptyAudioBuffer(channels: number, length: number, sampleRate: number): AudioBuffer {
  const safeCh = Math.max(1, Math.min(2, channels));
  const safeLen = Math.max(1, length);
  const offline = new OfflineAudioContext(safeCh, 1, sampleRate);
  return offline.createBuffer(safeCh, safeLen, sampleRate);
}

async function decodeArrayBufferWithWebAudio(rawBuffer: ArrayBuffer): Promise<AudioBuffer | null> {
  // 1. Try OfflineAudioContext first (no hardware audio output lock or max-context limit on iOS)
  try {
    const offline = new OfflineAudioContext(2, 1, 48000);
    const decoded = await offline.decodeAudioData(rawBuffer.slice(0));
    if (decoded && decoded.numberOfChannels > 0 && decoded.length > 0) {
      return decoded;
    }
  } catch {
    // Fall through to standard AudioContext
  }

  // 2. Fallback to default-sample-rate AudioContext (never pass forced sampleRate on iOS Safari)
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AudioCtx();
    try {
      const decoded = await ctx.decodeAudioData(rawBuffer.slice(0));
      if (decoded && decoded.numberOfChannels > 0 && decoded.length > 0) {
        return decoded;
      }
    } finally {
      await ctx.close().catch(() => {});
    }
  } catch {
    // Fall through
  }

  return null;
}

/**
 * Streams and decodes ONLY the audio track from a video container (MP4/MOV/WebM/MKV)
 * using Mediabunny, avoiding loading multi-hundred-MB video tracks into RAM and handling
 * multi-track iPhone .MOV files that Safari's raw decodeAudioData rejects.
 */
async function decodeAudioViaMediabunny(file: File): Promise<AudioBuffer | null> {
  const input = new Input({
    formats: ALL_FORMATS,
    source: new BlobSource(file),
  });

  try {
    const audioTrack = await input.getPrimaryAudioTrack();
    if (!audioTrack) return null;

    // Tier 1: Direct WebCodecs AudioBufferSink decode
    const canDec = await audioTrack.canDecode().catch(() => false);
    if (canDec) {
      const sink = new AudioBufferSink(audioTrack);
      const segments: { timestamp: number; buffer: AudioBuffer }[] = [];
      let sampleRate = 48000;
      let channels = 1;
      let maxEndSample = 0;

      for await (const wrapped of sink.buffers()) {
        const b = wrapped.buffer;
        if (segments.length === 0) {
          sampleRate = b.sampleRate;
          channels = Math.min(2, Math.max(1, b.numberOfChannels));
        }
        const t = Math.max(0, wrapped.timestamp);
        const endSample = Math.round(t * sampleRate) + b.length;
        if (endSample > maxEndSample) maxEndSample = endSample;
        segments.push({ timestamp: t, buffer: b });
      }

      if (maxEndSample > 0 && segments.length > 0) {
        const merged = createEmptyAudioBuffer(channels, maxEndSample, sampleRate);
        for (let ch = 0; ch < channels; ch++) {
          const dst = merged.getChannelData(ch);
          for (const seg of segments) {
            const srcCh = Math.min(ch, seg.buffer.numberOfChannels - 1);
            const src = seg.buffer.getChannelData(srcCh);
            const startIdx = Math.max(0, Math.round(seg.timestamp * sampleRate));
            const copyLen = Math.min(src.length, dst.length - startIdx);
            if (copyLen > 0) {
              dst.set(src.subarray(0, copyLen), startIdx);
            }
          }
        }
        return merged;
      }
    }

    // Tier 2: Lossless remux of ONLY the audio packets into a clean, tiny in-memory M4A/MP4
    // (strips HEVC video + QuickTime tmcd/mett tracks so iOS CoreAudio decodeAudioData succeeds)
    const codec = await audioTrack.getCodec();
    const decoderConfig = await audioTrack.getDecoderConfig().catch(() => null);
    const mp4Format = new Mp4OutputFormat({ fastStart: 'in-memory' });
    if (codec && mp4Format.getSupportedAudioCodecs().includes(codec)) {
      const target = new BufferTarget();
      const output = new Output({ format: mp4Format, target });
      const packetSource = new EncodedAudioPacketSource(codec);
      output.addAudioTrack(packetSource);
      await output.start();

      const packetSink = new EncodedPacketSink(audioTrack);
      let isFirst = true;
      for await (const pkt of packetSink.packets()) {
        if (isFirst) {
          await packetSource.add(
            pkt,
            decoderConfig ? { decoderConfig } : undefined,
          );
          isFirst = false;
        } else {
          await packetSource.add(pkt);
        }
      }
      packetSource.close();
      await output.finalize();

      if (target.buffer && target.buffer.byteLength > 0) {
        const decoded = await decodeArrayBufferWithWebAudio(target.buffer);
        if (decoded) return decoded;
      }
    }

    return null;
  } catch {
    return null;
  } finally {
    if ('dispose' in input && typeof (input as { dispose?: () => void }).dispose === 'function') {
      (input as { dispose: () => void }).dispose();
    } else if (typeof Symbol.dispose === 'symbol') {
      input[Symbol.dispose]?.();
    }
  }
}

/**
 * Decodes a media file's audio track into a Web Audio `AudioBuffer` (cached per File instance).
 * Uses Mediabunny demuxing/decoding first (ideal for iPhone .MOV & large MP4s), falling back
 * to full-file Web Audio `decodeAudioData`.
 */
export function decodeAudioBufferCached(file: File): Promise<AudioBuffer | null> {
  const existing = audioBufferCache.get(file);
  if (existing) return existing;

  const promise = (async (): Promise<AudioBuffer | null> => {
    const viaMediabunny = await decodeAudioViaMediabunny(file);
    if (viaMediabunny) return viaMediabunny;

    try {
      const arrayBuf = await file.arrayBuffer();
      return await decodeArrayBufferWithWebAudio(arrayBuf);
    } catch {
      return null;
    }
  })();

  audioBufferCache.set(file, promise);
  return promise;
}

/**
 * Mixes an AudioBuffer down to mono Float32Array at its sampleRate.
 */
export function audioBufferToMono(buffer: AudioBuffer): { pcm: Float32Array; sampleRate: number } {
  const { length, numberOfChannels, sampleRate } = buffer;
  if (numberOfChannels === 1) {
    return { pcm: new Float32Array(buffer.getChannelData(0)), sampleRate };
  }
  const mono = new Float32Array(length);
  const scale = 1 / numberOfChannels;
  for (let ch = 0; ch < numberOfChannels; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < length; i++) {
      mono[i] += data[i] * scale;
    }
  }
  return { pcm: mono, sampleRate };
}

function scheduleClipOnContext(
  ctx: BaseAudioContext,
  destination: AudioNode,
  buffer: AudioBuffer,
  clipStartOnMain: number,
  trimStart: number,
  exportDuration: number,
  gainValue: number,
): AudioBufferSourceNode | null {
  if (gainValue <= 0.0001 || exportDuration <= 0 || buffer.duration <= 0) return null;

  const clipOffset = trimStart - clipStartOnMain;
  let when = 0;
  let offset = 0;
  let playDur = 0;

  if (clipOffset >= 0) {
    if (clipOffset >= buffer.duration - 0.001) return null;
    when = 0;
    offset = Math.min(buffer.duration, Math.max(0, clipOffset));
    playDur = Math.min(exportDuration, buffer.duration - offset);
  } else {
    when = -clipOffset;
    if (when >= exportDuration - 0.001) return null;
    offset = 0;
    playDur = Math.min(buffer.duration, exportDuration - when);
  }

  if (playDur <= 0.001) return null;

  const source = ctx.createBufferSource();
  source.buffer = buffer;

  const gain = ctx.createGain();
  gain.gain.value = gainValue;

  source.connect(gain);
  gain.connect(destination);
  source.start(when, offset, Math.max(0.001, playDur));
  return source;
}

/**
 * Plays a short 3-second audible verification window centered around `beepTimeMain`
 * with BOTH tracks audible so the user can hear the synced beeps click in unison.
 */
export async function playSyncVerificationWindow(options: {
  mainFile: File;
  overlayFile: File;
  beepTimeMain: number;
  syncOffset: number;
  mainDuration: number;
  onEnded?: () => void;
}): Promise<{ stop: () => void }> {
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  // Create and resume AudioContext synchronously before awaiting decode so iOS preserves gesture unlock
  const ctx = new AudioCtx();
  if (ctx.state === 'suspended') {
    void ctx.resume();
  }

  const [mainBuf, overlayBuf] = await Promise.all([
    decodeAudioBufferCached(options.mainFile),
    decodeAudioBufferCached(options.overlayFile),
  ]);

  if (ctx.state === 'suspended') {
    await ctx.resume().catch(() => {});
  }

  const windowStart = Math.max(0, options.beepTimeMain - 1.1);
  const windowEnd = Math.min(options.mainDuration, options.beepTimeMain + 1.9);
  const duration = Math.max(0.5, windowEnd - windowStart);

  const sources: AudioBufferSourceNode[] = [];
  if (mainBuf) {
    const s = scheduleClipOnContext(ctx, ctx.destination, mainBuf, 0, windowStart, duration, 0.85);
    if (s) sources.push(s);
  }
  if (overlayBuf) {
    const s = scheduleClipOnContext(
      ctx,
      ctx.destination,
      overlayBuf,
      options.syncOffset,
      windowStart,
      duration,
      0.85,
    );
    if (s) sources.push(s);
  }

  let closed = false;
  const timer = window.setTimeout(() => {
    stop();
    options.onEnded?.();
  }, duration * 1000 + 100);

  const stop = () => {
    if (closed) return;
    closed = true;
    window.clearTimeout(timer);
    for (const s of sources) {
      try {
        s.stop();
      } catch {
        // Ignore already-stopped source
      }
    }
    void ctx.close().catch(() => {});
  };

  return { stop };
}

/**
 * Renders the sample-accurate trimmed and volume-mixed stereo AudioBuffer for MP4 export.
 */
export async function renderMixedAudioForExport(options: {
  mainFile: File;
  overlayFile?: File | null;
  syncOffset: number;
  trimStart: number;
  trimEnd: number;
  mix: AudioMixSettings;
  sampleRate?: number;
}): Promise<AudioBuffer | null> {
  const { mix, trimStart, trimEnd, syncOffset } = options;
  const exportDuration = Math.max(0.05, trimEnd - trimStart);
  const wantMain = mix.mainEnabled && mix.mainVolume > 0.001;
  const wantOverlay =
    Boolean(options.overlayFile) && mix.overlayEnabled && mix.overlayVolume > 0.001;

  if (!wantMain && !wantOverlay) {
    return null;
  }

  const [mainBuf, overlayBuf] = await Promise.all([
    wantMain ? decodeAudioBufferCached(options.mainFile) : Promise.resolve(null),
    wantOverlay && options.overlayFile
      ? decodeAudioBufferCached(options.overlayFile)
      : Promise.resolve(null),
  ]);

  if (!mainBuf && !overlayBuf) {
    return null;
  }

  const sr = options.sampleRate ?? 48000;
  const totalSamples = Math.max(1, Math.round(exportDuration * sr));
  const offline = new OfflineAudioContext(2, totalSamples, sr);

  if (mainBuf && wantMain) {
    scheduleClipOnContext(
      offline,
      offline.destination,
      mainBuf,
      0,
      trimStart,
      exportDuration,
      mix.mainVolume,
    );
  }

  if (overlayBuf && wantOverlay) {
    scheduleClipOnContext(
      offline,
      offline.destination,
      overlayBuf,
      syncOffset,
      trimStart,
      exportDuration,
      mix.overlayVolume,
    );
  }

  const rendered = await offline.startRendering();

  // Gentle soft-clipping guard if combined gain exceeds 0 dBFS
  for (let ch = 0; ch < rendered.numberOfChannels; ch++) {
    const data = rendered.getChannelData(ch);
    for (let i = 0; i < data.length; i++) {
      const x = data[i];
      if (x > 0.95) {
        data[i] = 0.95 + 0.05 * Math.tanh((x - 0.95) / 0.05);
      } else if (x < -0.95) {
        data[i] = -0.95 + 0.05 * Math.tanh((x + 0.95) / 0.05);
      }
    }
  }

  return rendered;
}

import { ALL_FORMATS, BlobSource, Input } from 'mediabunny';
import { isVideoTrackHdrOrDolbyVision } from '../export/hdrToneMapper';
import type { VideoClipInfo } from '../types';
import { audioBufferToMono, decodeAudioBufferCached } from './audioMixer';
import { computeWaveformPeaks } from './beepSync';

async function probeWithVideoElement(url: string): Promise<{
  duration: number;
  width: number;
  height: number;
}> {
  return new Promise((resolve, reject) => {
    const v = document.createElement('video');
    v.preload = 'metadata';
    v.muted = true;
    v.playsInline = true;
    v.setAttribute('playsinline', '');
    v.setAttribute('webkit-playsinline', '');
    const cleanup = () => {
      v.removeAttribute('src');
      v.load();
    };
    v.onloadedmetadata = () => {
      const duration = Number.isFinite(v.duration) ? v.duration : 0;
      const width = v.videoWidth || 1280;
      const height = v.videoHeight || 720;
      cleanup();
      resolve({ duration, width, height });
    };
    v.onerror = () => {
      cleanup();
      reject(new Error('Browser could not read video metadata.'));
    };
    v.src = url;
  });
}

/**
 * Inspects a user-supplied video File, extracting display dimensions (after rotation),
 * frame rate, duration, mono PCM audio for beep detection, and waveform peak envelope.
 */
export async function loadVideoClipInfo(file: File): Promise<VideoClipInfo> {
  const url = URL.createObjectURL(file);

  let width = 1280;
  let height = 720;
  let duration = 0;
  let fps = 30;
  let isHdr = false;
  let isDolbyVision = false;

  const input = new Input({
    formats: ALL_FORMATS,
    source: new BlobSource(file),
  });

  try {
    const [totalDur, videoTrack] = await Promise.all([
      input.computeDuration().catch(() => 0),
      input.getPrimaryVideoTrack().catch(() => null),
    ]);

    if (totalDur > 0) {
      duration = totalDur;
    }

    if (videoTrack) {
      const [dw, dh, stats, hdrInfo] = await Promise.all([
        videoTrack.getDisplayWidth().catch(() => 0),
        videoTrack.getDisplayHeight().catch(() => 0),
        videoTrack.computePacketStats(120).catch(() => null),
        isVideoTrackHdrOrDolbyVision(videoTrack, file),
      ]);
      isHdr = hdrInfo.isHdr;
      isDolbyVision = hdrInfo.isDolbyVision;
      if (dw > 0 && dh > 0) {
        width = dw;
        height = dh;
      }
      if (stats && Number.isFinite(stats.averagePacketRate) && stats.averagePacketRate >= 5) {
        fps = Math.min(60, Math.max(12, Math.round(stats.averagePacketRate * 100) / 100));
      }
    }

    if (duration <= 0 || width <= 0 || height <= 0) {
      const meta = await probeWithVideoElement(url);
      if (duration <= 0) duration = meta.duration;
      if (width <= 0) width = meta.width;
      if (height <= 0) height = meta.height;
    }
  } finally {
    if ('dispose' in input && typeof (input as { dispose?: () => void }).dispose === 'function') {
      (input as { dispose: () => void }).dispose();
    } else if (typeof Symbol.dispose === 'symbol') {
      input[Symbol.dispose]?.();
    }
  }

  // Unified cached decode (Mediabunny AudioBufferSink / audio-only remux / Web Audio)
  const decodedBuf = await decodeAudioBufferCached(file);
  const monoInfo = decodedBuf ? audioBufferToMono(decodedBuf) : null;

  const pcmMono = monoInfo?.pcm ?? null;
  const sampleRate = monoInfo?.sampleRate ?? 48000;
  const waveformPeaks = pcmMono ? computeWaveformPeaks(pcmMono, 1200) : null;

  return {
    file,
    url,
    name: file.name,
    duration,
    width,
    height,
    fps,
    isHdr,
    isDolbyVision,
    hasAudio: pcmMono !== null && pcmMono.length > 0,
    pcmMono,
    sampleRate,
    waveformPeaks,
  };
}

import { describe, expect, it } from 'vitest';
import {
  detectBeepCandidates,
  detectSingleVideoBeep,
  synchronizeByBeep,
} from '../src/audio/beepSync';
import {
  computeTrimRangeForMode,
  formatTimestamp,
  getOverlayTimeAtMainTime,
  parseTimestampInput,
} from '../src/timeline/trimLogic';

function createSyntheticClip(options: {
  durationSec: number;
  sampleRate: number;
  beepTimeSec: number;
  beepDurationSec: number;
  beepFreqHz: number;
  beepAmp: number;
  noiseAmp: number;
  seed: number;
  distractorClapTimeSec?: number;
  continuousHumHz?: number;
}): Float32Array {
  const {
    durationSec,
    sampleRate,
    beepTimeSec,
    beepDurationSec,
    beepFreqHz,
    beepAmp,
    noiseAmp,
    distractorClapTimeSec,
    continuousHumHz,
  } = options;
  const n = Math.round(durationSec * sampleRate);
  const out = new Float32Array(n);

  // Deterministic LCG pseudo-random broadband noise (speech/room simulation)
  let state = options.seed >>> 0;
  const rand = () => {
    state = (1664525 * state + 1013904223) >>> 0;
    return (state / 0xffffffff) * 2 - 1;
  };

  let prev = 0;
  for (let i = 0; i < n; i++) {
    const white = rand();
    prev = 0.75 * prev + 0.25 * white;
    out[i] = prev * noiseAmp;

    if (continuousHumHz) {
      out[i] += 0.08 * Math.sin((2 * Math.PI * continuousHumHz * i) / sampleRate);
    }
  }

  // Optional loud broadband clap/thud distractor (2x louder than the beep!)
  if (distractorClapTimeSec !== undefined) {
    const cStart = Math.round(distractorClapTimeSec * sampleRate);
    const cLen = Math.round(0.035 * sampleRate);
    for (let k = 0; k < cLen && cStart + k < n; k++) {
      const env = Math.exp((-5 * k) / cLen);
      out[cStart + k] += rand() * beepAmp * 2.0 * env;
    }
  }

  // Add electronic beep with realistic 3ms attack/release envelope
  const bStart = Math.round(beepTimeSec * sampleRate);
  const bLen = Math.round(beepDurationSec * sampleRate);
  const ramp = Math.max(1, Math.round(0.003 * sampleRate));
  for (let k = 0; k < bLen && bStart + k < n; k++) {
    let env = 1;
    if (k < ramp) env = k / ramp;
    else if (k > bLen - ramp) env = (bLen - k) / ramp;
    const t = k / sampleRate;
    out[bStart + k] += beepAmp * env * Math.sin(2 * Math.PI * beepFreqHz * t);
  }

  return out;
}

describe('Electronic Beep Synchronization', () => {
  const sampleRate = 44100;

  it('recovers positive syncOffset within 2.5ms amidst broadband noise and loud clap distractors', () => {
    const mainPcm = createSyntheticClip({
      durationSec: 6.0,
      sampleRate,
      beepTimeSec: 2.35,
      beepDurationSec: 0.14,
      beepFreqHz: 2450,
      beepAmp: 0.4,
      noiseAmp: 0.12,
      seed: 42,
      distractorClapTimeSec: 0.9,
      continuousHumHz: 1000,
    });

    const overlayPcm = createSyntheticClip({
      durationSec: 5.0,
      sampleRate,
      beepTimeSec: 0.82,
      beepDurationSec: 0.14,
      beepFreqHz: 2450,
      beepAmp: 0.25,
      noiseAmp: 0.1,
      seed: 999,
      distractorClapTimeSec: 3.4,
    });

    const expectedOffset = 2.35 - 0.82; // +1.530s
    const sync = synchronizeByBeep(mainPcm, overlayPcm, sampleRate);

    expect(Math.abs(sync.syncOffset - expectedOffset)).toBeLessThan(0.003);
    expect(Math.abs(sync.frequencyHz - 2450)).toBeLessThan(60);
    expect(sync.confidence).toBeGreaterThan(0.65);
  });

  it('recovers negative syncOffset when overlay beep occurs later than main beep', () => {
    const mainPcm = createSyntheticClip({
      durationSec: 5.0,
      sampleRate,
      beepTimeSec: 0.65,
      beepDurationSec: 0.1,
      beepFreqHz: 3200,
      beepAmp: 0.35,
      noiseAmp: 0.08,
      seed: 123,
    });

    const overlayPcm = createSyntheticClip({
      durationSec: 6.0,
      sampleRate,
      beepTimeSec: 2.9,
      beepDurationSec: 0.1,
      beepFreqHz: 3200,
      beepAmp: 0.35,
      noiseAmp: 0.08,
      seed: 456,
    });

    const expectedOffset = 0.65 - 2.9; // -2.250s
    const sync = synchronizeByBeep(mainPcm, overlayPcm, sampleRate);

    expect(Math.abs(sync.syncOffset - expectedOffset)).toBeLessThan(0.003);
    expect(Math.abs(sync.frequencyHz - 3200)).toBeLessThan(60);
  });

  it('pairs the shared beep frequency even if one clip also has a different tone', () => {
    const mainPcm = createSyntheticClip({
      durationSec: 5.0,
      sampleRate,
      beepTimeSec: 1.8,
      beepDurationSec: 0.12,
      beepFreqHz: 1850,
      beepAmp: 0.35,
      noiseAmp: 0.05,
      seed: 7,
    });
    // Add an unrelated 4100 Hz chime in main at 3.8s
    const extraStart = Math.round(3.8 * sampleRate);
    const extraLen = Math.round(0.12 * sampleRate);
    for (let k = 0; k < extraLen; k++) {
      mainPcm[extraStart + k] += 0.35 * Math.sin((2 * Math.PI * 4100 * k) / sampleRate);
    }

    const overlayPcm = createSyntheticClip({
      durationSec: 5.0,
      sampleRate,
      beepTimeSec: 1.1,
      beepDurationSec: 0.12,
      beepFreqHz: 1850,
      beepAmp: 0.35,
      noiseAmp: 0.05,
      seed: 8,
    });

    const cands = detectBeepCandidates(mainPcm, sampleRate);
    expect(cands.length).toBeGreaterThanOrEqual(2);

    const sync = synchronizeByBeep(mainPcm, overlayPcm, sampleRate);
    expect(Math.abs(sync.syncOffset - (1.8 - 1.1))).toBeLessThan(0.003);
    expect(Math.abs(sync.frequencyHz - 1850)).toBeLessThan(60);
  });

  it('detects the start beep accurately on a single Main video without an Overlay video', () => {
    const singleMainPcm = createSyntheticClip({
      durationSec: 8.0,
      sampleRate,
      beepTimeSec: 3.42,
      beepDurationSec: 0.14,
      beepFreqHz: 2950,
      beepAmp: 0.35,
      noiseAmp: 0.1,
      seed: 77,
      distractorClapTimeSec: 1.15,
      continuousHumHz: 950,
    });

    const singleSync = detectSingleVideoBeep(singleMainPcm, sampleRate);
    expect(singleSync.method).toBe('auto');
    expect(singleSync.syncOffset).toBe(0);
    expect(Math.abs(singleSync.beepTimeMain - 3.42)).toBeLessThan(0.01);
    expect(Math.abs(singleSync.frequencyHz - 2950)).toBeLessThan(60);
    expect(singleSync.confidence).toBeGreaterThan(0.5);
  });

  it('falls back cleanly to 0s when a single Main video contains no electronic beep', () => {
    const silentPcm = new Float32Array(sampleRate * 3);
    const singleSync = detectSingleVideoBeep(silentPcm, sampleRate);
    expect(singleSync.beepTimeMain).toBe(0);
    expect(singleSync.confidence).toBe(0);
    expect(singleSync.syncOffset).toBe(0);
  });
});

describe('Timeline Trim Logic', () => {
  const bounds = {
    mainDuration: 12.0,
    overlayDuration: 7.0,
    syncOffset: 3.0, // Overlay spans [3.0, 10.0] on main timeline
    beepTimeMain: 4.2,
  };

  it('computes full-main, overlap-only, from-beep, and custom trim ranges accurately', () => {
    const full = computeTrimRangeForMode('full-main', bounds);
    expect(full.start).toBe(0);
    expect(full.end).toBe(12);

    const overlap = computeTrimRangeForMode('overlap-only', bounds);
    expect(overlap.start).toBe(3);
    expect(overlap.end).toBe(10);

    const fromBeep = computeTrimRangeForMode('from-beep', bounds, { beepPreRoll: 0.5 });
    expect(fromBeep.start).toBeCloseTo(3.7, 3);
    expect(fromBeep.end).toBe(12);

    const custom = computeTrimRangeForMode('custom', bounds, { start: 2.5, end: 8.25 });
    expect(custom.start).toBe(2.5);
    expect(custom.end).toBe(8.25);
  });

  it('maps main timeline time to active overlay time and returns null outside bounds', () => {
    expect(getOverlayTimeAtMainTime(2.5, 3.0, 7.0)).toBeNull();
    expect(getOverlayTimeAtMainTime(4.2, 3.0, 7.0)).toBeCloseTo(1.2, 5);
    expect(getOverlayTimeAtMainTime(10.5, 3.0, 7.0)).toBeNull();
  });

  it('formats and parses timestamps cleanly', () => {
    expect(formatTimestamp(65.432)).toBe('01:05.432');
    expect(parseTimestampInput('01:05.432')).toBeCloseTo(65.432, 4);
    expect(parseTimestampInput('12.5')).toBeCloseTo(12.5, 4);
  });
});

import { describe, expect, it } from 'vitest';
import { detectGunshotsOnTimeline } from '../src/audio/gunshotDetector';
import { computeShotTimerFrameState } from '../src/ui/compositorDraw';

/**
 * Synthesizes realistic shooting-range audio with:
 * - Ambient wind/room noise
 * - Electronic start beep (and optional par-time beep)
 * - Broadband supersonic gunshot shockwaves with 35ms muzzle-blast body, AGC ducking on fast
 *   double-taps, indoor wall reflections (+32ms, +68ms), optional +135ms downrange backstop echoes,
 *   optional short 4ms mechanical slide-rack / reload clicks, and optional steel target rings.
 */
function buildRangeAudioScenario(options: {
  durationSec: number;
  sampleRate: number;
  beepTimeSec: number;
  shotTimesSec: number[];
  shotGains?: number[];
  parBeepTimeSec?: number;
  includeIndoorEchoes?: boolean;
  includeBackstopEchoes?: boolean;
  slideClickTimesSec?: number[];
  includeSteelRingAt?: number[];
  seed?: number;
}): Float32Array {
  const {
    durationSec,
    sampleRate,
    beepTimeSec,
    shotTimesSec,
    shotGains,
    parBeepTimeSec,
    includeIndoorEchoes = true,
    includeBackstopEchoes = false,
    slideClickTimesSec = [],
    includeSteelRingAt = [],
  } = options;

  const n = Math.round(durationSec * sampleRate);
  const pcm = new Float32Array(n);

  let rng = (options.seed ?? 1337) >>> 0;
  const rand = () => {
    rng = (1664525 * rng + 1013904223) >>> 0;
    return (rng / 0xffffffff) * 2 - 1;
  };

  // Ambient range noise
  let lowNoise = 0;
  for (let i = 0; i < n; i++) {
    lowNoise = 0.88 * lowNoise + 0.12 * rand();
    pcm[i] = lowNoise * 0.015;
  }

  const addBeep = (startSec: number, durSec: number, freqHz: number) => {
    const s0 = Math.round(startSec * sampleRate);
    const len = Math.round(durSec * sampleRate);
    for (let k = 0; k < len && s0 + k < n; k++) {
      pcm[s0 + k] += 0.55 * Math.sin((2 * Math.PI * freqHz * k) / sampleRate);
    }
  };

  // Start beep (0.22s long at 2600 Hz — overlaps into post-beep window!)
  addBeep(beepTimeSec, 0.22, 2600);
  if (parBeepTimeSec !== undefined) {
    addBeep(parBeepTimeSec, 0.25, 2600);
  }

  const addImpulse = (tSec: number, amp: number, decayMs: number, durSec = 0.095) => {
    const s0 = Math.round(tSec * sampleRate);
    const len = Math.round(durSec * sampleRate);
    for (let k = 0; k < len && s0 + k < n; k++) {
      if (s0 + k < 0) continue;
      const ms = (k / sampleRate) * 1000;
      const env = ms < 1.2 ? ms / 1.2 : Math.exp(-(ms - 1.2) / decayMs);
      // Broadband white shockwave + low-mid muzzle blast lobe
      const blast =
        0.68 * rand() +
        0.22 * Math.sin((2 * Math.PI * 950 * k) / sampleRate) +
        0.1 * Math.sin((2 * Math.PI * 1450 * k) / sampleRate);
      pcm[s0 + k] += amp * env * blast;
    }
  };

  // Add gunshots with realistic broadband N-wave shock + exponential tail + AGC compression on fast splits
  for (let idx = 0; idx < shotTimesSec.length; idx++) {
    const tShot = shotTimesSec[idx];
    const prevShot = idx > 0 ? shotTimesSec[idx - 1] : -10;
    const split = tShot - prevShot;
    const defaultAgcGain = split < 0.25 ? 0.6 : 0.95;
    const gain = shotGains?.[idx] ?? defaultAgcGain;

    addImpulse(tShot, gain, 13);

    if (includeIndoorEchoes) {
      // Strong concrete wall reflections at +32ms and +68ms (modeled on real indoor range audio)
      addImpulse(tShot + 0.032, gain * 0.55, 16);
      addImpulse(tShot + 0.068, gain * 0.44, 18);
    }

    if (includeBackstopEchoes) {
      // Attenuated downrange backstop tunnel reflection at +130ms
      addImpulse(tShot + 0.13, gain * 0.22, 14);
    }
  }

  // Add short 3-4ms mechanical slide-rack / magazine reload clicks
  for (const tClick of slideClickTimesSec) {
    addImpulse(tClick, 0.72, 1.8, 0.014);
  }

  // Add downrange metallic steel target ring ("clang" at 2150 Hz + 4310 Hz)
  for (const tSteel of includeSteelRingAt) {
    const s0 = Math.round(tSteel * sampleRate);
    const len = Math.round(0.18 * sampleRate);
    for (let k = 0; k < len && s0 + k < n; k++) {
      const env = Math.exp((-k / sampleRate) * 18);
      const ring =
        0.7 * Math.sin((2 * Math.PI * 2150 * k) / sampleRate) +
        0.3 * Math.sin((2 * Math.PI * 4310 * k) / sampleRate);
      pcm[s0 + k] += 0.28 * env * ring;
    }
  }

  // Hard mic brickwall clip at [-1, 1]
  for (let i = 0; i < n; i++) {
    pcm[i] = Math.max(-1, Math.min(1, pcm[i]));
  }

  return pcm;
}

describe('Acoustic Gunshot Detector & Final Shot Timer Stop', () => {
  const sr = 48000;

  it('accurately counts 6 shots including fast 0.14s double-taps while rejecting echoes, steel rings, and par-time beeps', () => {
    const beepTime = 1.2;
    const trueShots = [
      beepTime + 1.05, // 2.25s (Shot 1)
      beepTime + 1.19, // 2.39s (Shot 2 - fast 0.14s split under AGC ducking!)
      beepTime + 1.62, // 2.82s (Shot 3 - target transition)
      beepTime + 1.77, // 2.97s (Shot 4 - 0.15s split)
      beepTime + 2.25, // 3.45s (Shot 5 - target transition)
      beepTime + 2.40, // 3.60s (Shot 6 - final shot! Final elapsed = 2.40s)
    ];

    const pcm = buildRangeAudioScenario({
      durationSec: 6.0,
      sampleRate: sr,
      beepTimeSec: beepTime,
      shotTimesSec: trueShots,
      parBeepTimeSec: 5.2,
      includeIndoorEchoes: true,
      includeBackstopEchoes: true,
      includeSteelRingAt: [trueShots[5] + 0.135],
    });

    const res = detectGunshotsOnTimeline({
      mainPcm: pcm,
      mainSampleRate: sr,
      syncOffset: 0,
      beepTimeMain: beepTime,
      endTimeMain: 6.0,
    });

    expect(res.shots.length).toBe(6);
    for (let i = 0; i < trueShots.length; i++) {
      expect(Math.abs(res.shots[i].time - trueShots[i])).toBeLessThan(0.015);
    }
    expect(res.lastShotTime).not.toBeNull();
    expect(Math.abs(res.lastShotTime! - 3.6)).toBeLessThan(0.015);
    expect(Math.abs(res.finalElapsedSec! - 2.4)).toBeLessThan(0.015);
  });

  it('never double-counts shots when mainPcm and hat-cam overlayPcm have a 110ms arrival offset and reload clicks', () => {
    const beepTime = 2.08;
    const trueMainShots = [4.34, 4.79, 5.16, 6.29, 6.53, 11.95, 18.60, 22.90];
    // Hat-mounted overlay camera hears muzzle blasts 110ms shifted and loud close-up reload clicks at 20.7s-21.7s
    const shiftedOverlayShots = trueMainShots.map((t) => t - 0.11);

    const mainPcm = buildRangeAudioScenario({
      durationSec: 23.2,
      sampleRate: sr,
      beepTimeSec: beepTime,
      shotTimesSec: trueMainShots,
      includeIndoorEchoes: true,
      includeBackstopEchoes: true,
      seed: 101,
    });

    const overlayPcm = buildRangeAudioScenario({
      durationSec: 23.2,
      sampleRate: sr,
      beepTimeSec: beepTime,
      shotTimesSec: shiftedOverlayShots,
      includeIndoorEchoes: true,
      slideClickTimesSec: [20.73, 21.08, 21.25, 21.73],
      seed: 202,
    });

    const res = detectGunshotsOnTimeline({
      mainPcm,
      mainSampleRate: sr,
      overlayPcm,
      overlaySampleRate: sr,
      syncOffset: 0,
      beepTimeMain: beepTime,
      endTimeMain: 23.2,
    });

    expect(res.shots.length).toBe(trueMainShots.length);
    for (let i = 0; i < trueMainShots.length; i++) {
      expect(Math.abs(res.shots[i].time - trueMainShots[i])).toBeLessThan(0.015);
    }
    expect(Math.abs(res.finalElapsedSec! - (22.9 - beepTime))).toBeLessThan(0.015);

    // Even if user explicitly selects the hat-cam track (preferOverlayAudio), 35ms blast body
    // filtering rejects all 4 short reload slide clicks and still counts exactly 8 shots!
    const ovRes = detectGunshotsOnTimeline({
      mainPcm,
      mainSampleRate: sr,
      overlayPcm,
      overlaySampleRate: sr,
      syncOffset: 0,
      beepTimeMain: beepTime,
      endTimeMain: 23.2,
      preferOverlayAudio: true,
    });
    expect(ovRes.shots.length).toBe(trueMainShots.length);
  });

  it('supports strict sensitivity to ignore quieter adjacent-bay gunshots', () => {
    const beepTime = 1.0;
    // 4 primary shooter shots (0.95 gain) + 2 distant neighboring-bay pops (0.36 gain)
    const allShots = [2.2, 2.7, 3.4, 4.1, 4.9, 5.5];
    const gains = [0.95, 0.95, 0.36, 0.95, 0.35, 0.95];

    const pcm = buildRangeAudioScenario({
      durationSec: 6.5,
      sampleRate: sr,
      beepTimeSec: beepTime,
      shotTimesSec: allShots,
      shotGains: gains,
      includeIndoorEchoes: true,
    });

    const strictRes = detectGunshotsOnTimeline({
      mainPcm: pcm,
      mainSampleRate: sr,
      syncOffset: 0,
      beepTimeMain: beepTime,
      endTimeMain: 6.5,
      sensitivity: 'strict',
    });

    expect(strictRes.shots.length).toBe(4);
    expect(Math.abs(strictRes.lastShotTime! - 5.5)).toBeLessThan(0.015);
  });

  it('returns 0 shots and null finalElapsedSec when clip only contains beep and ambient noise', () => {
    const pcm = buildRangeAudioScenario({
      durationSec: 4.0,
      sampleRate: sr,
      beepTimeSec: 1.0,
      shotTimesSec: [],
      parBeepTimeSec: 3.0,
      slideClickTimesSec: [],
    });

    const res = detectGunshotsOnTimeline({
      mainPcm: pcm,
      mainSampleRate: sr,
      syncOffset: 0,
      beepTimeMain: 1.0,
      endTimeMain: 4.0,
    });

    expect(res.shots.length).toBe(0);
    expect(res.lastShotTime).toBeNull();
    expect(res.finalElapsedSec).toBeNull();
  });

  it('computes standby, running seconds, shot counts, and stopped clock state at last shot', () => {
    const analysis = {
      beepTimeMain: 1.5,
      shots: [
        { time: 2.55, elapsedFromBeep: 1.05, split: 1.05, strength: 0.9 },
        { time: 2.71, elapsedFromBeep: 1.21, split: 0.16, strength: 0.7 },
        { time: 3.40, elapsedFromBeep: 1.90, split: 0.69, strength: 1.0 },
      ],
      lastShotTime: 3.40,
      finalElapsedSec: 1.90,
    };

    const pre = computeShotTimerFrameState(0.8, analysis);
    expect(pre.status).toBe('standby');
    expect(pre.displaySeconds).toBe(0);
    expect(pre.shotCount).toBe(0);

    const mid = computeShotTimerFrameState(3.0, analysis);
    expect(mid.status).toBe('running');
    expect(mid.displaySeconds).toBeCloseTo(1.5, 3);
    expect(mid.shotCount).toBe(2);
    expect(mid.latestSplitLabel).toBe('SPLIT 0.16s');

    const post = computeShotTimerFrameState(5.2, analysis);
    expect(post.status).toBe('stopped');
    expect(post.displaySeconds).toBeCloseTo(1.9, 3);
    expect(post.formattedTime).toBe('1.90s');
    expect(post.shotCount).toBe(3);
  });

  it('maintains a rolling last-4 FIFO Shot Splits table (appending newest at bottom, evicting oldest from top)', () => {
    const analysis = {
      beepTimeMain: 1.0,
      shots: [
        { time: 3.27, elapsedFromBeep: 2.27, split: 2.27, strength: 0.9 }, // 1ST: 2.27 / 2.27 ('first')
        { time: 3.83, elapsedFromBeep: 2.83, split: 0.56, strength: 0.9 }, // #2:  0.56 / 2.83 ('fast')
        { time: 4.99, elapsedFromBeep: 3.99, split: 1.16, strength: 0.9 }, // #3:  1.16 / 3.99 ('slow')
        { time: 5.56, elapsedFromBeep: 4.56, split: 0.57, strength: 0.9 }, // #4:  0.57 / 4.56 ('normal')
        { time: 5.80, elapsedFromBeep: 4.80, split: 0.24, strength: 1.0 }, // #5:  0.24 / 4.80 ('fast' - evicts 1ST!)
        { time: 6.25, elapsedFromBeep: 5.25, split: 0.45, strength: 0.9 }, // #6:  0.45 / 5.25 ('normal' - evicts #2!)
      ],
      lastShotTime: 6.25,
      finalElapsedSec: 5.25,
    };

    // Before 1st shot -> 0 rows
    expect(computeShotTimerFrameState(2.0, analysis).visibleSplits).toEqual([]);

    // After 2nd shot -> 2 rows: [1ST, #2]
    const after2 = computeShotTimerFrameState(4.0, analysis).visibleSplits;
    expect(after2.map((r) => r.shotLabel)).toEqual(['1ST', '#2']);
    expect(after2[0].tone).toBe('first');
    expect(after2[1].isLatest).toBe(true);

    // After 4th shot -> 4 rows matching reference photo: [1ST (first), #2 (fast), #3 (slow), #4 (normal)]
    const after4 = computeShotTimerFrameState(5.6, analysis).visibleSplits;
    expect(after4.map((r) => [r.shotLabel, r.splitText, r.totalText, r.tone])).toEqual([
      ['1ST', '2.27', '2.27', 'first'],
      ['#2', '0.56', '2.83', 'fast'],
      ['#3', '1.16', '3.99', 'slow'],
      ['#4', '0.57', '4.56', 'normal'],
    ]);

    // After 5th shot -> 1ST evicted from top, #5 added at bottom: [#2, #3, #4, #5]
    const after5 = computeShotTimerFrameState(5.9, analysis).visibleSplits;
    expect(after5.map((r) => r.shotLabel)).toEqual(['#2', '#3', '#4', '#5']);
    expect(after5[3]).toMatchObject({
      shotLabel: '#5',
      splitText: '0.24',
      totalText: '4.80',
      tone: 'fast',
      isLatest: true,
    });

    // After 6th shot -> #2 evicted from top, #6 added at bottom: [#3, #4, #5, #6]
    const after6 = computeShotTimerFrameState(7.0, analysis).visibleSplits;
    expect(after6.map((r) => r.shotLabel)).toEqual(['#3', '#4', '#5', '#6']);
    expect(after6[3].shotLabel).toBe('#6');
    expect(after6[3].isLatest).toBe(true);
  });
});

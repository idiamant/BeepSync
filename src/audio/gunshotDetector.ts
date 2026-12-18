import type {
  DetectedShot,
  GunshotAnalysisResult,
  GunshotSensitivity,
} from '../types';
import { fftRadix2 } from './beepSync';

export interface GunshotDetectInput {
  mainPcm: Float32Array | null;
  mainSampleRate: number;
  overlayPcm?: Float32Array | null;
  overlaySampleRate?: number;
  /** syncOffset = beepTimeMain - beepTimeOverlay (t_overlay = t_main - syncOffset) */
  syncOffset: number;
  /** Timestamp of the start beep on the Main Video timeline */
  beepTimeMain: number;
  /** Upper bound on Main Video timeline to scan (e.g. Math.min(mainDuration, trimEnd)) */
  endTimeMain: number;
  /**
   * When true (e.g. user muted Main audio and enabled Overlay audio), prefer analyzing
   * overlayPcm as the single primary gunshot track; otherwise prefer mainPcm.
   * Never merges two spatially separated microphones sample-by-sample, preventing dual-mic
   * time-of-flight / sync-offset double-counting.
   */
  preferOverlayAudio?: boolean;
  /** Detection sensitivity preset (defaults to 'normal', tuned on indoor & outdoor range audio) */
  sensitivity?: GunshotSensitivity;
}

interface SensitivityPreset {
  minTrackSnr: number;
  /** Hard physical refractory dead-time (blocks indoor wall/ceiling/floor reflections) */
  minRefractorySec: number;
  /** End of secondary berm/backstop echo verification zone */
  echoZoneEndSec: number;
  /** Minimum 1ms shockwave onset attack ratio */
  minAttack: number;
  /** Minimum attack ratio required inside [minRefractorySec .. echoZoneEndSec) */
  echoZoneMinAttack: number;
  /** Minimum 1ms high-passed shockwave power relative to stage reference shot */
  minShockRatio: number;
  /** Minimum 35ms broadband muzzle-blast body power relative to stage reference shot */
  minBody35Ratio: number;
  /** Minimum 35ms blast power relative to immediately preceding shot inside echoZone */
  echoZoneBodyRatio: number;
}

const SENSITIVITY_PRESETS: Record<GunshotSensitivity, SensitivityPreset> = {
  normal: {
    minTrackSnr: 14,
    minRefractorySec: 0.105,
    echoZoneEndSec: 0.215,
    minAttack: 6.0,
    echoZoneMinAttack: 13.0,
    minShockRatio: 0.11,
    minBody35Ratio: 0.15,
    echoZoneBodyRatio: 0.22,
  },
  strict: {
    minTrackSnr: 18,
    minRefractorySec: 0.125,
    echoZoneEndSec: 0.245,
    minAttack: 10.0,
    echoZoneMinAttack: 20.0,
    minShockRatio: 0.20,
    minBody35Ratio: 0.25,
    echoZoneBodyRatio: 0.30,
  },
  high: {
    minTrackSnr: 11,
    minRefractorySec: 0.09,
    echoZoneEndSec: 0.18,
    minAttack: 4.5,
    echoZoneMinAttack: 8.5,
    minShockRatio: 0.06,
    minBody35Ratio: 0.075,
    echoZoneBodyRatio: 0.14,
  },
};

interface TrackEnvelope1kHz {
  /** Instantaneous 1ms high-passed shockwave power (>750 Hz) */
  hpEnergy: Float32Array;
  /** Prefix sum of hpEnergy for O(1) window means */
  hpPrefix: Float64Array;
  /** Prefix sum of raw broadband 1ms power for O(1) 35ms muzzle-blast body energy */
  rawPrefix: Float64Array;
  /** Impulsive attack ratio ([k..k+4ms] peak / [k-22ms..k-3ms] pre-onset floor) */
  attack: Float32Array;
  /** Reference 99.9th-percentile 1ms high-passed power */
  refPeak: number;
  /** Median ambient background 1ms high-passed power */
  noiseFloor: number;
}

const ENV_RATE = 1000; // 1 ms resolution

/**
 * 1st-order high-pass filter (~750 Hz cutoff) to strip wind buffeting, footsteps, and voice rumble
 * while preserving the sharp broadband muzzle-blast shockwave front.
 */
function highPassShockwave(pcm: Float32Array, sampleRate: number, cutoffHz = 750): Float32Array {
  const out = new Float32Array(pcm.length);
  if (pcm.length === 0) return out;
  const r = Math.exp((-2 * Math.PI * cutoffHz) / sampleRate);
  const g = 0.5 * (1 + r);
  let prevX = pcm[0];
  let prevY = 0;
  for (let i = 0; i < pcm.length; i++) {
    const x = pcm[i];
    const y = g * (x - prevX) + r * prevY;
    out[i] = y;
    prevX = x;
    prevY = y;
  }
  return out;
}

function build1kHzShockEnvelope(
  rawPcm: Float32Array,
  hpPcm: Float32Array,
  sampleRate: number,
): TrackEnvelope1kHz {
  const totalMs = Math.max(1, Math.floor((hpPcm.length / sampleRate) * ENV_RATE));
  const hpEnergy = new Float32Array(totalMs);
  const hpPrefix = new Float64Array(totalMs + 1);
  const rawPrefix = new Float64Array(totalMs + 1);
  const samplesPerMs = sampleRate / ENV_RATE;

  for (let k = 0; k < totalMs; k++) {
    const s0 = Math.floor(k * samplesPerMs);
    const s1 = Math.min(hpPcm.length, Math.max(s0 + 1, Math.floor((k + 1) * samplesPerMs)));
    let hpSq = 0;
    let rawSq = 0;
    for (let i = s0; i < s1; i++) {
      const hv = hpPcm[i];
      const rv = rawPcm[i];
      hpSq += hv * hv;
      rawSq += rv * rv;
    }
    const count = s1 - s0;
    const hMean = hpSq / count;
    const rMean = rawSq / count;
    hpEnergy[k] = hMean;
    hpPrefix[k + 1] = hpPrefix[k] + hMean;
    rawPrefix[k + 1] = rawPrefix[k] + rMean;
  }

  // Compute sorted energy quantiles for ambient floor and 99.9th-percentile transient reference
  const step = Math.max(1, Math.floor(totalMs / 4000));
  const sampled: number[] = [];
  for (let k = 0; k < totalMs; k += step) {
    sampled.push(hpEnergy[k]);
  }
  sampled.sort((a, b) => a - b);

  const noiseFloor = Math.max(
    1e-10,
    sampled[Math.floor(sampled.length * 0.5)] ?? 1e-10,
  );
  const refPeak = Math.max(
    noiseFloor * 2,
    sampled[Math.min(sampled.length - 1, Math.floor(sampled.length * 0.999))] ?? noiseFloor * 2,
  );

  const attack = new Float32Array(totalMs);
  const floorGuard = Math.max(noiseFloor * 2.5, refPeak * 1e-4);

  for (let k = 0; k < totalMs; k++) {
    let aheadMax = hpEnergy[k];
    const aheadEnd = Math.min(totalMs - 1, k + 4);
    for (let j = k + 1; j <= aheadEnd; j++) {
      if (hpEnergy[j] > aheadMax) aheadMax = hpEnergy[j];
    }

    const earlyStart = Math.max(0, k - 26);
    const earlyEnd = Math.max(0, k - 13);
    const lateStart = Math.max(0, k - 14);
    const lateEnd = Math.max(0, k - 3);

    const earlyMean =
      earlyEnd > earlyStart
        ? (hpPrefix[earlyEnd] - hpPrefix[earlyStart]) / (earlyEnd - earlyStart)
        : noiseFloor;
    const lateMean =
      lateEnd > lateStart
        ? (hpPrefix[lateEnd] - hpPrefix[lateStart]) / (lateEnd - lateStart)
        : noiseFloor;
    const preMean = Math.min(earlyMean, lateMean);

    attack[k] = aheadMax / (preMean + floorGuard);
  }

  return { hpEnergy, hpPrefix, rawPrefix, attack, refPeak, noiseFloor };
}

/**
 * Inspects a ~21 ms (1024-sample at 48 kHz) spectrum right at the transient onset to verify it is
 * a broadband impulsive gunshot shockwave rather than a narrowband electronic beep (start beep /
 * par-time beep) or 2-harmonic metallic steel target ring.
 */
function passesBroadbandShockwaveGate(
  rawPcm: Float32Array,
  sampleRate: number,
  onsetTrackSec: number,
): boolean {
  const fftSize = sampleRate >= 28000 ? 1024 : 512;
  if (rawPcm.length < fftSize) {
    return false;
  }
  const startSample = Math.max(
    0,
    Math.min(rawPcm.length - fftSize, Math.round(onsetTrackSec * sampleRate)),
  );

  const re = new Float64Array(fftSize);
  const im = new Float64Array(fftSize);
  for (let i = 0; i < fftSize; i++) {
    const w = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (fftSize - 1)));
    re[i] = rawPcm[startSample + i] * w;
    im[i] = 0;
  }
  fftRadix2(re, im);

  const half = fftSize >> 1;
  const binHz = sampleRate / fftSize;
  const magSq = new Float64Array(half);
  for (let k = 0; k < half; k++) {
    magSq[k] = re[k] * re[k] + im[k] * im[k];
  }

  const kMin = Math.max(2, Math.ceil(500 / binHz));
  const kMax = Math.min(half - 3, Math.floor(Math.min(9500, sampleRate * 0.45) / binHz));
  if (kMax <= kMin + 8) {
    return false;
  }

  const p3Arr = new Float64Array(kMax - kMin + 1);
  let totalBandPower = 1e-14;
  let lowMidSum = 0; // 500 - 2200 Hz muzzle blast fundamental lobe
  let upperSum = 0;  // 2200 - 9500 Hz supersonic shock crack
  let maxBin = 0;

  for (let k = kMin; k <= kMax; k++) {
    const p = magSq[k];
    if (p > maxBin) maxBin = p;
    totalBandPower += p;
    p3Arr[k - kMin] = magSq[k - 1] + p + magSq[k + 1];

    if (k * binHz < 2200) {
      lowMidSum += p;
    } else {
      upperSum += p;
    }
  }

  // Count active spectral bins (>= 2% of peak bin power) to measure true broadband spread
  let activeBins = 0;
  const activeThresh = maxBin * 0.02;
  for (let k = kMin; k <= kMax; k++) {
    if (magSq[k] >= activeThresh) activeBins++;
  }

  // Top 2 non-overlapping 3-bin narrowband peaks
  const minPeakSepBins = fftSize >= 1024 ? 6 : 4;
  let top1Val = 0;
  let top1Idx = -1;
  for (let i = 0; i < p3Arr.length; i++) {
    if (p3Arr[i] > top1Val) {
      top1Val = p3Arr[i];
      top1Idx = i;
    }
  }
  let top2Val = 0;
  for (let i = 0; i < p3Arr.length; i++) {
    if (Math.abs(i - top1Idx) >= minPeakSepBins && p3Arr[i] > top2Val) {
      top2Val = p3Arr[i];
    }
  }

  const top1Share = top1Val / totalBandPower;
  const top2Share = (top1Val + top2Val) / totalBandPower;
  const minActiveBins = fftSize >= 1024 ? 9 : 6;

  // Pure electronic beeps pack >85% into 1 peak (activeBins ~ 3-5);
  // 2-mode metallic steel target rings pack >78% into 2 narrow peaks (activeBins ~ 4-7).
  // Real indoor & outdoor gunshots spread energy across 25-90+ bins (top2Share ~ 0.20-0.56).
  if (top1Share > 0.6 || top2Share > 0.72 || activeBins < minActiveBins) {
    return false;
  }

  if (lowMidSum < totalBandPower * 0.035 || upperSum < totalBandPower * 0.04) {
    return false;
  }

  return true;
}

/**
 * Selects a single primary audio track for gunshot detection so two spatially separated cameras
 * (e.g. rear RO iPhone + shooter hat-mounted action cam) never produce double-counted shots due
 * to acoustic time-of-flight or sync offset differences.
 */
function selectPrimaryTrack(input: GunshotDetectInput, minSnr: number): {
  pcm: Float32Array;
  sampleRate: number;
  env: TrackEnvelope1kHz;
  /** Add to track timestamp to obtain Main Video timeline timestamp */
  toMainOffsetSec: number;
} | null {
  const {
    mainPcm,
    mainSampleRate,
    overlayPcm,
    overlaySampleRate = 48000,
    syncOffset,
    preferOverlayAudio = false,
  } = input;

  const hasMain = Boolean(mainPcm && mainPcm.length > 2048);
  const hasOverlay = Boolean(overlayPcm && overlayPcm.length > 2048);
  if (!hasMain && !hasOverlay) return null;

  const buildMain = () => {
    if (!hasMain) return null;
    const hp = highPassShockwave(mainPcm!, mainSampleRate);
    const env = build1kHzShockEnvelope(mainPcm!, hp, mainSampleRate);
    const snr = env.refPeak / env.noiseFloor;
    return snr >= minSnr
      ? { pcm: mainPcm!, sampleRate: mainSampleRate, env, toMainOffsetSec: 0 }
      : null;
  };

  const buildOverlay = () => {
    if (!hasOverlay) return null;
    const hp = highPassShockwave(overlayPcm!, overlaySampleRate);
    const env = build1kHzShockEnvelope(overlayPcm!, hp, overlaySampleRate);
    const snr = env.refPeak / env.noiseFloor;
    return snr >= minSnr
      ? { pcm: overlayPcm!, sampleRate: overlaySampleRate, env, toMainOffsetSec: syncOffset }
      : null;
  };

  if (preferOverlayAudio) {
    return buildOverlay() ?? buildMain();
  }
  return buildMain() ?? buildOverlay();
}

/**
 * Detects gunshots occurring after `beepTimeMain` up to `endTimeMain` using single-track
 * high-passed shockwave onset detection, 1024-point broadband spectral verification (rejecting
 * start/par-time beeps and steel target rings), 35ms muzzle-blast body energy gating (rejecting
 * short mechanical slide/reload clicks and distant echoes), and 2-zone refractory echo masking.
 */
export function detectGunshotsOnTimeline(input: GunshotDetectInput): GunshotAnalysisResult {
  const { beepTimeMain, endTimeMain, sensitivity = 'normal' } = input;
  const preset = SENSITIVITY_PRESETS[sensitivity] ?? SENSITIVITY_PRESETS.normal;

  const emptyResult: GunshotAnalysisResult = {
    beepTimeMain,
    shots: [],
    lastShotTime: null,
    finalElapsedSec: null,
  };

  // Human reaction + draw/index after start beep is >= 180ms; spectral gate also vetoes long beep tails
  const scanStartMainSec = Math.max(0, beepTimeMain + 0.18);
  const scanEndMainSec = Math.max(scanStartMainSec, endTimeMain);
  if (scanEndMainSec - scanStartMainSec < 0.08) {
    return emptyResult;
  }

  const primary = selectPrimaryTrack(input, preset.minTrackSnr);
  if (!primary) {
    return emptyResult;
  }

  const { pcm, sampleRate, env, toMainOffsetSec } = primary;
  const totalTrackMs = env.hpEnergy.length;

  const startTrackMs = Math.max(3, Math.floor((scanStartMainSec - toMainOffsetSec) * ENV_RATE));
  const endTrackMs = Math.min(
    totalTrackMs - 8,
    Math.ceil((scanEndMainSec - toMainOffsetSec) * ENV_RATE),
  );
  if (endTrackMs - startTrackMs <= 12) {
    return emptyResult;
  }

  interface RawImpulse {
    onsetTrackMs: number;
    tMainSec: number;
    shock: number;
    body35: number;
    attack: number;
  }

  const rawImpulses: RawImpulse[] = [];
  let maxRawShock = 0;
  let maxRawBody35 = 0;

  // First pass: extract candidate broadband shockwave onsets on the single primary track
  for (let k = startTrackMs; k < endTrackMs; k++) {
    const atk = env.attack[k];
    if (atk < preset.minAttack) continue;

    let shock8 = env.hpEnergy[k];
    for (let d = 1; d <= 8 && k + d < totalTrackMs; d++) {
      if (env.hpEnergy[k + d] > shock8) shock8 = env.hpEnergy[k + d];
    }
    if (shock8 / env.refPeak < preset.minShockRatio * 0.5) continue;

    // Local maximum of attack within ±8ms
    let isPeak = true;
    for (let d = -8; d <= 8; d++) {
      if (d !== 0 && k + d >= startTrackMs && k + d < totalTrackMs && env.attack[k + d] > atk) {
        isPeak = false;
        break;
      }
    }
    if (!isPeak) continue;

    // Walk back up to 5ms to lock onto exact initial shockwave rise edge
    let onsetMs = k;
    const edgeThresh = atk * 0.45;
    for (let b = 1; b <= 5 && k - b >= startTrackMs; b++) {
      if (env.attack[k - b] >= edgeThresh) {
        onsetMs = k - b;
      } else {
        break;
      }
    }

    const tTrackSec = onsetMs / ENV_RATE;
    const tMainSec = tTrackSec + toMainOffsetSec;
    if (tMainSec < scanStartMainSec || tMainSec > scanEndMainSec) {
      continue;
    }

    if (!passesBroadbandShockwaveGate(pcm, sampleRate, tTrackSec)) {
      continue;
    }

    // Recompute peak shockwave energy from exact onsetMs..onsetMs+10ms
    let peakShock = env.hpEnergy[onsetMs];
    for (let d = 1; d <= 10 && onsetMs + d < totalTrackMs; d++) {
      if (env.hpEnergy[onsetMs + d] > peakShock) peakShock = env.hpEnergy[onsetMs + d];
    }

    // Sustained shout/whistle veto: check [+85ms .. +145ms] (past indoor wall reflection zone)
    // stopping early if another distinct fresh high-attack transient begins inside that window.
    let lateSum = 0;
    let lateCount = 0;
    for (let d = 85; d <= 145 && onsetMs + d < totalTrackMs; d += 2) {
      if (env.attack[onsetMs + d] >= preset.echoZoneMinAttack) break;
      lateSum += env.hpEnergy[onsetMs + d];
      lateCount++;
    }
    if (lateCount >= 12 && lateSum / lateCount > peakShock * 0.65 && atk < 40) {
      continue;
    }

    // Compute 35ms broadband muzzle-blast body power (distinguishes real 25-45ms gunshot blast
    // from short 3-5ms mechanical slide/mag clicks and attenuated downrange echoes)
    const bodyEndMs = Math.min(totalTrackMs, onsetMs + 35);
    const bodySpan = Math.max(1, bodyEndMs - onsetMs);
    const body35 = (env.rawPrefix[bodyEndMs] - env.rawPrefix[onsetMs]) / bodySpan;

    if (peakShock > maxRawShock) maxRawShock = peakShock;
    if (body35 > maxRawBody35) maxRawBody35 = body35;

    const prevRaw = rawImpulses[rawImpulses.length - 1];
    if (prevRaw && onsetMs - prevRaw.onsetTrackMs < 28) {
      // If a small pre-echo arrived <28ms right before a much stronger real shot, replace it
      if (body35 > prevRaw.body35 * 1.4 || peakShock > prevRaw.shock * 1.5) {
        rawImpulses[rawImpulses.length - 1] = {
          onsetTrackMs: onsetMs,
          tMainSec,
          shock: peakShock,
          body35,
          attack: atk,
        };
      }
    } else {
      rawImpulses.push({
        onsetTrackMs: onsetMs,
        tMainSec,
        shock: peakShock,
        body35,
        attack: atk,
      });
    }

    // Step ahead 8ms; coalescing above resolves any overlapping sub-28ms bursts
    k = onsetMs + 8;
  }

  if (rawImpulses.length === 0 || maxRawShock <= 0 || maxRawBody35 <= 0) {
    return emptyResult;
  }

  // Build stage reference gunshot energy using 75th percentile of strong non-echo cluster leaders
  // (separated by >= 110ms and >= 20% of max energy so neither a single loud close-up outlier shot
  // nor quiet handling clicks skew the stage reference).
  const refPool: RawImpulse[] = [];
  for (const imp of rawImpulses) {
    if (imp.shock < maxRawShock * 0.2 || imp.body35 < maxRawBody35 * 0.2) continue;
    const prevPool = refPool[refPool.length - 1];
    if (prevPool && imp.onsetTrackMs - prevPool.onsetTrackMs < 110) {
      if (imp.body35 > prevPool.body35) {
        refPool[refPool.length - 1] = imp;
      }
    } else {
      refPool.push(imp);
    }
  }

  const refShock =
    refPool.length > 0
      ? [...refPool].sort((a, b) => a.shock - b.shock)[Math.floor((refPool.length - 1) * 0.75)]!
          .shock
      : maxRawShock;
  const refBody35 =
    refPool.length > 0
      ? [...refPool].sort((a, b) => a.body35 - b.body35)[Math.floor((refPool.length - 1) * 0.75)]!
          .body35
      : maxRawBody35;

  const minGlobalShock = refShock * preset.minShockRatio;
  const minGlobalBody35 = refBody35 * preset.minBody35Ratio;

  // Second pass: enforce global gunshot blast energy floor + 2-zone refractory echo suppression
  const accepted: RawImpulse[] = [];

  for (const cand of rawImpulses) {
    if (cand.shock < minGlobalShock || cand.body35 < minGlobalBody35) {
      continue;
    }

    if (accepted.length > 0) {
      const prev = accepted[accepted.length - 1];
      const dt = cand.tMainSec - prev.tMainSec;

      // Zone A: Hard physical refractory dead-time (semi-auto cycle + indoor wall reflections)
      if (dt < preset.minRefractorySec) {
        continue;
      }

      // Zone B: Downrange backstop/berm echo zone (e.g. 105ms - 215ms).
      // Real fast double-taps exhibit a deep decay valley after Shot 1 followed by a fresh
      // high-attack shockwave with substantial 35ms muzzle-blast body energy.
      if (dt < preset.echoZoneEndSec) {
        if (
          cand.attack < preset.echoZoneMinAttack ||
          cand.body35 < prev.body35 * preset.echoZoneBodyRatio ||
          cand.shock < prev.shock * (preset.echoZoneBodyRatio * 0.8)
        ) {
          continue;
        }

        // Verify energy dipped into a clean valley between Shot 1 and Shot 2
        const vStart = Math.min(totalTrackMs - 1, prev.onsetTrackMs + 25);
        const vEnd = Math.max(vStart, cand.onsetTrackMs - 4);
        let minValley5ms = Infinity;
        for (let m = vStart; m <= vEnd; m += 2) {
          const w1 = Math.min(totalTrackMs, m + 5);
          const mean5 = (env.hpPrefix[w1] - env.hpPrefix[m]) / Math.max(1, w1 - m);
          if (mean5 < minValley5ms) minValley5ms = mean5;
        }
        if (
          Number.isFinite(minValley5ms) &&
          (minValley5ms > prev.shock * 0.18 || cand.shock < minValley5ms * 5.0)
        ) {
          continue;
        }
      }
    }

    accepted.push(cand);
  }

  const normRef = Math.max(refBody35, 1e-12);
  const shots: DetectedShot[] = accepted.map((s, i) => {
    const elapsed = Math.max(0, s.tMainSec - beepTimeMain);
    const prevTime = i === 0 ? beepTimeMain : accepted[i - 1].tMainSec;
    const split = Math.max(0, s.tMainSec - prevTime);
    return {
      time: Number(s.tMainSec.toFixed(3)),
      elapsedFromBeep: Number(elapsed.toFixed(3)),
      split: Number(split.toFixed(3)),
      strength: Number(Math.min(1, Math.sqrt(s.body35 / normRef)).toFixed(3)),
    };
  });

  const last = shots.length > 0 ? shots[shots.length - 1] : null;

  return {
    beepTimeMain,
    shots,
    lastShotTime: last ? last.time : null,
    finalElapsedSec: last ? Number((last.time - beepTimeMain).toFixed(3)) : null,
  };
}

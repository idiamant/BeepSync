import type { BeepCandidate, SyncResult } from '../types';

export interface BeepDetectOptions {
  minFreqHz?: number;
  maxFreqHz?: number;
  maxCandidates?: number;
}

const DEFAULT_MIN_FREQ = 750;
const DEFAULT_MAX_FREQ = 6200;

/**
 * In-place Radix-2 Cooley-Tukey FFT. Length N must be a power of 2.
 */
export function fftRadix2(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  let j = 0;
  for (let i = 1; i < n; i++) {
    let bit = n >> 1;
    while (j & bit) {
      j ^= bit;
      bit >>= 1;
    }
    j ^= bit;
    if (i < j) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
  }

  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const ang = (-2 * Math.PI) / len;
    const wLenRe = Math.cos(ang);
    const wLenIm = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let wRe = 1;
      let wIm = 0;
      for (let k = 0; k < half; k++) {
        const uRe = re[i + k];
        const uIm = im[i + k];
        const vRe = re[i + k + half] * wRe - im[i + k + half] * wIm;
        const vIm = re[i + k + half] * wIm + im[i + k + half] * wRe;
        re[i + k] = uRe + vRe;
        im[i + k] = uIm + vIm;
        re[i + k + half] = uRe - vRe;
        im[i + k + half] = uIm - vIm;
        const nextWRe = wRe * wLenRe - wIm * wLenIm;
        wIm = wRe * wLenIm + wIm * wLenRe;
        wRe = nextWRe;
      }
    }
  }
}

function chooseFftSize(sampleRate: number): number {
  if (sampleRate >= 64000) return 2048;
  if (sampleRate >= 28000) return 1024;
  return 512;
}

function medianOfSortedOrSmall(values: Float64Array, count: number): number {
  if (count <= 0) return 0;
  const copy = values.slice(0, count).sort();
  const mid = count >> 1;
  return count % 2 === 1 ? copy[mid] : 0.5 * (copy[mid - 1] + copy[mid]);
}

/**
 * Extracts narrowband electronic beep candidates from mono PCM audio using STFT
 * spectral crest factor + temporal burst prominence (rejecting both broadband noise/claps
 * and continuous stationary hum/whine).
 */
export function detectBeepCandidates(
  pcm: Float32Array,
  sampleRate: number,
  options: BeepDetectOptions = {},
): BeepCandidate[] {
  const minFreq = options.minFreqHz ?? DEFAULT_MIN_FREQ;
  const maxFreq = options.maxFreqHz ?? DEFAULT_MAX_FREQ;
  const maxCandidates = options.maxCandidates ?? 8;

  const fftSize = chooseFftSize(sampleRate);
  const hopSize = fftSize >> 2; // 75% overlap (~5.8ms @ 44.1kHz)
  if (pcm.length < fftSize) {
    return [];
  }

  const numFrames = Math.floor((pcm.length - fftSize) / hopSize) + 1;
  const binHz = sampleRate / fftSize;
  const halfBins = fftSize >> 1;
  const minBin = Math.max(4, Math.ceil(minFreq / binHz));
  const maxBin = Math.min(halfBins - 18, Math.floor(maxFreq / binHz));
  if (maxBin <= minBin) return [];

  const numBins = maxBin - minBin + 1;
  const window = new Float64Array(fftSize);
  for (let i = 0; i < fftSize; i++) {
    window[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (fftSize - 1)));
  }

  const re = new Float64Array(fftSize);
  const im = new Float64Array(fftSize);
  const magSq = new Float64Array(halfBins);

  // Store 3-bin narrowband power and local spectral tonal ratio for [minBin..maxBin]
  const narrowPower = new Float32Array(numFrames * numBins);
  const tonalRatioArr = new Float32Array(numFrames * numBins);
  const frameMaxPower = new Float64Array(numFrames);

  for (let m = 0; m < numFrames; m++) {
    const offset = m * hopSize;
    for (let i = 0; i < fftSize; i++) {
      re[i] = pcm[offset + i] * window[i];
      im[i] = 0;
    }
    fftRadix2(re, im);

    for (let k = 0; k < halfBins; k++) {
      magSq[k] = re[k] * re[k] + im[k] * im[k];
    }

    let maxP = 0;
    const rowOffset = m * numBins;
    for (let k = minBin; k <= maxBin; k++) {
      const p3 = magSq[k - 1] + magSq[k] + magSq[k + 1];
      if (p3 > maxP) maxP = p3;

      // Compute flank average excluding [k-4..k+4] so the tone itself doesn't pollute background
      let flankSum = 0;
      let flankCount = 0;
      const leftStart = Math.max(2, k - 16);
      const leftEnd = Math.max(2, k - 5);
      for (let j = leftStart; j <= leftEnd; j++) {
        flankSum += magSq[j];
        flankCount++;
      }
      const rightStart = Math.min(halfBins - 2, k + 5);
      const rightEnd = Math.min(halfBins - 2, k + 16);
      for (let j = rightStart; j <= rightEnd; j++) {
        flankSum += magSq[j];
        flankCount++;
      }
      const flankMean3 = flankCount > 0 ? (3 * flankSum) / flankCount : 1e-12;
      const tonalRatio = p3 / (flankMean3 + 1e-12);

      narrowPower[rowOffset + (k - minBin)] = p3;
      tonalRatioArr[rowOffset + (k - minBin)] = tonalRatio;
    }
    frameMaxPower[m] = maxP;
  }

  // Reference power levels across the clip
  const sortedFramePowers = Float64Array.from(frameMaxPower).sort();
  const refPower = Math.max(
    sortedFramePowers[Math.floor((numFrames - 1) * 0.98)] || 0,
    1e-10,
  );
  const noiseFloor = Math.max(
    sortedFramePowers[Math.floor((numFrames - 1) * 0.5)] || 0,
    refPower * 1e-6,
    1e-12,
  );

  // Per-bin median temporal power (sampled up to 256 frames for speed) to suppress continuous whine/hum
  const binTemporalBaseline = new Float64Array(numBins);
  const sampleStep = Math.max(1, Math.floor(numFrames / 256));
  const sampleBuf = new Float64Array(Math.ceil(numFrames / sampleStep));
  for (let b = 0; b < numBins; b++) {
    let c = 0;
    for (let m = 0; m < numFrames; m += sampleStep) {
      sampleBuf[c++] = narrowPower[m * numBins + b];
    }
    binTemporalBaseline[b] = Math.max(medianOfSortedOrSmall(sampleBuf, c), noiseFloor * 0.25);
  }

  // Compute composite tonal burst score per frame
  const frameScore = new Float64Array(numFrames);
  const frameBestBin = new Int32Array(numFrames);
  const frameBestTonal = new Float64Array(numFrames);

  for (let m = 0; m < numFrames; m++) {
    const rowOffset = m * numBins;
    let bestScore = 0;
    let bestB = 0;
    let bestTonal = 0;

    for (let b = 0; b < numBins; b++) {
      const p3 = narrowPower[rowOffset + b];
      if (p3 < noiseFloor * 2.5) continue;

      const tonal = tonalRatioArr[rowOffset + b];
      if (tonal < 4.5) continue; // Reject broadband speech/claps

      const temporalBurstRatio = p3 / (binTemporalBaseline[b] + 1e-12);
      if (temporalBurstRatio < 2.5) continue; // Reject continuous stationary tone

      const ampWeight = Math.pow(Math.min(1, p3 / refPower), 0.3);
      const tonalWeight = Math.log1p(Math.max(0, tonal - 3.5));
      const burstWeight = Math.log1p(Math.min(200, temporalBurstRatio));
      const score = ampWeight * tonalWeight * tonalWeight * burstWeight;

      if (score > bestScore) {
        bestScore = score;
        bestB = b;
        bestTonal = tonal;
      }
    }

    frameScore[m] = bestScore;
    frameBestBin[m] = bestB + minBin;
    frameBestTonal[m] = bestTonal;
  }

  // Smooth score over 3 frames (~17ms) to stabilize short beep plateaus
  const smoothedScore = new Float64Array(numFrames);
  for (let m = 0; m < numFrames; m++) {
    const s0 = m > 0 ? frameScore[m - 1] : frameScore[m];
    const s1 = frameScore[m];
    const s2 = m + 1 < numFrames ? frameScore[m + 1] : frameScore[m];
    smoothedScore[m] = 0.25 * s0 + 0.5 * s1 + 0.25 * s2;
  }

  // Greedily pick top local maxima separated by at least 180ms
  const minSeparationFrames = Math.max(4, Math.round((0.18 * sampleRate) / hopSize));
  const suppressed = new Uint8Array(numFrames);
  const candidates: BeepCandidate[] = [];

  for (let pick = 0; pick < maxCandidates; pick++) {
    let bestM = -1;
    let bestVal = 0;
    for (let m = 0; m < numFrames; m++) {
      if (!suppressed[m] && smoothedScore[m] > bestVal) {
        bestVal = smoothedScore[m];
        bestM = m;
      }
    }
    if (bestM < 0 || bestVal <= 0.15) break;

    const peakBin = frameBestBin[bestM];
    const bIdx = peakBin - minBin;
    const peakP = narrowPower[bestM * numBins + bIdx];
    const baseP = binTemporalBaseline[bIdx];
    const onsetThreshold = baseP + 0.18 * (peakP - baseP);

    // Walk backward up to 0.5s to find sharp onset of this tonal burst
    const maxLookback = Math.min(bestM, Math.round((0.5 * sampleRate) / hopSize));
    let onsetM = bestM;
    for (let step = 1; step <= maxLookback; step++) {
      const mCheck = bestM - step;
      const pCheck = narrowPower[mCheck * numBins + bIdx];
      if (pCheck <= onsetThreshold) {
        // Linearly interpolate fractional frame of threshold crossing
        const pNext = narrowPower[(mCheck + 1) * numBins + bIdx];
        const frac = pNext > pCheck ? (onsetThreshold - pCheck) / (pNext - pCheck) : 0;
        onsetM = mCheck + frac;
        break;
      }
      onsetM = mCheck;
    }

    // Parabolic frequency refinement around peakBin on narrowPower
    let refinedBin = peakBin;
    if (bIdx > 0 && bIdx + 1 < numBins) {
      const yL = Math.log(narrowPower[bestM * numBins + bIdx - 1] + 1e-12);
      const yC = Math.log(narrowPower[bestM * numBins + bIdx] + 1e-12);
      const yR = Math.log(narrowPower[bestM * numBins + bIdx + 1] + 1e-12);
      const denom = yL - 2 * yC + yR;
      if (Math.abs(denom) > 1e-9) {
        const delta = Math.max(-0.5, Math.min(0.5, (0.5 * (yL - yR)) / denom));
        refinedBin = peakBin + delta;
      }
    }

    const onsetSample = onsetM * hopSize + fftSize * 0.25;
    const peakSample = bestM * hopSize + fftSize * 0.5;

    candidates.push({
      time: Math.max(0, Math.min(pcm.length / sampleRate, onsetSample / sampleRate)),
      peakTime: Math.max(0, Math.min(pcm.length / sampleRate, peakSample / sampleRate)),
      frequencyHz: refinedBin * binHz,
      score: bestVal,
      tonalRatio: frameBestTonal[bestM],
    });

    const suppressStart = Math.max(0, Math.floor(onsetM) - minSeparationFrames);
    const suppressEnd = Math.min(numFrames - 1, bestM + minSeparationFrames);
    for (let m = suppressStart; m <= suppressEnd; m++) {
      suppressed[m] = 1;
    }
  }

  return candidates;
}

/**
 * Applies a zero-phase (forward + backward) 2nd-order bandpass biquad filter
 * around `centerHz` to isolate the electronic beep waveform.
 */
function bandpassZeroPhase(
  segment: Float32Array,
  sampleRate: number,
  centerHz: number,
  q = 6.0,
): Float32Array {
  const w0 = (2 * Math.PI * Math.min(sampleRate * 0.45, Math.max(100, centerHz))) / sampleRate;
  const sinW0 = Math.sin(w0);
  const cosW0 = Math.cos(w0);
  const alpha = sinW0 / (2 * q);

  const b0 = alpha / (1 + alpha);
  const b1 = 0;
  const b2 = -alpha / (1 + alpha);
  const a1 = (-2 * cosW0) / (1 + alpha);
  const a2 = (1 - alpha) / (1 + alpha);

  const n = segment.length;
  const forward = new Float32Array(n);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < n; i++) {
    const x0 = segment[i];
    const y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    forward[i] = y0;
    x2 = x1;
    x1 = x0;
    y2 = y1;
    y1 = y0;
  }

  const out = new Float32Array(n);
  x1 = 0; x2 = 0; y1 = 0; y2 = 0;
  for (let i = n - 1; i >= 0; i--) {
    const x0 = forward[i];
    const y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    out[i] = y0;
    x2 = x1;
    x1 = x0;
    y2 = y1;
    y1 = y0;
  }
  return out;
}

/**
 * Extracts a 2000 Hz (0.5 ms step) envelope + onset feature around `centerTime`
 * after narrowband filtering around `freqHz`.
 */
function buildBeepFeatureEnvelope(
  pcm: Float32Array,
  sampleRate: number,
  centerTime: number,
  preSec: number,
  postSec: number,
  freqHz: number,
  envRate = 2000,
): { env: Float64Array; startTime: number } {
  const startTime = centerTime - preSec;
  const totalSec = preSec + postSec;
  const startSample = Math.round(startTime * sampleRate);
  const numSamples = Math.max(64, Math.round(totalSec * sampleRate));

  const raw = new Float32Array(numSamples);
  for (let i = 0; i < numSamples; i++) {
    const idx = startSample + i;
    raw[i] = idx >= 0 && idx < pcm.length ? pcm[idx] : 0;
  }

  const filtered = bandpassZeroPhase(raw, sampleRate, freqHz, 5.5);
  const envLen = Math.max(16, Math.round(totalSec * envRate));
  const stepSamples = sampleRate / envRate;
  const winRadius = Math.max(4, Math.round(sampleRate * 0.002)); // ~2ms RMS window

  const rms = new Float64Array(envLen);
  let maxRms = 1e-12;
  for (let i = 0; i < envLen; i++) {
    const c = Math.round(i * stepSamples);
    const s0 = Math.max(0, c - winRadius);
    const s1 = Math.min(numSamples - 1, c + winRadius);
    let sumSq = 0;
    for (let s = s0; s <= s1; s++) {
      sumSq += filtered[s] * filtered[s];
    }
    const v = Math.sqrt(sumSq / Math.max(1, s1 - s0 + 1));
    rms[i] = v;
    if (v > maxRms) maxRms = v;
  }

  // Normalize and blend amplitude envelope + positive onset flux for crisp alignment
  const env = new Float64Array(envLen);
  for (let i = 0; i < envLen; i++) {
    const norm = rms[i] / maxRms;
    const prev = i > 0 ? rms[i - 1] / maxRms : norm;
    const onset = Math.max(0, norm - prev) * 4.0;
    env[i] = 0.55 * norm + 0.45 * onset;
  }

  return { env, startTime };
}

/**
 * Fine-aligns two candidate beep windows via bandpass envelope cross-correlation (~0.5ms resolution).
 */
function refineOffsetByEnvelopeCorrelation(
  pcmMain: Float32Array,
  pcmOverlay: Float32Array,
  sampleRate: number,
  approxMainTime: number,
  approxOverlayTime: number,
  freqHz: number,
): { refinedOffset: number; corrScore: number; refinedMainBeep: number; refinedOverlayBeep: number } {
  const envRate = 2000; // 0.5 ms per step
  const preSec = 0.22;
  const postSec = 0.55;

  const mainFeat = buildBeepFeatureEnvelope(
    pcmMain,
    sampleRate,
    approxMainTime,
    preSec,
    postSec,
    freqHz,
    envRate,
  );
  const overlayFeat = buildBeepFeatureEnvelope(
    pcmOverlay,
    sampleRate,
    approxOverlayTime,
    preSec,
    postSec,
    freqHz,
    envRate,
  );

  const a = mainFeat.env;
  const b = overlayFeat.env;
  const n = a.length;
  const maxLag = Math.round(0.22 * envRate); // Search ±220 ms around coarse onset offset

  let energyA = 0;
  let energyB = 0;
  for (let i = 0; i < n; i++) {
    energyA += a[i] * a[i];
    energyB += b[i] * b[i];
  }
  const denom = Math.sqrt(energyA * energyB) + 1e-12;

  let bestLag = 0;
  let bestCorr = -1;
  const corrArr = new Float64Array(2 * maxLag + 1);

  for (let lag = -maxLag; lag <= maxLag; lag++) {
    let dot = 0;
    const iStart = Math.max(0, lag);
    const iEnd = Math.min(n, n + lag);
    for (let i = iStart; i < iEnd; i++) {
      dot += a[i] * b[i - lag];
    }
    const c = dot / denom;
    corrArr[lag + maxLag] = c;
    if (c > bestCorr) {
      bestCorr = c;
      bestLag = lag;
    }
  }

  let subLag = bestLag;
  const idx = bestLag + maxLag;
  if (idx > 0 && idx + 1 < corrArr.length) {
    const yL = corrArr[idx - 1];
    const yC = corrArr[idx];
    const yR = corrArr[idx + 1];
    const d = yL - 2 * yC + yR;
    if (Math.abs(d) > 1e-9) {
      subLag = bestLag + Math.max(-0.5, Math.min(0.5, (0.5 * (yL - yR)) / d));
    }
  }

  // a[i] corresponds to mainFeat.startTime + i/envRate
  // b[i - lag] corresponds to overlayFeat.startTime + (i - lag)/envRate
  // Alignment means t_main - t_overlay = (mainFeat.startTime - overlayFeat.startTime) + subLag / envRate
  const refinedOffset = mainFeat.startTime - overlayFeat.startTime + subLag / envRate;

  // Locate exact onset on main envelope for clean visual marker placement
  let peakIdxA = 0;
  let peakValA = 0;
  for (let i = 0; i < n; i++) {
    if (a[i] > peakValA) {
      peakValA = a[i];
      peakIdxA = i;
    }
  }
  let onsetIdxA = peakIdxA;
  const threshA = peakValA * 0.25;
  for (let i = peakIdxA; i >= 0; i--) {
    if (a[i] <= threshA) {
      onsetIdxA = i;
      break;
    }
  }

  const refinedMainBeep = Math.max(
    0,
    Math.min(pcmMain.length / sampleRate, mainFeat.startTime + onsetIdxA / envRate),
  );
  const refinedOverlayBeep = Math.max(
    0,
    Math.min(pcmOverlay.length / sampleRate, refinedMainBeep - refinedOffset),
  );

  return {
    refinedOffset: refinedMainBeep - refinedOverlayBeep,
    corrScore: Math.max(0, Math.min(1, bestCorr)),
    refinedMainBeep,
    refinedOverlayBeep,
  };
}

/**
 * Fallback broadband transient onset detector if a clip contains a sharp click/beep outside standard tonal thresholds.
 */
function fallbackPeakCandidate(pcm: Float32Array, sampleRate: number): BeepCandidate {
  const win = Math.max(64, Math.round(sampleRate * 0.01));
  let bestIdx = 0;
  let bestEnergy = 0;
  for (let i = 0; i + win < pcm.length; i += win >> 1) {
    let e = 0;
    for (let j = 0; j < win; j++) {
      const s = pcm[i + j];
      e += s * s;
    }
    if (e > bestEnergy) {
      bestEnergy = e;
      bestIdx = i;
    }
  }
  const t = bestIdx / sampleRate;
  return {
    time: t,
    peakTime: t + 0.01,
    frequencyHz: 2000,
    score: 0.1,
    tonalRatio: 1,
  };
}

/**
 * Detects the primary electronic start beep in a single video's mono PCM track (when no second
 * Overlay video is uploaded), refining the beep onset at 0.5 ms envelope resolution.
 */
export function detectSingleVideoBeep(
  pcmMain: Float32Array,
  sampleRate: number,
  options: BeepDetectOptions = {},
): SyncResult {
  const mainCandidates = detectBeepCandidates(pcmMain, sampleRate, options);
  if (mainCandidates.length === 0) {
    return {
      beepTimeMain: 0,
      beepTimeOverlay: 0,
      syncOffset: 0,
      frequencyHz: 0,
      confidence: 0,
      method: 'auto',
      mainCandidates: [],
      overlayCandidates: [],
    };
  }

  const bestMain = mainCandidates[0];
  const envRate = 2000;
  const feat = buildBeepFeatureEnvelope(
    pcmMain,
    sampleRate,
    bestMain.time,
    0.22,
    0.55,
    bestMain.frequencyHz,
    envRate,
  );

  let peakIdx = 0;
  let peakVal = -1;
  for (let i = 0; i < feat.env.length; i++) {
    if (feat.env[i] > peakVal) {
      peakVal = feat.env[i];
      peakIdx = i;
    }
  }
  let onsetIdx = peakIdx;
  const thresh = peakVal * 0.25;
  for (let i = peakIdx; i >= 0; i--) {
    if (feat.env[i] <= thresh) {
      onsetIdx = i;
      break;
    }
  }

  const refinedMainBeep = Math.max(
    0,
    Math.min(pcmMain.length / sampleRate, feat.startTime + onsetIdx / envRate),
  );
  const rawConf = Math.min(0.99, 0.45 + 0.54 * Math.min(1, bestMain.score / 12));

  return {
    beepTimeMain: refinedMainBeep,
    beepTimeOverlay: 0,
    syncOffset: 0,
    frequencyHz: Math.round(bestMain.frequencyHz),
    confidence: Number(rawConf.toFixed(2)),
    method: 'auto',
    mainCandidates,
    overlayCandidates: [],
  };
}

/**
 * Automatically detects the electronic beep in both Main and Overlay mono PCM tracks
 * (assumed to share `sampleRate`) and returns the high-precision sync result.
 */
export function synchronizeByBeep(
  pcmMain: Float32Array,
  pcmOverlay: Float32Array,
  sampleRate: number,
  options: BeepDetectOptions = {},
): SyncResult {
  const mainCandidates = detectBeepCandidates(pcmMain, sampleRate, options);
  const overlayCandidates = detectBeepCandidates(pcmOverlay, sampleRate, options);

  const cMainList =
    mainCandidates.length > 0 ? mainCandidates : [fallbackPeakCandidate(pcmMain, sampleRate)];
  const cOverlayList =
    overlayCandidates.length > 0
      ? overlayCandidates
      : [fallbackPeakCandidate(pcmOverlay, sampleRate)];

  let bestPairScore = -1;
  let bestMain = cMainList[0];
  let bestOverlay = cOverlayList[0];

  for (const cm of cMainList) {
    for (const co of cOverlayList) {
      const freqDiff = Math.abs(cm.frequencyHz - co.frequencyHz);
      // Shared physical/electronic beep has virtually identical pitch across cameras
      const freqSimilarity = 1 + 3.0 * Math.exp(-Math.pow(freqDiff / 95, 2));
      const pairScore = cm.score * co.score * freqSimilarity;
      if (pairScore > bestPairScore) {
        bestPairScore = pairScore;
        bestMain = cm;
        bestOverlay = co;
      }
    }
  }

  const sharedFreq = 0.5 * (bestMain.frequencyHz + bestOverlay.frequencyHz);
  const refined = refineOffsetByEnvelopeCorrelation(
    pcmMain,
    pcmOverlay,
    sampleRate,
    bestMain.time,
    bestOverlay.time,
    sharedFreq,
  );

  const hasStrongTonal = mainCandidates.length > 0 && overlayCandidates.length > 0;
  const rawConf = hasStrongTonal
    ? Math.min(
        0.99,
        0.35 +
          0.35 * refined.corrScore +
          0.3 * Math.min(1, Math.sqrt(bestMain.score * bestOverlay.score) / 8),
      )
    : Math.min(0.45, 0.25 * refined.corrScore);

  return {
    beepTimeMain: refined.refinedMainBeep,
    beepTimeOverlay: refined.refinedOverlayBeep,
    syncOffset: refined.refinedOffset,
    frequencyHz: Math.round(sharedFreq),
    confidence: Number(rawConf.toFixed(2)),
    method: 'auto',
    mainCandidates,
    overlayCandidates,
  };
}

/**
 * Re-computes fine alignment when the user clicks near a specific beep timestamp on Main or Overlay waveform.
 */
export function snapBeepNearTimestamp(
  pcm: Float32Array,
  sampleRate: number,
  approxTime: number,
  windowSec = 0.4,
): { time: number; frequencyHz: number } {
  const startSample = Math.max(0, Math.floor((approxTime - windowSec) * sampleRate));
  const endSample = Math.min(pcm.length, Math.ceil((approxTime + windowSec) * sampleRate));
  if (endSample - startSample > 2048) {
    const slice = pcm.subarray(startSample, endSample);
    const localCands = detectBeepCandidates(slice, sampleRate, { maxCandidates: 3 });
    if (localCands.length > 0) {
      return {
        time: startSample / sampleRate + localCands[0].time,
        frequencyHz: Math.round(localCands[0].frequencyHz),
      };
    }
    const peak = fallbackPeakCandidate(slice, sampleRate);
    return {
      time: startSample / sampleRate + peak.time,
      frequencyHz: 2000,
    };
  }
  return {
    time: Math.max(0, Math.min(pcm.length / sampleRate, approxTime)),
    frequencyHz: 2000,
  };
}

/**
 * Builds a compact normalized peak envelope (e.g., 1200 buckets) for fast, crisp waveform rendering.
 */
export function computeWaveformPeaks(pcm: Float32Array, numBuckets = 1200): Float32Array {
  const peaks = new Float32Array(numBuckets);
  if (pcm.length === 0) return peaks;

  const samplesPerBucket = pcm.length / numBuckets;
  let globalMax = 1e-6;

  for (let b = 0; b < numBuckets; b++) {
    const s0 = Math.floor(b * samplesPerBucket);
    const s1 = Math.min(pcm.length, Math.max(s0 + 1, Math.floor((b + 1) * samplesPerBucket)));
    let maxAbs = 0;
    const stride = Math.max(1, Math.floor((s1 - s0) / 64));
    for (let i = s0; i < s1; i += stride) {
      const a = Math.abs(pcm[i]);
      if (a > maxAbs) maxAbs = a;
    }
    peaks[b] = maxAbs;
    if (maxAbs > globalMax) globalMax = maxAbs;
  }

  for (let b = 0; b < numBuckets; b++) {
    peaks[b] = peaks[b] / globalMax;
  }
  return peaks;
}

import { playSyncVerificationWindow } from './audio/audioMixer';
import { snapBeepNearTimestamp, synchronizeByBeep } from './audio/beepSync';
import { loadVideoClipInfo } from './audio/mediaLoader';
import { exportCombinedMp4 } from './export/mp4Exporter';
import {
  computeTrimRangeForMode,
  formatTimestamp,
  parseTimestampInput,
} from './timeline/trimLogic';
import type {
  AudioMixSettings,
  CornerPreset,
  ExportResolution,
  LogoAnchorTarget,
  LogoOverlayInfo,
  LogoPlacement,
  OverlayPlacement,
  SyncResult,
  TrimMode,
  TrimSettings,
  VideoClipInfo,
} from './types';
import { applyCornerPreset, applyLogoPreset } from './ui/compositorDraw';
import { StageController } from './ui/stageController';
import { type PickBeepTarget, WaveformTimeline } from './ui/waveformTimeline';

// DOM Elements
const announcer = document.getElementById('sr-announcer')!;
const btnSwapClips = document.getElementById('btn-swap-clips') as HTMLButtonElement;

const dropMain = document.getElementById('drop-main')!;
const dropOverlay = document.getElementById('drop-overlay')!;
const inputMain = document.getElementById('input-main') as HTMLInputElement;
const inputOverlay = document.getElementById('input-overlay') as HTMLInputElement;
const nameMain = document.getElementById('name-main')!;
const nameOverlay = document.getElementById('name-overlay')!;
const metaMain = document.getElementById('meta-main')!;
const metaOverlay = document.getElementById('meta-overlay')!;

const stageWrap = document.getElementById('stage-wrap')!;
const stageCanvas = document.getElementById('stage-canvas') as HTMLCanvasElement;
const stageEmpty = document.getElementById('stage-empty')!;
const pipFrame = document.getElementById('pip-frame')!;
const pipDragHandle = document.getElementById('pip-drag-handle') as HTMLButtonElement;
const pipResizeHandle = document.getElementById('pip-resize-handle') as HTMLButtonElement;

const logoFrame = document.getElementById('logo-frame')!;
const logoDragHandle = document.getElementById('logo-drag-handle') as HTMLButtonElement;
const logoResizeHandle = document.getElementById('logo-resize-handle') as HTMLButtonElement;

const btnPlay = document.getElementById('btn-play') as HTMLButtonElement;
const btnJumpBeep = document.getElementById('btn-jump-beep') as HTMLButtonElement;
const btnVerifyBeep = document.getElementById('btn-verify-beep') as HTMLButtonElement;
const timeReadout = document.getElementById('time-readout')!;

const syncBadge = document.getElementById('sync-badge')!;
const syncDetail = document.getElementById('sync-detail')!;
const btnPickMainBeep = document.getElementById('btn-pick-main-beep') as HTMLButtonElement;
const btnPickOverlayBeep = document.getElementById('btn-pick-overlay-beep') as HTMLButtonElement;
const btnResync = document.getElementById('btn-resync') as HTMLButtonElement;
const nudgeButtons = Array.from(
  document.querySelectorAll<HTMLButtonElement>('[data-nudge]'),
);
const timelineCanvas = document.getElementById('timeline-canvas') as HTMLCanvasElement;

const cornerButtons = Array.from(
  document.querySelectorAll<HTMLButtonElement>('[data-corner]'),
);
const sliderSize = document.getElementById('slider-size') as HTMLInputElement;
const valSize = document.getElementById('val-size')!;
const sliderRadius = document.getElementById('slider-radius') as HTMLInputElement;
const valRadius = document.getElementById('val-radius')!;
const sliderBorder = document.getElementById('slider-border') as HTMLInputElement;
const valBorder = document.getElementById('val-border')!;
const sliderOpacity = document.getElementById('slider-opacity') as HTMLInputElement;
const valOpacity = document.getElementById('val-opacity')!;
const sliderBrightness = document.getElementById('slider-brightness') as HTMLInputElement;
const valBrightness = document.getElementById('val-brightness')!;
const chkShadow = document.getElementById('chk-shadow') as HTMLInputElement;
const inputBorderColor = document.getElementById('input-border-color') as HTMLInputElement;

// Logo Overlay Controls
const dropLogo = document.getElementById('drop-logo')!;
const inputLogo = document.getElementById('input-logo') as HTMLInputElement;
const nameLogo = document.getElementById('name-logo')!;
const btnUseBrandLogo = document.getElementById('btn-use-brand-logo') as HTMLButtonElement;
const btnClearLogo = document.getElementById('btn-clear-logo') as HTMLButtonElement;
const logoControlsWrap = document.getElementById('logo-controls-wrap')!;
const selectLogoAnchor = document.getElementById('select-logo-anchor') as HTMLSelectElement;
const logoCornerButtons = Array.from(
  document.querySelectorAll<HTMLButtonElement>('[data-logo-corner]'),
);
const sliderLogoSize = document.getElementById('slider-logo-size') as HTMLInputElement;
const valLogoSize = document.getElementById('val-logo-size')!;
const sliderLogoOpacity = document.getElementById('slider-logo-opacity') as HTMLInputElement;
const valLogoOpacity = document.getElementById('val-logo-opacity')!;

const trimModeButtons = Array.from(
  document.querySelectorAll<HTMLButtonElement>('[data-trim-mode]'),
);
const inputTrimStart = document.getElementById('input-trim-start') as HTMLInputElement;
const inputTrimEnd = document.getElementById('input-trim-end') as HTMLInputElement;
const trimSummary = document.getElementById('trim-summary')!;

const chkAudioMain = document.getElementById('chk-audio-main') as HTMLInputElement;
const sliderVolMain = document.getElementById('slider-vol-main') as HTMLInputElement;
const valVolMain = document.getElementById('val-vol-main')!;
const chkAudioOverlay = document.getElementById('chk-audio-overlay') as HTMLInputElement;
const sliderVolOverlay = document.getElementById('slider-vol-overlay') as HTMLInputElement;
const valVolOverlay = document.getElementById('val-vol-overlay')!;

const selectResolution = document.getElementById('select-resolution') as HTMLSelectElement;
const chkHdrTonemap = document.getElementById('chk-hdr-tonemap') as HTMLInputElement;
const btnExport = document.getElementById('btn-export') as HTMLButtonElement;
const exportProgressBox = document.getElementById('export-progress-box')!;
const exportProgressLabel = document.getElementById('export-progress-label')!;
const exportProgressPct = document.getElementById('export-progress-pct')!;
const exportProgress = document.getElementById('export-progress') as HTMLProgressElement;
const btnCancelExport = document.getElementById('btn-cancel-export') as HTMLButtonElement;
const exportReadyBox = document.getElementById('export-ready-box')!;
const exportReadyMsg = document.getElementById('export-ready-msg')!;
const exportedPreviewVideo = document.getElementById('exported-preview-video') as HTMLVideoElement;
const linkDownloadMp4 = document.getElementById('link-download-mp4') as HTMLAnchorElement;
const btnShareMp4 = document.getElementById('btn-share-mp4') as HTMLButtonElement;
const errorBanner = document.getElementById('error-banner')!;
const btnPrivacyTerms = document.getElementById('btn-privacy-terms') as HTMLButtonElement;
const privacyTermsDialog = document.getElementById('privacy-terms-dialog') as HTMLDialogElement;

// Application State
let mainClip: VideoClipInfo | null = null;
let overlayClip: VideoClipInfo | null = null;
let logoClip: LogoOverlayInfo | null = null;
let logoOwnedBlobUrl: string | null = null;
let syncResult: SyncResult | null = null;
let pickTarget: PickBeepTarget = 'none';
let activeBeepCheckStop: (() => void) | null = null;
let exportAbortController: AbortController | null = null;
let currentDownloadUrl: string | null = null;
let currentExportFile: File | null = null;

let placement: OverlayPlacement = {
  x: 0.65,
  y: 0.62,
  widthRatio: 0.32,
  borderRadius: 16,
  borderWidth: 3,
  borderColor: '#ffffff',
  opacity: 1,
  brightness: 1,
  shadow: true,
};

let activeLogoPreset: CornerPreset | null = 'top-right';

let logoPlacement: LogoPlacement = {
  anchor: 'main',
  x: 0.57,
  y: 0.03,
  widthRatio: 0.4,
  opacity: 0.9,
};

let trimSettings: TrimSettings = {
  mode: 'full-main',
  start: 0,
  end: 0,
  beepPreRoll: 0.5,
};

let audioMix: AudioMixSettings = {
  mainEnabled: true,
  mainVolume: 1.0,
  overlayEnabled: false,
  overlayVolume: 0.8,
};

let announceTimer = 0;
function announce(message: string): void {
  window.clearTimeout(announceTimer);
  announcer.textContent = message;
  announceTimer = window.setTimeout(() => {
    announcer.textContent = '';
  }, 1400);
}

function syncRangeInputCssVars(slider: HTMLInputElement): void {
  slider.style.setProperty('--attr-min', slider.min || '0');
  slider.style.setProperty('--attr-max', slider.max || '100');
  slider.style.setProperty('--control-value', slider.value);
}

for (const slider of document.querySelectorAll<HTMLInputElement>('input[type="range"]')) {
  syncRangeInputCssVars(slider);
  slider.addEventListener('input', () => syncRangeInputCssVars(slider));
}

// Controllers
const stage = new StageController(
  {
    canvas: stageCanvas,
    stageWrap,
    pipFrame,
    dragHandle: pipDragHandle,
    resizeHandle: pipResizeHandle,
    logoFrame,
    logoDragHandle,
    logoResizeHandle,
  },
  placement,
  logoPlacement,
  {
    onTimeUpdate: (tMain, playing) => {
      btnPlay.textContent = playing ? '⏸ Pause' : '▶ Play';
      const total = mainClip?.duration ?? 0;
      timeReadout.textContent = `${formatTimestamp(tMain)} / ${formatTimestamp(total)}`;
      timeline.setState({ currentTime: tMain });
    },
    onPlacementChange: (next, announceLabel) => {
      placement = next;
      const pct = Math.round(next.widthRatio * 100);
      sliderSize.value = String(pct);
      sliderSize.setAttribute('aria-valuetext', `${pct} percent of main width`);
      valSize.textContent = `${pct}%`;
      syncRangeInputCssVars(sliderSize);
      if (announceLabel) announce(announceLabel);
    },
    onLogoPlacementChange: (next, announceLabel) => {
      logoPlacement = next;
      if (announceLabel === 'Logo moved') {
        activeLogoPreset = null;
      }
      const pct = Math.round(next.widthRatio * 100);
      sliderLogoSize.value = String(pct);
      sliderLogoSize.setAttribute('aria-valuetext', `${pct} percent`);
      valLogoSize.textContent = `${pct}%`;
      syncRangeInputCssVars(sliderLogoSize);
      if (announceLabel) announce(announceLabel);
    },
  },
);

const timeline = new WaveformTimeline(timelineCanvas, {
  onSeek: (tMain) => {
    stage.seek(tMain);
  },
  onCustomTrimChange: (start, end) => {
    trimSettings = computeTrimRangeForMode('custom', getTimelineBounds(), {
      ...trimSettings,
      start,
      end,
    });
    refreshTrimUI();
  },
  onManualPickBeep: (target, approxClipTime) => {
    if (!mainClip || !overlayClip || !syncResult) return;
    if (target === 'main' && mainClip.pcmMono) {
      const snapped = snapBeepNearTimestamp(mainClip.pcmMono, mainClip.sampleRate, approxClipTime);
      syncResult = {
        ...syncResult,
        beepTimeMain: snapped.time,
        syncOffset: snapped.time - syncResult.beepTimeOverlay,
        frequencyHz: snapped.frequencyHz,
        method: 'manual',
      };
    } else if (target === 'overlay' && overlayClip.pcmMono) {
      const snapped = snapBeepNearTimestamp(
        overlayClip.pcmMono,
        overlayClip.sampleRate,
        approxClipTime,
      );
      syncResult = {
        ...syncResult,
        beepTimeOverlay: snapped.time,
        syncOffset: syncResult.beepTimeMain - snapped.time,
        frequencyHz: snapped.frequencyHz,
        method: 'manual',
      };
    }
    setPickMode('none');
    applyUpdatedSync(true);
    announce(`Updated ${target} beep timestamp`);
  },
});

function getTimelineBounds() {
  return {
    mainDuration: mainClip?.duration ?? 10,
    overlayDuration: overlayClip?.duration ?? 10,
    syncOffset: syncResult?.syncOffset ?? 0,
    beepTimeMain: syncResult?.beepTimeMain ?? 0,
  };
}

function showError(msg: string | null): void {
  if (!msg) {
    errorBanner.hidden = true;
    errorBanner.textContent = '';
  } else {
    errorBanner.hidden = false;
    errorBanner.textContent = msg;
  }
}

function formatClipMeta(clip: VideoClipInfo): string {
  const res = `${clip.width}×${clip.height}`;
  const dur = `${clip.duration.toFixed(2)}s`;
  const hdrTag = clip.isDolbyVision ? ' · Dolby Vision' : clip.isHdr ? ' · HDR' : '';
  const audioTag = clip.hasAudio ? 'Audio ✓' : 'No Audio';
  return `${res} · ${dur}${hdrTag} · ${audioTag}`;
}

async function ingestClip(slot: 'main' | 'overlay', file: File): Promise<void> {
  showError(null);
  const labelEl = slot === 'main' ? nameMain : nameOverlay;
  const metaEl = slot === 'main' ? metaMain : metaOverlay;
  const cardEl = slot === 'main' ? dropMain : dropOverlay;

  labelEl.textContent = `Analyzing ${file.name}…`;
  try {
    const info = await loadVideoClipInfo(file);
    if (slot === 'main') {
      if (mainClip) URL.revokeObjectURL(mainClip.url);
      mainClip = info;
    } else {
      if (overlayClip) URL.revokeObjectURL(overlayClip.url);
      overlayClip = info;
    }

    labelEl.textContent = info.name;
    metaEl.textContent = formatClipMeta(info);
    cardEl.classList.add('loaded');

    onClipsUpdated(true);
  } catch (err) {
    labelEl.textContent = 'Failed to load file';
    showError(err instanceof Error ? err.message : 'Could not decode video file.');
  }
}

async function loadLogoFromUrl(
  url: string,
  displayName: string,
  ownedBlob: boolean,
  preset: CornerPreset = 'top-right',
  silent = false,
): Promise<void> {
  showError(null);
  const img = new Image();
  img.decoding = 'async';

  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error('Could not decode logo image file.'));
    img.src = url;
  });

  if (logoOwnedBlobUrl) {
    URL.revokeObjectURL(logoOwnedBlobUrl);
    logoOwnedBlobUrl = null;
  }
  if (ownedBlob) {
    logoOwnedBlobUrl = url;
  }

  logoClip = {
    name: displayName,
    url,
    image: img,
    width: img.naturalWidth || 600,
    height: img.naturalHeight || 160,
  };

  stageEmpty.hidden = Boolean(mainClip);
  nameLogo.textContent = displayName;
  btnClearLogo.hidden = false;
  logoControlsWrap.hidden = false;

  stage.setLogoClip(logoClip);
  activeLogoPreset = preset;
  logoPlacement = applyLogoPreset(
    preset,
    stageCanvas.width,
    stageCanvas.height,
    stage.getOverlayAspect(),
    placement,
    stage.getLogoAspect(),
    logoPlacement,
  );
  stage.setLogoPlacement(logoPlacement);
  if (!silent) {
    announce(`Loaded logo ${displayName}`);
  }
}

function clearLogoOverlay(): void {
  if (logoOwnedBlobUrl) {
    URL.revokeObjectURL(logoOwnedBlobUrl);
    logoOwnedBlobUrl = null;
  }
  logoClip = null;
  nameLogo.textContent = 'No logo selected';
  btnClearLogo.hidden = true;
  logoControlsWrap.hidden = true;
  stageEmpty.hidden = Boolean(mainClip);
  stage.setLogoClip(null);
  announce('Removed logo overlay');
}

function resampleMonoLinear(pcm: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (fromRate === toRate) return pcm;
  const outLen = Math.max(1, Math.round((pcm.length * toRate) / fromRate));
  const out = new Float32Array(outLen);
  const ratio = fromRate / toRate;
  for (let i = 0; i < outLen; i++) {
    const srcPos = i * ratio;
    const i0 = Math.floor(srcPos);
    const i1 = Math.min(pcm.length - 1, i0 + 1);
    const frac = srcPos - i0;
    out[i] = pcm[i0] * (1 - frac) + pcm[i1] * frac;
  }
  return out;
}

function runAutoBeepSync(): void {
  if (!mainClip || !overlayClip) return;

  if (!mainClip.pcmMono || !overlayClip.pcmMono) {
    syncResult = {
      beepTimeMain: 0,
      beepTimeOverlay: 0,
      syncOffset: 0,
      frequencyHz: 0,
      confidence: 0,
      method: 'manual',
      mainCandidates: [],
      overlayCandidates: [],
    };
    applyUpdatedSync(false);
    showError(
      'One or both clips do not have an audio track — aligned at 0.00s. You can still adjust offset manually.',
    );
    return;
  }

  const targetSr = mainClip.sampleRate;
  const overlayPcm = resampleMonoLinear(
    overlayClip.pcmMono,
    overlayClip.sampleRate,
    targetSr,
  );

  syncResult = synchronizeByBeep(mainClip.pcmMono, overlayPcm, targetSr);
  applyUpdatedSync(true);
}

function onClipsUpdated(autoSnapCorner: boolean): void {
  stageEmpty.hidden = Boolean(mainClip);
  stage.setClips(mainClip, overlayClip);

  if (mainClip && overlayClip && autoSnapCorner) {
    placement = applyCornerPreset(
      'bottom-right',
      stageCanvas.width,
      stageCanvas.height,
      stage.getOverlayAspect(),
      placement,
    );
    stage.setPlacement(placement);
  }

  // Re-snap logo to its chosen preset when main/overlay video dimensions update
  if (logoClip && activeLogoPreset) {
    logoPlacement = applyLogoPreset(
      activeLogoPreset,
      stageCanvas.width,
      stageCanvas.height,
      stage.getOverlayAspect(),
      placement,
      stage.getLogoAspect(),
      logoPlacement,
    );
    stage.setLogoPlacement(logoPlacement);
  }

  const hasBoth = Boolean(mainClip && overlayClip);
  btnPlay.disabled = !mainClip;
  btnSwapClips.disabled = !hasBoth;
  btnExport.disabled = !hasBoth;
  btnJumpBeep.disabled = !hasBoth;
  btnVerifyBeep.disabled = !hasBoth;
  btnPickMainBeep.disabled = !hasBoth;
  btnPickOverlayBeep.disabled = !hasBoth;
  btnResync.disabled = !hasBoth;
  inputTrimStart.disabled = !mainClip;
  inputTrimEnd.disabled = !mainClip;
  for (const b of nudgeButtons) b.disabled = !hasBoth;

  if (hasBoth) {
    runAutoBeepSync();
  } else if (mainClip) {
    trimSettings = computeTrimRangeForMode(trimSettings.mode, getTimelineBounds(), trimSettings);
    refreshTrimUI();
    timeline.setState({ mainClip, overlayClip, sync: null, trim: trimSettings });
  }
}

function applyUpdatedSync(seekToBeepPreview: boolean): void {
  if (!syncResult || !mainClip || !overlayClip) return;

  stage.setSyncOffset(syncResult.syncOffset);

  if (trimSettings.mode !== 'custom') {
    trimSettings = computeTrimRangeForMode(trimSettings.mode, getTimelineBounds(), trimSettings);
  } else {
    trimSettings = computeTrimRangeForMode('custom', getTimelineBounds(), trimSettings);
  }

  const sign = syncResult.syncOffset >= 0 ? '+' : '-';
  const absOff = Math.abs(syncResult.syncOffset).toFixed(3);
  const confPct = Math.round(syncResult.confidence * 100);

  syncBadge.classList.add('synced');
  syncBadge.textContent =
    syncResult.method === 'auto' ? `Synced (${confPct}% match)` : 'Manual Sync';
  syncDetail.textContent = `Main beep @ ${syncResult.beepTimeMain.toFixed(3)}s · Overlay beep @ ${syncResult.beepTimeOverlay.toFixed(3)}s · Offset Δt = ${sign}${absOff}s (${syncResult.frequencyHz} Hz)`;

  refreshTrimUI();
  timeline.setState({
    mainClip,
    overlayClip,
    sync: syncResult,
    trim: trimSettings,
  });

  if (seekToBeepPreview) {
    stage.seek(syncResult.beepTimeMain);
  }
}

function refreshTrimUI(): void {
  for (const btn of trimModeButtons) {
    btn.classList.toggle('active', btn.dataset.trimMode === trimSettings.mode);
  }
  inputTrimStart.value = formatTimestamp(trimSettings.start);
  inputTrimEnd.value = formatTimestamp(trimSettings.end);
  const outDur = Math.max(0, trimSettings.end - trimSettings.start);
  trimSummary.textContent = `Output duration: ${outDur.toFixed(2)}s (${formatTimestamp(trimSettings.start, false)} → ${formatTimestamp(trimSettings.end, false)})`;

  stage.setTrim(trimSettings);
  timeline.setState({ trim: trimSettings });
}

function setPickMode(next: PickBeepTarget): void {
  pickTarget = pickTarget === next ? 'none' : next;
  btnPickMainBeep.classList.toggle('active-pick', pickTarget === 'main');
  btnPickOverlayBeep.classList.toggle('active-pick', pickTarget === 'overlay');
  timeline.setState({ pickTarget });
}

// Wire Video Dropzones & File Inputs
function setupDropzone(card: HTMLElement, input: HTMLInputElement, slot: 'main' | 'overlay'): void {
  input.addEventListener('change', () => {
    const f = input.files?.[0];
    if (f) void ingestClip(slot, f);
    input.value = '';
  });

  card.addEventListener('dragover', (e) => {
    e.preventDefault();
    card.classList.add('dragover');
  });
  card.addEventListener('dragleave', () => card.classList.remove('dragover'));
  card.addEventListener('drop', (e) => {
    e.preventDefault();
    card.classList.remove('dragover');
    const f = e.dataTransfer?.files?.[0];
    if (f) void ingestClip(slot, f);
  });
}

setupDropzone(dropMain, inputMain, 'main');
setupDropzone(dropOverlay, inputOverlay, 'overlay');

// Wire Logo Overlay Upload, Dropzone, Brand Logo & Controls
inputLogo.addEventListener('change', () => {
  const f = inputLogo.files?.[0];
  if (f) {
    const blobUrl = URL.createObjectURL(f);
    void loadLogoFromUrl(blobUrl, f.name, true).catch((err) => {
      URL.revokeObjectURL(blobUrl);
      showError(err instanceof Error ? err.message : 'Failed to load logo image.');
    });
  }
  inputLogo.value = '';
});

dropLogo.addEventListener('dragover', (e) => {
  e.preventDefault();
  dropLogo.classList.add('dragover');
});
dropLogo.addEventListener('dragleave', () => dropLogo.classList.remove('dragover'));
dropLogo.addEventListener('drop', (e) => {
  e.preventDefault();
  dropLogo.classList.remove('dragover');
  const f = e.dataTransfer?.files?.[0];
  if (f) {
    const blobUrl = URL.createObjectURL(f);
    void loadLogoFromUrl(blobUrl, f.name, true).catch((err) => {
      URL.revokeObjectURL(blobUrl);
      showError(err instanceof Error ? err.message : 'Failed to load logo image.');
    });
  }
});

btnUseBrandLogo.addEventListener('click', () => {
  logoPlacement = { ...logoPlacement, widthRatio: 0.4 };
  sliderLogoSize.value = '40';
  valLogoSize.textContent = '40%';
  sliderLogoSize.setAttribute('aria-valuetext', '40 percent');
  syncRangeInputCssVars(sliderLogoSize);

  void loadLogoFromUrl('./beepsync-logo.png', 'beepsync-logo.png', false, 'top-right').catch((err) => {
    showError(err instanceof Error ? err.message : 'Failed to load beepsync.org logo.');
  });
});

btnClearLogo.addEventListener('click', clearLogoOverlay);

selectLogoAnchor.addEventListener('change', () => {
  const anchor = selectLogoAnchor.value as LogoAnchorTarget;
  const defaultRatio = anchor === 'overlay' ? 0.35 : 0.4;
  logoPlacement = {
    ...logoPlacement,
    anchor,
    widthRatio: defaultRatio,
  };
  sliderLogoSize.value = String(Math.round(defaultRatio * 100));
  valLogoSize.textContent = `${Math.round(defaultRatio * 100)}%`;
  syncRangeInputCssVars(sliderLogoSize);

  activeLogoPreset = 'top-right';
  logoPlacement = applyLogoPreset(
    'top-right',
    stageCanvas.width,
    stageCanvas.height,
    stage.getOverlayAspect(),
    placement,
    stage.getLogoAspect(),
    logoPlacement,
  );
  stage.setLogoPlacement(logoPlacement);
  announce(`Logo anchored on top of ${anchor === 'overlay' ? 'overlay video' : 'main video'}`);
});

for (const btn of logoCornerButtons) {
  btn.addEventListener('click', () => {
    const preset = btn.dataset.logoCorner as CornerPreset;
    activeLogoPreset = preset;
    logoPlacement = applyLogoPreset(
      preset,
      stageCanvas.width,
      stageCanvas.height,
      stage.getOverlayAspect(),
      placement,
      stage.getLogoAspect(),
      logoPlacement,
    );
    stage.setLogoPlacement(logoPlacement);
    announce(`Logo placed ${preset.replace('-', ' ')}`);
  });
}

sliderLogoSize.addEventListener('input', () => {
  const pct = Number(sliderLogoSize.value);
  valLogoSize.textContent = `${pct}%`;
  sliderLogoSize.setAttribute('aria-valuetext', `${pct} percent`);
  logoPlacement = { ...logoPlacement, widthRatio: pct / 100 };
  stage.setLogoPlacement(logoPlacement);
});

sliderLogoOpacity.addEventListener('input', () => {
  const pct = Number(sliderLogoOpacity.value);
  valLogoOpacity.textContent = `${pct}%`;
  sliderLogoOpacity.setAttribute('aria-valuetext', `${pct} percent`);
  logoPlacement = { ...logoPlacement, opacity: pct / 100 };
  stage.setLogoPlacement(logoPlacement);
});

// Swap Main <-> Overlay
btnSwapClips.addEventListener('click', () => {
  if (!mainClip || !overlayClip) return;
  const tmp = mainClip;
  mainClip = overlayClip;
  overlayClip = tmp;

  nameMain.textContent = mainClip.name;
  metaMain.textContent = formatClipMeta(mainClip);
  nameOverlay.textContent = overlayClip.name;
  metaOverlay.textContent = formatClipMeta(overlayClip);

  onClipsUpdated(true);
  announce('Swapped main and overlay videos');
});

// Transport & Sync Verification
btnPlay.addEventListener('click', () => {
  activeBeepCheckStop?.();
  activeBeepCheckStop = null;
  stage.togglePlay();
});

btnJumpBeep.addEventListener('click', () => {
  if (!syncResult) return;
  stage.pause();
  stage.seek(syncResult.beepTimeMain);
});

btnVerifyBeep.addEventListener('click', async () => {
  if (!mainClip || !overlayClip || !syncResult) return;
  stage.pause();

  if (activeBeepCheckStop) {
    activeBeepCheckStop();
    activeBeepCheckStop = null;
    btnVerifyBeep.textContent = '🔊 Play 3s Sync Check';
    return;
  }

  btnVerifyBeep.textContent = '⏹ Stop Sync Check';
  stage.seek(Math.max(0, syncResult.beepTimeMain - 1.0));

  const handle = await playSyncVerificationWindow({
    mainFile: mainClip.file,
    overlayFile: overlayClip.file,
    beepTimeMain: syncResult.beepTimeMain,
    syncOffset: syncResult.syncOffset,
    mainDuration: mainClip.duration,
    onEnded: () => {
      activeBeepCheckStop = null;
      btnVerifyBeep.textContent = '🔊 Play 3s Sync Check';
    },
  });
  activeBeepCheckStop = handle.stop;
});

// Fine Nudge & Manual Beep Pick
for (const btn of nudgeButtons) {
  btn.addEventListener('click', () => {
    if (!syncResult) return;
    const delta = Number(btn.dataset.nudge || 0);
    syncResult = {
      ...syncResult,
      syncOffset: syncResult.syncOffset + delta,
      beepTimeOverlay: Math.max(0, syncResult.beepTimeOverlay - delta),
      method: 'manual',
    };
    applyUpdatedSync(false);
  });
}

btnPickMainBeep.addEventListener('click', () => setPickMode('main'));
btnPickOverlayBeep.addEventListener('click', () => setPickMode('overlay'));
btnResync.addEventListener('click', () => {
  setPickMode('none');
  runAutoBeepSync();
  announce('Re-ran automatic beep synchronization');
});

// Overlay Placement Inspector Controls
for (const btn of cornerButtons) {
  btn.addEventListener('click', () => {
    const preset = btn.dataset.corner as CornerPreset;
    placement = applyCornerPreset(
      preset,
      stageCanvas.width,
      stageCanvas.height,
      stage.getOverlayAspect(),
      placement,
    );
    stage.setPlacement(placement);
    announce(`Overlay docked ${preset.replace('-', ' ')}`);
  });
}

sliderSize.addEventListener('input', () => {
  const pct = Number(sliderSize.value);
  valSize.textContent = `${pct}%`;
  sliderSize.setAttribute('aria-valuetext', `${pct} percent of main width`);
  placement = { ...placement, widthRatio: pct / 100 };
  stage.setPlacement(placement);
});

sliderRadius.addEventListener('input', () => {
  const px = Number(sliderRadius.value);
  valRadius.textContent = `${px} px`;
  sliderRadius.setAttribute('aria-valuetext', `${px} pixels`);
  placement = { ...placement, borderRadius: px };
  stage.setPlacement(placement);
});

sliderBorder.addEventListener('input', () => {
  const px = Number(sliderBorder.value);
  valBorder.textContent = `${px} px`;
  sliderBorder.setAttribute('aria-valuetext', `${px} pixels`);
  placement = { ...placement, borderWidth: px };
  stage.setPlacement(placement);
});

sliderOpacity.addEventListener('input', () => {
  const pct = Number(sliderOpacity.value);
  valOpacity.textContent = `${pct}%`;
  sliderOpacity.setAttribute('aria-valuetext', `${pct} percent`);
  placement = { ...placement, opacity: pct / 100 };
  stage.setPlacement(placement);
});

sliderBrightness.addEventListener('input', () => {
  const pct = Number(sliderBrightness.value);
  valBrightness.textContent = `${pct}%`;
  sliderBrightness.setAttribute('aria-valuetext', `${pct} percent`);
  placement = { ...placement, brightness: pct / 100 };
  stage.setPlacement(placement);
});

chkShadow.addEventListener('change', () => {
  placement = { ...placement, shadow: chkShadow.checked };
  stage.setPlacement(placement);
});

inputBorderColor.addEventListener('input', () => {
  placement = { ...placement, borderColor: inputBorderColor.value };
  stage.setPlacement(placement);
});

// Trim Controls
for (const btn of trimModeButtons) {
  btn.addEventListener('click', () => {
    const mode = btn.dataset.trimMode as TrimMode;
    trimSettings = computeTrimRangeForMode(mode, getTimelineBounds(), trimSettings);
    refreshTrimUI();
  });
}

function handleManualTrimInput(): void {
  if (!mainClip) return;
  const parsedStart = parseTimestampInput(inputTrimStart.value);
  const parsedEnd = parseTimestampInput(inputTrimEnd.value);
  trimSettings = computeTrimRangeForMode('custom', getTimelineBounds(), {
    ...trimSettings,
    start: parsedStart ?? trimSettings.start,
    end: parsedEnd ?? trimSettings.end,
  });
  refreshTrimUI();
}

inputTrimStart.addEventListener('change', handleManualTrimInput);
inputTrimEnd.addEventListener('change', handleManualTrimInput);

// Audio Mixer Controls
function syncAudioMixerState(): void {
  const mainVolPct = Number(sliderVolMain.value);
  const ovVolPct = Number(sliderVolOverlay.value);

  audioMix = {
    mainEnabled: chkAudioMain.checked,
    mainVolume: mainVolPct / 100,
    overlayEnabled: chkAudioOverlay.checked,
    overlayVolume: ovVolPct / 100,
  };

  valVolMain.textContent = chkAudioMain.checked ? `${mainVolPct}%` : 'Muted';
  sliderVolMain.setAttribute(
    'aria-valuetext',
    chkAudioMain.checked ? `${mainVolPct} percent` : 'Muted',
  );

  valVolOverlay.textContent = chkAudioOverlay.checked ? `${ovVolPct}%` : 'Muted';
  sliderVolOverlay.setAttribute(
    'aria-valuetext',
    chkAudioOverlay.checked ? `${ovVolPct} percent` : 'Muted',
  );

  stage.setAudioMix(audioMix);
}

chkAudioMain.addEventListener('change', syncAudioMixerState);
sliderVolMain.addEventListener('input', () => {
  if (!chkAudioMain.checked && Number(sliderVolMain.value) > 0) {
    chkAudioMain.checked = true;
  }
  syncAudioMixerState();
});

chkAudioOverlay.addEventListener('change', syncAudioMixerState);
sliderVolOverlay.addEventListener('input', () => {
  if (!chkAudioOverlay.checked && Number(sliderVolOverlay.value) > 0) {
    chkAudioOverlay.checked = true;
  }
  syncAudioMixerState();
});

// Export Combined MP4
btnExport.addEventListener('click', async () => {
  if (!mainClip || !overlayClip) return;

  stage.pause();
  activeBeepCheckStop?.();
  showError(null);
  exportReadyBox.hidden = true;
  exportProgressBox.hidden = false;
  exportProgress.removeAttribute('value');
  exportProgressLabel.textContent = 'Preparing encoders…';
  exportProgressPct.textContent = '';
  btnExport.disabled = true;

  exportAbortController = new AbortController();

  try {
    const blob = await exportCombinedMp4({
      mainClip,
      overlayClip,
      syncOffset: syncResult?.syncOffset ?? 0,
      placement,
      logoClip,
      logoPlacement,
      trim: trimSettings,
      audioMix,
      resolution: selectResolution.value as ExportResolution,
      toneMapHdr: chkHdrTonemap.checked,
      signal: exportAbortController.signal,
      onProgress: (prog) => {
        const pct = Math.round(prog.fraction * 100);
        exportProgress.value = pct;
        exportProgressLabel.textContent = prog.message;
        exportProgressPct.textContent = `${pct}%`;
      },
    });

    if (currentDownloadUrl) {
      URL.revokeObjectURL(currentDownloadUrl);
    }
    currentDownloadUrl = URL.createObjectURL(blob);

    const baseMain = mainClip.name.replace(/\.[^.]+$/, '');
    const outFileName = `${baseMain}-synced.mp4`;
    currentExportFile = new File([blob], outFileName, { type: 'video/mp4' });

    const sizeMb = (blob.size / (1024 * 1024)).toFixed(2);
    linkDownloadMp4.href = currentDownloadUrl;
    linkDownloadMp4.download = outFileName;
    exportedPreviewVideo.src = currentDownloadUrl;
    exportedPreviewVideo.load();

    const canShareFile =
      typeof navigator.canShare === 'function' &&
      navigator.canShare({ files: [currentExportFile] });
    btnShareMp4.hidden = !canShareFile;

    exportReadyMsg.textContent = `Combined MP4 ready (${sizeMb} MB)`;
    exportReadyBox.hidden = false;
    announce(`Combined MP4 export complete, ${sizeMb} megabytes ready to download.`);
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      announce('Export canceled.');
    } else {
      showError(err instanceof Error ? err.message : 'MP4 export failed.');
    }
  } finally {
    exportProgressBox.hidden = true;
    btnExport.disabled = !(mainClip && overlayClip);
    exportAbortController = null;
  }
});

btnCancelExport.addEventListener('click', () => {
  exportAbortController?.abort();
});

btnShareMp4.addEventListener('click', async () => {
  if (!currentExportFile || typeof navigator.share !== 'function') return;
  try {
    await navigator.share({
      files: [currentExportFile],
      title: currentExportFile.name,
    });
  } catch (err) {
    if (!(err instanceof DOMException && err.name === 'AbortError')) {
      showError(err instanceof Error ? err.message : 'Could not open share sheet.');
    }
  }
});

// Privacy & Terms modal dialog + light-dismiss fallback for browsers without <dialog closedby>
btnPrivacyTerms.addEventListener('click', () => {
  privacyTermsDialog.showModal();
});

privacyTermsDialog.addEventListener('close', () => {
  privacyTermsDialog.returnValue = '';
});

if (!('closedBy' in HTMLDialogElement.prototype)) {
  const isOutsideDialog = (e: PointerEvent, dialog: HTMLDialogElement) => {
    const r = dialog.getBoundingClientRect();
    return (
      e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom
    );
  };
  let pressedOutside = false;
  privacyTermsDialog.addEventListener('pointerdown', (e) => {
    pressedOutside = isOutsideDialog(e, privacyTermsDialog);
  });
  privacyTermsDialog.addEventListener('pointerup', (e) => {
    if (pressedOutside && isOutsideDialog(e, privacyTermsDialog)) {
      privacyTermsDialog.close();
    }
  });
}

// Initial render + load default beepsync.org logo (40% width, Top-Right, removable)
timeline.draw();
stage.renderCurrentFrame();
void loadLogoFromUrl('./beepsync-logo.png', 'beepsync-logo.png', false, 'top-right', true).catch(
  () => {},
);

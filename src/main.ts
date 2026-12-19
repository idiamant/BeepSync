import { playSyncVerificationWindow } from './audio/audioMixer';
import {
  detectSingleVideoBeep,
  snapBeepNearTimestamp,
  synchronizeByBeep,
} from './audio/beepSync';
import { loadVideoClipInfo } from './audio/mediaLoader';
import { exportCombinedMp4 } from './export/mp4Exporter';
import {
  clearSavedWorkspaceSession,
  initPageLifecycleSessionPolicy,
  loadFullWorkspaceSession,
  type PersistedWorkspaceSettings,
  saveSessionClipFile,
  saveSessionCustomLogo,
  saveSessionExportedMp4,
  saveSessionSettings,
  setExportInProgressMarker,
} from './storage/sessionStore';
import {
  computeTrimRangeForMode,
  formatTimestamp,
  parseTimestampInput,
} from './timeline/trimLogic';
import type {
  AudioMixSettings,
  CornerPreset,
  ExportResolution,
  GunshotSensitivity,
  LogoAnchorTarget,
  LogoOverlayInfo,
  LogoPlacement,
  OverlayPlacement,
  ShotTimerPosition,
  SplitsTablePosition,
  SyncResult,
  TrimMode,
  TrimSettings,
  VideoClipInfo,
} from './types';
import { applyCornerPreset, applyLogoPreset } from './ui/compositorDraw';
import { StageController } from './ui/stageController';
import { type PickBeepTarget, WaveformTimeline } from './ui/waveformTimeline';

const DEFAULT_OVERLAY_PRESET: CornerPreset = 'top-center';
const DEFAULT_LOGO_PRESET: CornerPreset = 'bottom-left';
const DEFAULT_SHOT_TIMER_ENABLED = true;
const DEFAULT_SHOT_TIMER_POS: ShotTimerPosition = 'bottom-right';
const DEFAULT_SHOT_TIMER_SENSITIVITY: GunshotSensitivity = 'normal';
const DEFAULT_SHOW_SPLITS = true;
const DEFAULT_SPLITS_POS: SplitsTablePosition = 'with-timer';

function createDefaultPlacement(): OverlayPlacement {
  return {
    x: 0.25,
    y: 0.03,
    widthRatio: 0.5,
    borderRadius: 16,
    borderWidth: 3,
    borderColor: '#ffffff',
    opacity: 1,
    brightness: 1,
    shadow: true,
  };
}

function createDefaultLogoPlacement(): LogoPlacement {
  return {
    anchor: 'main',
    x: 0.03,
    y: 0.85,
    widthRatio: 0.4,
    opacity: 0.9,
  };
}

function createDefaultTrimSettings(): TrimSettings {
  return {
    mode: 'overlap-only',
    start: 0,
    end: 0,
    beepPreRoll: 2.0,
  };
}

function createDefaultAudioMix(): AudioMixSettings {
  return {
    mainEnabled: true,
    mainVolume: 1.0,
    overlayEnabled: false,
    overlayVolume: 0.8,
  };
}

// DOM Elements
const announcer = document.getElementById('sr-announcer')!;
const btnSwapClips = document.getElementById('btn-swap-clips') as HTMLButtonElement;
const btnStartOver = document.getElementById('btn-start-over') as HTMLButtonElement;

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
const transportAdvancedControls = document.getElementById('transport-advanced-controls')!;
const btnJumpBeep = document.getElementById('btn-jump-beep') as HTMLButtonElement;
const btnVerifyBeep = document.getElementById('btn-verify-beep') as HTMLButtonElement;
const timeReadout = document.getElementById('time-readout')!;

const syncBadge = document.getElementById('sync-badge')!;
const syncDetail = document.getElementById('sync-detail')!;
const syncAdvancedControls = document.getElementById('sync-advanced-controls')!;
const waveformAdvancedWrap = document.getElementById('waveform-advanced-wrap')!;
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
const chkShotTimer = document.getElementById('chk-shot-timer') as HTMLInputElement;
const shotTimerOptionsRow = document.getElementById('shot-timer-options')!;
const selectShotTimerPos = document.getElementById('select-shot-timer-pos') as HTMLSelectElement;
const selectShotTimerSensitivity = document.getElementById(
  'select-shot-timer-sensitivity',
) as HTMLSelectElement;
const chkSplitsTable = document.getElementById('chk-splits-table') as HTMLInputElement;
const splitsPosRow = document.getElementById('splits-pos-row')!;
const selectSplitsPos = document.getElementById('select-splits-pos') as HTMLSelectElement;
const btnExport = document.getElementById('btn-export') as HTMLButtonElement;
const exportDefaultsSummary = document.getElementById('export-defaults-summary')!;
const btnToggleAdvanced = document.getElementById('btn-toggle-advanced') as HTMLButtonElement;
const advancedModeStateLabel = document.getElementById('advanced-mode-state')!;
const advancedInspectorPanels = document.getElementById('advanced-inspector-panels')!;
const exportFloatingBanner = document.getElementById('export-floating-banner')!;
const exportFloatingPct = document.getElementById('export-floating-pct')!;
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
let logoMode: 'brand' | 'custom' | 'none' = 'brand';
let syncResult: SyncResult | null = null;
let pickTarget: PickBeepTarget = 'none';
let activeBeepCheckStop: (() => void) | null = null;
let exportAbortController: AbortController | null = null;
let currentDownloadUrl: string | null = null;
let currentExportFile: File | null = null;
let isRestoringOrResetting = false;
let advancedMode = false;

let activeOverlayPreset: CornerPreset | null = DEFAULT_OVERLAY_PRESET;
let placement: OverlayPlacement = createDefaultPlacement();

let activeLogoPreset: CornerPreset | null = DEFAULT_LOGO_PRESET;
let logoPlacement: LogoPlacement = createDefaultLogoPlacement();

let trimSettings: TrimSettings = createDefaultTrimSettings();
let audioMix: AudioMixSettings = createDefaultAudioMix();

let announceTimer = 0;
function announce(message: string): void {
  const docWithAriaNotify = document as Document & {
    ariaNotify?: (announcement: string) => void;
  };
  if (typeof docWithAriaNotify.ariaNotify === 'function') {
    docWithAriaNotify.ariaNotify(message);
    return;
  }
  window.clearTimeout(announceTimer);
  announcer.textContent = message;
  announceTimer = window.setTimeout(() => {
    announcer.textContent = '';
  }, 1400);
}

let activeWakeLock: WakeLockSentinel | null = null;
async function requestExportWakeLock(): Promise<void> {
  try {
    if ('wakeLock' in navigator && document.visibilityState === 'visible') {
      activeWakeLock = await navigator.wakeLock.request('screen');
    }
  } catch {
    activeWakeLock = null;
  }
}

async function releaseExportWakeLock(): Promise<void> {
  try {
    await activeWakeLock?.release();
  } catch {
    // Ignore release errors
  } finally {
    activeWakeLock = null;
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && exportAbortController) {
    void requestExportWakeLock();
  }
});

function syncRangeInputCssVars(slider: HTMLInputElement): void {
  slider.style.setProperty('--attr-min', slider.min || '0');
  slider.style.setProperty('--attr-max', slider.max || '100');
  slider.style.setProperty('--control-value', slider.value);
}

function refreshAllSliderCssVars(): void {
  for (const slider of document.querySelectorAll<HTMLInputElement>('input[type="range"]')) {
    syncRangeInputCssVars(slider);
  }
}

for (const slider of document.querySelectorAll<HTMLInputElement>('input[type="range"]')) {
  syncRangeInputCssVars(slider);
  slider.addEventListener('input', () => syncRangeInputCssVars(slider));
}

function formatPresetDisplay(preset: CornerPreset | null): string {
  if (!preset) return 'Custom';
  return preset
    .split('-')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('-');
}

function formatTrimModeDisplay(mode: TrimMode): string {
  switch (mode) {
    case 'overlap-only':
      return 'Overlap Only';
    case 'full-main':
      return 'Full Main';
    case 'from-beep':
      return 'From Beep';
    case 'custom':
      return 'Custom Trim';
  }
}

function updateExportSummaryText(): void {
  const isSingleVideo = Boolean(mainClip && !overlayClip);
  const pipPart = isSingleVideo
    ? 'Single Video (No PiP)'
    : `PiP ${Math.round(placement.widthRatio * 100)}% ${formatPresetDisplay(activeOverlayPreset)}`;
  const logoPart =
    logoMode === 'none'
      ? 'No Logo'
      : `Logo ${formatPresetDisplay(activeLogoPreset)}`;
  const trimPart =
    isSingleVideo && (trimSettings.mode === 'overlap-only' || trimSettings.mode === 'from-beep')
      ? 'Trim From Beep'
      : formatTrimModeDisplay(trimSettings.mode);
  const timerPart = chkShotTimer.checked
    ? chkSplitsTable.checked
      ? 'Timer, Shots & Splits ON'
      : 'Timer & Shots ON'
    : 'Timer OFF';
  const resVal = selectResolution.value;
  const resPart = resVal === 'original' ? 'Original Res' : resVal;

  exportDefaultsSummary.textContent = `${pipPart} · ${logoPart} · ${trimPart} · ${timerPart} · ${resPart}`;
}

function updateStartOverButtonState(): void {
  const hasNonDefaultSettings =
    advancedMode ||
    logoMode !== 'brand' ||
    trimSettings.mode !== 'overlap-only' ||
    chkShotTimer.checked !== DEFAULT_SHOT_TIMER_ENABLED ||
    chkSplitsTable.checked !== DEFAULT_SHOW_SPLITS ||
    Math.round(placement.widthRatio * 100) !== 50 ||
    activeOverlayPreset !== DEFAULT_OVERLAY_PRESET;

  btnStartOver.disabled = !(
    mainClip ||
    overlayClip ||
    currentDownloadUrl ||
    hasNonDefaultSettings
  );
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
      if (announceLabel && announceLabel.startsWith('Overlay moved')) {
        activeOverlayPreset = null;
      }
      const pct = Math.round(next.widthRatio * 100);
      sliderSize.value = String(pct);
      sliderSize.setAttribute('aria-valuetext', `${pct} percent of main width`);
      valSize.textContent = `${pct}%`;
      syncRangeInputCssVars(sliderSize);
      if (announceLabel) announce(announceLabel);
      schedulePersistSettings();
    },
    onLogoPlacementChange: (next, announceLabel) => {
      logoPlacement = next;
      if (announceLabel && announceLabel.startsWith('Logo moved')) {
        activeLogoPreset = null;
      }
      const pct = Math.round(next.widthRatio * 100);
      sliderLogoSize.value = String(pct);
      sliderLogoSize.setAttribute('aria-valuetext', `${pct} percent`);
      valLogoSize.textContent = `${pct}%`;
      syncRangeInputCssVars(sliderLogoSize);
      if (announceLabel) announce(announceLabel);
      schedulePersistSettings();
    },
  },
);

const timeline = new WaveformTimeline(timelineCanvas, {
  onSeek: (tMain) => {
    stage.seek(tMain);
    schedulePersistSettings();
  },
  onCustomTrimChange: (start, end) => {
    trimSettings = computeTrimRangeForMode('custom', getTimelineBounds(), {
      ...trimSettings,
      start,
      end,
    });
    refreshTrimUI();
    schedulePersistSettings();
  },
  onManualPickBeep: (target, approxClipTime) => {
    if (!mainClip || !syncResult) return;
    if (target === 'main' && mainClip.pcmMono) {
      const snapped = snapBeepNearTimestamp(mainClip.pcmMono, mainClip.sampleRate, approxClipTime);
      syncResult = {
        ...syncResult,
        beepTimeMain: snapped.time,
        syncOffset: overlayClip ? snapped.time - syncResult.beepTimeOverlay : 0,
        frequencyHz: snapped.frequencyHz,
        confidence: Math.max(syncResult.confidence, 0.9),
        method: 'manual',
      };
    } else if (target === 'overlay' && overlayClip?.pcmMono) {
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
    } else {
      return;
    }
    setPickMode('none');
    applyUpdatedSync(true);
    announce(`Updated ${target} beep timestamp`);
    schedulePersistSettings(true);
  },
});

function setAdvancedMode(enabled: boolean, announceChange = false): void {
  advancedMode = enabled;
  document.body.classList.toggle('advanced-mode-open', enabled);
  btnToggleAdvanced.setAttribute('aria-expanded', String(enabled));
  advancedModeStateLabel.textContent = enabled ? 'On' : 'Off';

  advancedInspectorPanels.hidden = !enabled;
  transportAdvancedControls.hidden = !enabled;
  syncAdvancedControls.hidden = !enabled;
  waveformAdvancedWrap.hidden = !enabled;

  if (!enabled && pickTarget !== 'none') {
    setPickMode('none');
  }

  stage.setInteractiveHandlesEnabled(enabled);
  requestAnimationFrame(() => {
    stage.syncPipFrameDOM();
    stage.syncLogoFrameDOM();
    if (enabled) {
      timeline.draw();
    }
  });

  if (announceChange) {
    announce(enabled ? 'Advanced settings opened' : 'Advanced settings closed');
  }
}

function buildCurrentSettingsSnapshot(): PersistedWorkspaceSettings {
  return {
    updatedAt: Date.now(),
    advancedMode,
    syncResult,
    placement,
    activeOverlayPreset,
    logoPlacement,
    activeLogoPreset,
    logoMode,
    trimSettings,
    audioMix,
    resolution: selectResolution.value as ExportResolution,
    toneMapHdr: chkHdrTonemap.checked,
    shotTimer: {
      enabled: chkShotTimer.checked,
      position: selectShotTimerPos.value as ShotTimerPosition,
      sensitivity: selectShotTimerSensitivity.value as GunshotSensitivity,
      showSplits: chkSplitsTable.checked,
      splitsPosition: selectSplitsPos.value as SplitsTablePosition,
    },
    playheadTime: stage.getCurrentTime(),
  };
}

let persistTimer = 0;
function schedulePersistSettings(immediate = false): void {
  updateExportSummaryText();
  updateStartOverButtonState();
  if (isRestoringOrResetting) return;
  window.clearTimeout(persistTimer);
  if (immediate) {
    void saveSessionSettings(buildCurrentSettingsSnapshot());
    return;
  }
  persistTimer = window.setTimeout(() => {
    if (!isRestoringOrResetting) {
      void saveSessionSettings(buildCurrentSettingsSnapshot());
    }
  }, 220);
}

function getTimelineBounds() {
  return {
    mainDuration: mainClip?.duration ?? 10,
    overlayDuration: overlayClip?.duration ?? 10,
    syncOffset: overlayClip ? (syncResult?.syncOffset ?? 0) : 0,
    beepTimeMain: syncResult?.beepTimeMain ?? 0,
    hasOverlay: Boolean(overlayClip),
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

function clearExportResultUI(deletePersisted = true): void {
  exportedPreviewVideo.pause();
  exportedPreviewVideo.removeAttribute('src');
  exportedPreviewVideo.load();
  if (currentDownloadUrl) {
    URL.revokeObjectURL(currentDownloadUrl);
    currentDownloadUrl = null;
  }
  currentExportFile = null;
  linkDownloadMp4.removeAttribute('href');
  btnShareMp4.hidden = true;
  exportReadyBox.hidden = true;
  if (deletePersisted && !isRestoringOrResetting) {
    void saveSessionExportedMp4(null);
  }
  updateStartOverButtonState();
}

function presentExportedMp4Blob(blob: Blob, outFileName: string, readyMessage: string): void {
  clearExportResultUI(false);
  currentDownloadUrl = URL.createObjectURL(blob);
  currentExportFile = new File([blob], outFileName, { type: 'video/mp4' });

  linkDownloadMp4.href = currentDownloadUrl;
  linkDownloadMp4.download = outFileName;
  exportedPreviewVideo.src = currentDownloadUrl;
  exportedPreviewVideo.load();

  const canShareFile =
    typeof navigator.canShare === 'function' &&
    navigator.canShare({ files: [currentExportFile] });
  btnShareMp4.hidden = !canShareFile;

  exportReadyMsg.textContent = readyMessage;
  exportReadyBox.hidden = false;
  updateStartOverButtonState();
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

    clearExportResultUI(true);
    onClipsUpdated(true);
    void saveSessionClipFile(slot, file);
    schedulePersistSettings(true);
  } catch (err) {
    labelEl.textContent = 'Failed to load file';
    showError(err instanceof Error ? err.message : 'Could not decode video file.');
  }
}

async function loadLogoFromUrl(
  url: string,
  displayName: string,
  ownedBlob: boolean,
  preset: CornerPreset | null = DEFAULT_LOGO_PRESET,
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
  if (preset) {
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
  }
  stage.setLogoPlacement(logoPlacement);
  updateExportSummaryText();
  if (!silent) {
    announce(`Loaded logo ${displayName}`);
  }
}

function clearLogoOverlay(silent = false): void {
  if (logoOwnedBlobUrl) {
    URL.revokeObjectURL(logoOwnedBlobUrl);
    logoOwnedBlobUrl = null;
  }
  logoClip = null;
  logoMode = 'none';
  nameLogo.textContent = 'No logo selected';
  btnClearLogo.hidden = true;
  logoControlsWrap.hidden = true;
  stageEmpty.hidden = Boolean(mainClip);
  stage.setLogoClip(null);
  updateExportSummaryText();
  if (!isRestoringOrResetting) {
    void saveSessionCustomLogo(null);
    schedulePersistSettings(true);
  }
  if (!silent) {
    announce('Removed logo overlay');
  }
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
  if (!mainClip) return;

  // Single-video mode (only Main Video uploaded): detect beep on Main and trim start pre-beep
  if (!overlayClip) {
    if (!mainClip.pcmMono) {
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
        'Main video does not have an audio track — starting at 0.00s. You can still set custom trim timestamps.',
      );
      return;
    }

    syncResult = detectSingleVideoBeep(mainClip.pcmMono, mainClip.sampleRate);
    applyUpdatedSync(true);
    return;
  }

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

function syncToolbarControlsState(): void {
  const hasMain = Boolean(mainClip);
  const hasBoth = Boolean(mainClip && overlayClip);
  btnPlay.disabled = !hasMain;
  btnSwapClips.disabled = !hasBoth;
  btnExport.disabled = !hasMain;
  btnExport.textContent =
    hasMain && !overlayClip ? 'Export Video MP4' : 'Export Combined MP4';
  btnJumpBeep.disabled = !hasMain;
  btnVerifyBeep.disabled = !hasBoth;
  btnPickMainBeep.disabled = !hasMain;
  btnPickOverlayBeep.disabled = !hasBoth;
  btnResync.disabled = !hasMain;
  inputTrimStart.disabled = !hasMain;
  inputTrimEnd.disabled = !hasMain;
  for (const b of nudgeButtons) b.disabled = !hasBoth;

  const overlayAnchorOption = selectLogoAnchor.querySelector<HTMLOptionElement>(
    'option[value="overlay"]',
  );
  if (overlayAnchorOption) {
    overlayAnchorOption.disabled = !overlayClip;
  }
  if (!overlayClip && logoPlacement.anchor === 'overlay') {
    logoPlacement = { ...logoPlacement, anchor: 'main', widthRatio: 0.4 };
    selectLogoAnchor.value = 'main';
    sliderLogoSize.value = '40';
    valLogoSize.textContent = '40%';
    syncRangeInputCssVars(sliderLogoSize);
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
    }
    stage.setLogoPlacement(logoPlacement);
  }

  updateExportSummaryText();
  updateStartOverButtonState();
}

function onClipsUpdated(autoSnapCorner: boolean): void {
  stageEmpty.hidden = Boolean(mainClip);
  stage.setClips(mainClip, overlayClip);

  if (mainClip && overlayClip && autoSnapCorner) {
    const targetPreset = activeOverlayPreset ?? DEFAULT_OVERLAY_PRESET;
    activeOverlayPreset = targetPreset;
    placement = applyCornerPreset(
      targetPreset,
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

  syncToolbarControlsState();

  if (mainClip) {
    runAutoBeepSync();
  }
}

function applyUpdatedSync(seekToBeepPreview: boolean): void {
  if (!syncResult || !mainClip) return;

  stage.setSyncOffset(overlayClip ? syncResult.syncOffset : 0);

  if (trimSettings.mode !== 'custom') {
    trimSettings = computeTrimRangeForMode(trimSettings.mode, getTimelineBounds(), trimSettings);
  } else {
    trimSettings = computeTrimRangeForMode('custom', getTimelineBounds(), trimSettings);
  }

  if (overlayClip) {
    const sign = syncResult.syncOffset >= 0 ? '+' : '-';
    const absOff = Math.abs(syncResult.syncOffset).toFixed(3);
    const confPct = Math.round(syncResult.confidence * 100);

    syncBadge.classList.add('synced');
    syncBadge.textContent =
      syncResult.method === 'auto' ? `Synced (${confPct}% match)` : 'Manual Sync';
    syncDetail.textContent = `Main beep @ ${syncResult.beepTimeMain.toFixed(3)}s · Overlay beep @ ${syncResult.beepTimeOverlay.toFixed(3)}s · Offset Δt = ${sign}${absOff}s (${syncResult.frequencyHz} Hz)`;
  } else if (syncResult.confidence > 0 || syncResult.method === 'manual') {
    syncBadge.classList.add('synced');
    syncBadge.textContent = syncResult.method === 'auto' ? 'Beep Detected' : 'Manual Beep';
    syncDetail.textContent = `Main beep @ ${syncResult.beepTimeMain.toFixed(3)}s (${syncResult.frequencyHz} Hz) · Start trimmed to ${formatTimestamp(trimSettings.start, false)} (add Overlay PiP anytime)`;
  } else {
    syncBadge.classList.remove('synced');
    syncBadge.textContent = 'No Beep Found';
    syncDetail.textContent =
      'No electronic beep detected — starting at 00:00 (or pick beep manually in Advanced Settings).';
  }

  refreshTrimUI();
  timeline.setState({
    mainClip,
    overlayClip,
    sync: syncResult,
    trim: trimSettings,
  });

  if (seekToBeepPreview) {
    stage.seek(syncResult.beepTimeMain > 0 ? syncResult.beepTimeMain : trimSettings.start);
  }
}

function refreshTrimUI(): void {
  for (const btn of trimModeButtons) {
    btn.classList.toggle('active', btn.dataset.trimMode === trimSettings.mode);
  }
  inputTrimStart.value = formatTimestamp(trimSettings.start);
  inputTrimEnd.value = formatTimestamp(trimSettings.end);
  const outDur = Math.max(0, trimSettings.end - trimSettings.start);
  trimSummary.textContent =
    mainClip
      ? `Output duration: ${outDur.toFixed(2)}s (${formatTimestamp(trimSettings.start, false)} → ${formatTimestamp(trimSettings.end, false)})`
      : 'Output duration: —';

  stage.setTrim(trimSettings);
  timeline.setState({ trim: trimSettings });
}

function applyInspectorDomFromState(): void {
  const sizePct = Math.round(placement.widthRatio * 100);
  sliderSize.value = String(sizePct);
  valSize.textContent = `${sizePct}%`;
  sliderSize.setAttribute('aria-valuetext', `${sizePct} percent of main width`);

  sliderRadius.value = String(placement.borderRadius);
  valRadius.textContent = `${placement.borderRadius} px`;
  sliderRadius.setAttribute('aria-valuetext', `${placement.borderRadius} pixels`);

  sliderBorder.value = String(placement.borderWidth);
  valBorder.textContent = `${placement.borderWidth} px`;
  sliderBorder.setAttribute('aria-valuetext', `${placement.borderWidth} pixels`);

  const opPct = Math.round(placement.opacity * 100);
  sliderOpacity.value = String(opPct);
  valOpacity.textContent = `${opPct}%`;
  sliderOpacity.setAttribute('aria-valuetext', `${opPct} percent`);

  const brPct = Math.round((placement.brightness ?? 1) * 100);
  sliderBrightness.value = String(brPct);
  valBrightness.textContent = `${brPct}%`;
  sliderBrightness.setAttribute('aria-valuetext', `${brPct} percent`);

  chkShadow.checked = placement.shadow;
  inputBorderColor.value = placement.borderColor || '#ffffff';

  selectLogoAnchor.value = logoPlacement.anchor;
  const logoSizePct = Math.round(logoPlacement.widthRatio * 100);
  sliderLogoSize.value = String(logoSizePct);
  valLogoSize.textContent = `${logoSizePct}%`;
  sliderLogoSize.setAttribute('aria-valuetext', `${logoSizePct} percent`);

  const logoOpPct = Math.round(logoPlacement.opacity * 100);
  sliderLogoOpacity.value = String(logoOpPct);
  valLogoOpacity.textContent = `${logoOpPct}%`;
  sliderLogoOpacity.setAttribute('aria-valuetext', `${logoOpPct} percent`);

  const mainVolPct = Math.round(audioMix.mainVolume * 100);
  chkAudioMain.checked = audioMix.mainEnabled;
  sliderVolMain.value = String(mainVolPct);
  valVolMain.textContent = audioMix.mainEnabled ? `${mainVolPct}%` : 'Muted';
  sliderVolMain.setAttribute(
    'aria-valuetext',
    audioMix.mainEnabled ? `${mainVolPct} percent` : 'Muted',
  );

  const ovVolPct = Math.round(audioMix.overlayVolume * 100);
  chkAudioOverlay.checked = audioMix.overlayEnabled;
  sliderVolOverlay.value = String(ovVolPct);
  valVolOverlay.textContent = audioMix.overlayEnabled ? `${ovVolPct}%` : 'Muted';
  sliderVolOverlay.setAttribute(
    'aria-valuetext',
    audioMix.overlayEnabled ? `${ovVolPct} percent` : 'Muted',
  );

  stage.setAudioMix(audioMix);
  refreshAllSliderCssVars();
  updateExportSummaryText();
}

function setPickMode(next: PickBeepTarget): void {
  pickTarget = pickTarget === next ? 'none' : next;
  btnPickMainBeep.classList.toggle('active-pick', pickTarget === 'main');
  btnPickOverlayBeep.classList.toggle('active-pick', pickTarget === 'overlay');
  timeline.setState({ pickTarget });
}

/**
 * Resets the entire studio back to fresh initial defaults and clears persisted IndexedDB state.
 */
async function resetWorkspaceToDefaults(announceReset = true): Promise<void> {
  isRestoringOrResetting = true;
  window.clearTimeout(persistTimer);

  try {
    exportAbortController?.abort();
    stage.pause();
    activeBeepCheckStop?.();
    activeBeepCheckStop = null;
    btnVerifyBeep.textContent = '🔊 Play 3s Sync Check';
    setPickMode('none');
    showError(null);
    exportFloatingBanner.hidden = true;
    exportFloatingPct.textContent = '';
    exportProgressBox.hidden = true;
    clearExportResultUI(false);

    if (mainClip) {
      URL.revokeObjectURL(mainClip.url);
      mainClip = null;
    }
    if (overlayClip) {
      URL.revokeObjectURL(overlayClip.url);
      overlayClip = null;
    }
    syncResult = null;

    dropMain.classList.remove('loaded');
    dropOverlay.classList.remove('loaded');
    nameMain.textContent = 'Drop video file or browse…';
    metaMain.textContent = 'Background canvas & timeline';
    nameOverlay.textContent = 'Drop video file or browse…';
    metaOverlay.textContent = 'Optional second angle · synced by beep';

    syncBadge.classList.remove('synced');
    syncBadge.textContent = 'Waiting for clips';
    syncDetail.textContent =
      'Upload a Main video (plus an optional Overlay PiP video) to detect the start beep automatically.';
    timeReadout.textContent = '00:00.000 / 00:00.000';

    activeOverlayPreset = DEFAULT_OVERLAY_PRESET;
    placement = createDefaultPlacement();
    activeLogoPreset = DEFAULT_LOGO_PRESET;
    logoPlacement = createDefaultLogoPlacement();
    logoMode = 'brand';
    trimSettings = createDefaultTrimSettings();
    audioMix = createDefaultAudioMix();

    selectResolution.value = '1080p';
    chkHdrTonemap.checked = true;
    chkShotTimer.checked = DEFAULT_SHOT_TIMER_ENABLED;
    chkShotTimer.setAttribute('aria-expanded', String(DEFAULT_SHOT_TIMER_ENABLED));
    shotTimerOptionsRow.hidden = !DEFAULT_SHOT_TIMER_ENABLED;
    selectShotTimerPos.value = DEFAULT_SHOT_TIMER_POS;
    selectShotTimerSensitivity.value = DEFAULT_SHOT_TIMER_SENSITIVITY;
    chkSplitsTable.checked = DEFAULT_SHOW_SPLITS;
    chkSplitsTable.setAttribute('aria-expanded', String(DEFAULT_SHOW_SPLITS));
    splitsPosRow.hidden = !DEFAULT_SHOW_SPLITS;
    selectSplitsPos.value = DEFAULT_SPLITS_POS;
    setAdvancedMode(false, false);

    applyInspectorDomFromState();

    stageEmpty.hidden = false;
    stage.setClips(null, null);
    placement = applyCornerPreset(
      DEFAULT_OVERLAY_PRESET,
      stageCanvas.width,
      stageCanvas.height,
      stage.getOverlayAspect(),
      placement,
    );
    stage.setPlacement(placement);

    await loadLogoFromUrl(
      './beepsync-logo.png',
      'beepsync-logo.png',
      false,
      DEFAULT_LOGO_PRESET,
      true,
    ).catch(() => {});

    refreshTrimUI();
    timeline.setState({
      mainClip: null,
      overlayClip: null,
      sync: null,
      trim: trimSettings,
      currentTime: 0,
    });
    timeline.draw();
    stage.renderCurrentFrame();
    syncToolbarControlsState();

    await clearSavedWorkspaceSession();
  } finally {
    isRestoringOrResetting = false;
    updateStartOverButtonState();
  }

  if (announceReset) {
    announce('Workspace reset to defaults');
  }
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
function handleCustomLogoUpload(file: File): void {
  const blobUrl = URL.createObjectURL(file);
  logoMode = 'custom';
  void loadLogoFromUrl(blobUrl, file.name, true, activeLogoPreset ?? DEFAULT_LOGO_PRESET)
    .then(() => {
      void saveSessionCustomLogo({ blob: file, name: file.name });
      schedulePersistSettings(true);
    })
    .catch((err) => {
      URL.revokeObjectURL(blobUrl);
      showError(err instanceof Error ? err.message : 'Failed to load logo image.');
    });
}

inputLogo.addEventListener('change', () => {
  const f = inputLogo.files?.[0];
  if (f) handleCustomLogoUpload(f);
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
  if (f) handleCustomLogoUpload(f);
});

btnUseBrandLogo.addEventListener('click', () => {
  logoMode = 'brand';
  logoPlacement = { ...logoPlacement, widthRatio: 0.4 };
  sliderLogoSize.value = '40';
  valLogoSize.textContent = '40%';
  sliderLogoSize.setAttribute('aria-valuetext', '40 percent');
  syncRangeInputCssVars(sliderLogoSize);

  void loadLogoFromUrl('./beepsync-logo.png', 'beepsync-logo.png', false, DEFAULT_LOGO_PRESET)
    .then(() => {
      void saveSessionCustomLogo(null);
      schedulePersistSettings(true);
    })
    .catch((err) => {
      showError(err instanceof Error ? err.message : 'Failed to load beepsync.org logo.');
    });
});

btnClearLogo.addEventListener('click', () => clearLogoOverlay(false));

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

  activeLogoPreset = DEFAULT_LOGO_PRESET;
  logoPlacement = applyLogoPreset(
    DEFAULT_LOGO_PRESET,
    stageCanvas.width,
    stageCanvas.height,
    stage.getOverlayAspect(),
    placement,
    stage.getLogoAspect(),
    logoPlacement,
  );
  stage.setLogoPlacement(logoPlacement);
  announce(`Logo anchored on top of ${anchor === 'overlay' ? 'overlay video' : 'main video'}`);
  schedulePersistSettings();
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
    schedulePersistSettings();
  });
}

sliderLogoSize.addEventListener('input', () => {
  const pct = Number(sliderLogoSize.value);
  valLogoSize.textContent = `${pct}%`;
  sliderLogoSize.setAttribute('aria-valuetext', `${pct} percent`);
  logoPlacement = { ...logoPlacement, widthRatio: pct / 100 };
  if (activeLogoPreset) {
    logoPlacement = applyLogoPreset(
      activeLogoPreset,
      stageCanvas.width,
      stageCanvas.height,
      stage.getOverlayAspect(),
      placement,
      stage.getLogoAspect(),
      logoPlacement,
    );
  }
  stage.setLogoPlacement(logoPlacement);
  schedulePersistSettings();
});

sliderLogoOpacity.addEventListener('input', () => {
  const pct = Number(sliderLogoOpacity.value);
  valLogoOpacity.textContent = `${pct}%`;
  sliderLogoOpacity.setAttribute('aria-valuetext', `${pct} percent`);
  logoPlacement = { ...logoPlacement, opacity: pct / 100 };
  stage.setLogoPlacement(logoPlacement);
  schedulePersistSettings();
});

// Swap Main <-> Overlay & Start Over
btnSwapClips.addEventListener('click', () => {
  if (!mainClip || !overlayClip) return;
  const tmp = mainClip;
  mainClip = overlayClip;
  overlayClip = tmp;

  nameMain.textContent = mainClip.name;
  metaMain.textContent = formatClipMeta(mainClip);
  nameOverlay.textContent = overlayClip.name;
  metaOverlay.textContent = formatClipMeta(overlayClip);

  clearExportResultUI(true);
  onClipsUpdated(true);
  void saveSessionClipFile('main', mainClip.file);
  void saveSessionClipFile('overlay', overlayClip.file);
  schedulePersistSettings(true);
  announce('Swapped main and overlay videos');
});

btnStartOver.addEventListener('click', () => {
  void resetWorkspaceToDefaults(true);
});

btnToggleAdvanced.addEventListener('click', () => {
  setAdvancedMode(!advancedMode, true);
  schedulePersistSettings();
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
  schedulePersistSettings();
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
    schedulePersistSettings();
  });
}

btnPickMainBeep.addEventListener('click', () => setPickMode('main'));
btnPickOverlayBeep.addEventListener('click', () => setPickMode('overlay'));
btnResync.addEventListener('click', () => {
  setPickMode('none');
  runAutoBeepSync();
  schedulePersistSettings(true);
  announce('Re-ran automatic beep synchronization');
});

// Overlay Placement Inspector Controls
for (const btn of cornerButtons) {
  btn.addEventListener('click', () => {
    const preset = btn.dataset.corner as CornerPreset;
    activeOverlayPreset = preset;
    placement = applyCornerPreset(
      preset,
      stageCanvas.width,
      stageCanvas.height,
      stage.getOverlayAspect(),
      placement,
    );
    stage.setPlacement(placement);
    announce(`Overlay docked ${preset.replace('-', ' ')}`);
    schedulePersistSettings();
  });
}

sliderSize.addEventListener('input', () => {
  const pct = Number(sliderSize.value);
  valSize.textContent = `${pct}%`;
  sliderSize.setAttribute('aria-valuetext', `${pct} percent of main width`);
  placement = { ...placement, widthRatio: pct / 100 };
  if (activeOverlayPreset) {
    placement = applyCornerPreset(
      activeOverlayPreset,
      stageCanvas.width,
      stageCanvas.height,
      stage.getOverlayAspect(),
      placement,
    );
  }
  stage.setPlacement(placement);
  schedulePersistSettings();
});

sliderRadius.addEventListener('input', () => {
  const px = Number(sliderRadius.value);
  valRadius.textContent = `${px} px`;
  sliderRadius.setAttribute('aria-valuetext', `${px} pixels`);
  placement = { ...placement, borderRadius: px };
  stage.setPlacement(placement);
  schedulePersistSettings();
});

sliderBorder.addEventListener('input', () => {
  const px = Number(sliderBorder.value);
  valBorder.textContent = `${px} px`;
  sliderBorder.setAttribute('aria-valuetext', `${px} pixels`);
  placement = { ...placement, borderWidth: px };
  stage.setPlacement(placement);
  schedulePersistSettings();
});

sliderOpacity.addEventListener('input', () => {
  const pct = Number(sliderOpacity.value);
  valOpacity.textContent = `${pct}%`;
  sliderOpacity.setAttribute('aria-valuetext', `${pct} percent`);
  placement = { ...placement, opacity: pct / 100 };
  stage.setPlacement(placement);
  schedulePersistSettings();
});

sliderBrightness.addEventListener('input', () => {
  const pct = Number(sliderBrightness.value);
  valBrightness.textContent = `${pct}%`;
  sliderBrightness.setAttribute('aria-valuetext', `${pct} percent`);
  placement = { ...placement, brightness: pct / 100 };
  stage.setPlacement(placement);
  schedulePersistSettings();
});

chkShadow.addEventListener('change', () => {
  placement = { ...placement, shadow: chkShadow.checked };
  stage.setPlacement(placement);
  schedulePersistSettings();
});

inputBorderColor.addEventListener('input', () => {
  placement = { ...placement, borderColor: inputBorderColor.value };
  stage.setPlacement(placement);
  schedulePersistSettings();
});

// Trim Controls
for (const btn of trimModeButtons) {
  btn.addEventListener('click', () => {
    const mode = btn.dataset.trimMode as TrimMode;
    trimSettings = computeTrimRangeForMode(mode, getTimelineBounds(), trimSettings);
    refreshTrimUI();
    schedulePersistSettings();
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
  schedulePersistSettings();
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
  schedulePersistSettings();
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

selectResolution.addEventListener('change', () => schedulePersistSettings());
chkHdrTonemap.addEventListener('change', () => schedulePersistSettings());
selectShotTimerPos.addEventListener('change', () => schedulePersistSettings());
selectShotTimerSensitivity.addEventListener('change', () => schedulePersistSettings());
selectSplitsPos.addEventListener('change', () => schedulePersistSettings());

chkSplitsTable.addEventListener('change', () => {
  const show = chkSplitsTable.checked;
  splitsPosRow.hidden = !show;
  chkSplitsTable.setAttribute('aria-expanded', String(show));
  schedulePersistSettings();
});

chkShotTimer.addEventListener('change', () => {
  const expanded = chkShotTimer.checked;
  shotTimerOptionsRow.hidden = !expanded;
  chkShotTimer.setAttribute('aria-expanded', String(expanded));
  schedulePersistSettings();
});

// Export Combined / Single-Video MP4
btnExport.addEventListener('click', async () => {
  if (!mainClip) return;

  activeBeepCheckStop?.();
  activeBeepCheckStop = null;
  btnVerifyBeep.textContent = '🔊 Play 3s Sync Check';
  showError(null);

  // Release any previous exported preview <video> + stage preview <video> hardware decoders
  // so mobile/desktop hardware VideoDecoder pools have maximum headroom for WebCodecs export.
  clearExportResultUI(true);
  stage.suspendForExport();

  exportFloatingPct.textContent = '';
  exportFloatingBanner.hidden = false;
  exportProgressBox.hidden = false;
  exportProgress.removeAttribute('value');
  exportProgressLabel.textContent = 'Preparing encoders…';
  exportProgressPct.textContent = '';
  btnExport.disabled = true;

  exportAbortController = new AbortController();
  setExportInProgressMarker(true);
  void requestExportWakeLock();
  announce('Exporting MP4. Keep this browser in front and do not switch apps until export finishes.');

  try {
    const { blob, gunshotAnalysis } = await exportCombinedMp4({
      mainClip,
      overlayClip,
      syncOffset: syncResult?.syncOffset ?? 0,
      beepTimeMain: syncResult?.beepTimeMain ?? 0,
      placement,
      logoClip,
      logoPlacement,
      shotTimer: {
        enabled: chkShotTimer.checked,
        position: selectShotTimerPos.value as ShotTimerPosition,
        sensitivity: selectShotTimerSensitivity.value as GunshotSensitivity,
        showSplits: chkSplitsTable.checked,
        splitsPosition: selectSplitsPos.value as SplitsTablePosition,
      },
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
        exportFloatingPct.textContent = `(${pct}%)`;
      },
    });

    const baseMain = mainClip.name.replace(/\.[^.]+$/, '');
    const outFileName = overlayClip ? `${baseMain}-synced.mp4` : `${baseMain}-beepsync.mp4`;
    const sizeMb = (blob.size / (1024 * 1024)).toFixed(2);

    let shotSummary = '';
    if (gunshotAnalysis) {
      const count = gunshotAnalysis.shots.length;
      shotSummary =
        count > 0 && gunshotAnalysis.finalElapsedSec !== null
          ? ` · ${count} ${count === 1 ? 'shot' : 'shots'} (final ${gunshotAnalysis.finalElapsedSec.toFixed(2)}s)`
          : ' · 0 shots detected';
    }

    const readyMessage = `${overlayClip ? 'Combined' : 'Exported'} MP4 ready (${sizeMb} MB)${shotSummary}`;
    presentExportedMp4Blob(blob, outFileName, readyMessage);

    // Persist generated MP4 in IndexedDB so switching apps on mobile never loses the finished video
    void saveSessionExportedMp4({
      blob,
      fileName: outFileName,
      readyMessage,
    });
    schedulePersistSettings(true);

    announce(`Combined MP4 export complete, ${sizeMb} megabytes ready to download.`);
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      announce('Export canceled.');
    } else {
      showError(err instanceof Error ? err.message : 'MP4 export failed.');
    }
  } finally {
    setExportInProgressMarker(false);
    void releaseExportWakeLock();
    exportFloatingBanner.hidden = true;
    exportFloatingPct.textContent = '';
    stage.resumeAfterExport();
    exportProgressBox.hidden = true;
    btnExport.disabled = !mainClip;
    exportAbortController = null;
    updateStartOverButtonState();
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

/**
 * Restores a previously active workspace after mobile app-switch tab eviction, or boots clean
 * on initial visit / explicit user browser refresh.
 */
async function bootStudioSession(): Promise<void> {
  const { action: startupAction, wasInterruptedMidExport } = initPageLifecycleSessionPolicy(() => {
    // Pause live preview playback when leaving the browser for another app to lower RAM/GPU pressure
    if (!exportAbortController && stage.isPlaying()) {
      stage.pause();
    }
    activeBeepCheckStop?.();
    activeBeepCheckStop = null;
    btnVerifyBeep.textContent = '🔊 Play 3s Sync Check';
    schedulePersistSettings(true);
  });

  timeline.draw();
  stage.renderCurrentFrame();

  if (startupAction === 'reset') {
    await clearSavedWorkspaceSession();
    setAdvancedMode(false, false);
    placement = applyCornerPreset(
      DEFAULT_OVERLAY_PRESET,
      stageCanvas.width,
      stageCanvas.height,
      stage.getOverlayAspect(),
      placement,
    );
    stage.setPlacement(placement);
    await loadLogoFromUrl(
      './beepsync-logo.png',
      'beepsync-logo.png',
      false,
      DEFAULT_LOGO_PRESET,
      true,
    ).catch(() => {});
    updateExportSummaryText();
    updateStartOverButtonState();
    return;
  }

  const saved = await loadFullWorkspaceSession();
  const hasSavedContent = Boolean(
    saved.mainFile || saved.overlayFile || saved.exportedMp4 || saved.settings,
  );

  if (!hasSavedContent) {
    setAdvancedMode(false, false);
    placement = applyCornerPreset(
      DEFAULT_OVERLAY_PRESET,
      stageCanvas.width,
      stageCanvas.height,
      stage.getOverlayAspect(),
      placement,
    );
    stage.setPlacement(placement);
    await loadLogoFromUrl(
      './beepsync-logo.png',
      'beepsync-logo.png',
      false,
      DEFAULT_LOGO_PRESET,
      true,
    ).catch(() => {});
    updateExportSummaryText();
    updateStartOverButtonState();
    return;
  }

  isRestoringOrResetting = true;
  try {
    if (saved.settings) {
      setAdvancedMode(Boolean(saved.settings.advancedMode), false);
      placement = saved.settings.placement ?? createDefaultPlacement();
      activeOverlayPreset =
        saved.settings.activeOverlayPreset !== undefined
          ? saved.settings.activeOverlayPreset
          : DEFAULT_OVERLAY_PRESET;
      logoPlacement = saved.settings.logoPlacement ?? createDefaultLogoPlacement();
      activeLogoPreset =
        saved.settings.activeLogoPreset !== undefined
          ? saved.settings.activeLogoPreset
          : DEFAULT_LOGO_PRESET;
      logoMode = saved.settings.logoMode ?? 'brand';
      trimSettings = saved.settings.trimSettings ?? createDefaultTrimSettings();
      audioMix = saved.settings.audioMix ?? createDefaultAudioMix();

      selectResolution.value = saved.settings.resolution ?? '1080p';
      chkHdrTonemap.checked = saved.settings.toneMapHdr ?? true;
      const st = saved.settings.shotTimer;
      const stEnabled = st?.enabled ?? DEFAULT_SHOT_TIMER_ENABLED;
      chkShotTimer.checked = stEnabled;
      chkShotTimer.setAttribute('aria-expanded', String(stEnabled));
      shotTimerOptionsRow.hidden = !stEnabled;
      selectShotTimerPos.value = st?.position ?? DEFAULT_SHOT_TIMER_POS;
      selectShotTimerSensitivity.value = st?.sensitivity ?? DEFAULT_SHOT_TIMER_SENSITIVITY;
      const showSplits = st?.showSplits ?? DEFAULT_SHOW_SPLITS;
      chkSplitsTable.checked = showSplits;
      chkSplitsTable.setAttribute('aria-expanded', String(showSplits));
      splitsPosRow.hidden = !showSplits;
      selectSplitsPos.value = st?.splitsPosition ?? DEFAULT_SPLITS_POS;
    } else {
      setAdvancedMode(false, false);
    }

    applyInspectorDomFromState();

    // Restore uploaded video clips concurrently
    const [restoredMain, restoredOverlay] = await Promise.all([
      saved.mainFile ? loadVideoClipInfo(saved.mainFile).catch(() => null) : Promise.resolve(null),
      saved.overlayFile
        ? loadVideoClipInfo(saved.overlayFile).catch(() => null)
        : Promise.resolve(null),
    ]);

    if (restoredMain) {
      mainClip = restoredMain;
      nameMain.textContent = restoredMain.name;
      metaMain.textContent = formatClipMeta(restoredMain);
      dropMain.classList.add('loaded');
    }
    if (restoredOverlay) {
      overlayClip = restoredOverlay;
      nameOverlay.textContent = restoredOverlay.name;
      metaOverlay.textContent = formatClipMeta(restoredOverlay);
      dropOverlay.classList.add('loaded');
    }

    stageEmpty.hidden = Boolean(mainClip);
    stage.setClips(mainClip, overlayClip);
    stage.setPlacement(placement);

    // Restore logo (custom uploaded logo, brand logo, or removed state)
    if (logoMode === 'none') {
      clearLogoOverlay(true);
    } else if (logoMode === 'custom' && saved.customLogo) {
      const customUrl = URL.createObjectURL(saved.customLogo.blob);
      await loadLogoFromUrl(customUrl, saved.customLogo.name, true, null, true).catch(() => {
        URL.revokeObjectURL(customUrl);
      });
    } else {
      logoMode = 'brand';
      await loadLogoFromUrl(
        './beepsync-logo.png',
        'beepsync-logo.png',
        false,
        saved.settings ? null : DEFAULT_LOGO_PRESET,
        true,
      ).catch(() => {});
    }

    syncToolbarControlsState();

    if (mainClip) {
      if (saved.settings?.syncResult) {
        syncResult = saved.settings.syncResult;
        applyUpdatedSync(false);
      } else {
        runAutoBeepSync();
      }
      const targetTime = saved.settings?.playheadTime ?? syncResult?.beepTimeMain ?? 0;
      stage.seek(targetTime);
    }

    if (saved.exportedMp4) {
      presentExportedMp4Blob(
        saved.exportedMp4.blob,
        saved.exportedMp4.fileName,
        saved.exportedMp4.readyMessage,
      );
    }

    if (wasInterruptedMidExport) {
      const exportBtnName = overlayClip ? 'Export Combined MP4' : 'Export Video MP4';
      showError(
        `The page reloaded before the previous export finished. Your videos and settings were restored — tap ${exportBtnName} to run again (or try 720p Fast Share for large 4K clips on mobile).`,
      );
    }

    announce('Restored your active editing session');
  } finally {
    isRestoringOrResetting = false;
    updateStartOverButtonState();
  }
}

void bootStudioSession();

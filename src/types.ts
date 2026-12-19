export interface VideoClipInfo {
  file: File;
  url: string;
  name: string;
  duration: number;
  width: number;
  height: number;
  fps: number;
  isHdr: boolean;
  isDolbyVision: boolean;
  hasAudio: boolean;
  pcmMono: Float32Array | null;
  sampleRate: number;
  waveformPeaks: Float32Array | null;
}

export interface LogoOverlayInfo {
  name: string;
  url: string;
  image: HTMLImageElement;
  width: number;
  height: number;
}

export type LogoAnchorTarget = 'main' | 'overlay';

export interface LogoPlacement {
  /** Whether the logo is positioned relative to the Main Video frame or on top of the Overlay PiP box */
  anchor: LogoAnchorTarget;
  /** Normalized 0..1 relative to the anchor box width */
  x: number;
  /** Normalized 0..1 relative to the anchor box height */
  y: number;
  /** Normalized 0.04..0.65 relative to the anchor box width */
  widthRatio: number;
  /** 0.1..1.0 */
  opacity: number;
}

export interface BeepCandidate {
  time: number;
  peakTime: number;
  frequencyHz: number;
  score: number;
  tonalRatio: number;
}

export interface SyncResult {
  beepTimeMain: number;
  beepTimeOverlay: number;
  /**
   * Offset in seconds: t_overlay = t_main - syncOffset.
   * Equivalently, syncOffset = beepTimeMain - beepTimeOverlay.
   */
  syncOffset: number;
  frequencyHz: number;
  confidence: number; // 0..1
  method: 'auto' | 'manual';
  mainCandidates: BeepCandidate[];
  overlayCandidates: BeepCandidate[];
}

export interface OverlayPlacement {
  /** Normalized 0..1 relative to main video width */
  x: number;
  /** Normalized 0..1 relative to main video height */
  y: number;
  /** Normalized 0.08..0.9 relative to main video width (height follows overlay aspect ratio) */
  widthRatio: number;
  /** Border radius in pixels at 1080p reference scale */
  borderRadius: number;
  /** Border width in pixels at 1080p reference scale (0 = none) */
  borderWidth: number;
  borderColor: string;
  opacity: number;
  /** Brightness multiplier for PiP video (0.5..1.3, default 1.0) — handy for taming bright HDR clips */
  brightness: number;
  shadow: boolean;
}

export type CornerPreset =
  | 'top-left'
  | 'top-center'
  | 'top-right'
  | 'center'
  | 'bottom-left'
  | 'bottom-center'
  | 'bottom-right';

export type TrimMode = 'full-main' | 'overlap-only' | 'from-beep' | 'custom';

export interface TrimSettings {
  mode: TrimMode;
  start: number;
  end: number;
  beepPreRoll: number;
}

export interface AudioMixSettings {
  mainEnabled: boolean;
  mainVolume: number; // 0..1.5
  overlayEnabled: boolean;
  overlayVolume: number; // 0..1.5
}

export type ExportResolution = 'original' | '1080p' | '720p';

export type ShotTimerPosition =
  | 'top-left'
  | 'top-center'
  | 'top-right'
  | 'bottom-left'
  | 'bottom-center'
  | 'bottom-right';

export type GunshotSensitivity = 'normal' | 'strict' | 'high';

export type SplitsTablePosition = 'with-timer' | ShotTimerPosition;

export interface ShotTimerSettings {
  /** When enabled, detects gunshots and renders running timer + shot count during MP4 export only */
  enabled: boolean;
  position: ShotTimerPosition;
  sensitivity?: GunshotSensitivity;
  /** When true (default), renders rolling last-4 Shot Splits table (# | SPLIT | TOTAL) */
  showSplits?: boolean;
  /** Position of the 4-row Splits table (defaults to 'with-timer', stacked with the timer card) */
  splitsPosition?: SplitsTablePosition;
}

export interface DetectedShot {
  /** Timestamp in seconds on the Main Video timeline */
  time: number;
  /** Elapsed time since beepTimeMain (time - beepTimeMain) */
  elapsedFromBeep: number;
  /** Time since previous shot (or time from beep for Shot #1) */
  split: number;
  strength: number;
}

export interface GunshotAnalysisResult {
  beepTimeMain: number;
  shots: DetectedShot[];
  /** Timestamp (on Main timeline) of the last recognized shot, or null if 0 shots */
  lastShotTime: number | null;
  /** Final stopped clock duration in seconds (lastShotTime - beepTimeMain), or null if 0 shots */
  finalElapsedSec: number | null;
}

export interface ExportProgress {
  phase: 'preparing' | 'audio' | 'video' | 'finalizing' | 'done';
  fraction: number; // 0..1
  renderedFrames: number;
  totalFrames: number;
  fps: number;
  message: string;
}

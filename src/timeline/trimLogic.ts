import type { TrimMode, TrimSettings } from '../types';

export const MIN_TRIM_DURATION = 0.2;
export const DEFAULT_BEEP_PRE_ROLL_SEC = 2.0;

export interface TimelineBounds {
  mainDuration: number;
  overlayDuration: number;
  /** syncOffset = beepTimeMain - beepTimeOverlay */
  syncOffset: number;
  beepTimeMain: number;
  /** Whether a second Overlay PiP video is loaded (defaults to true) */
  hasOverlay?: boolean;
}

/**
 * Returns the interval [overlayStartOnMain, overlayEndOnMain] in Main Video timeline coordinates.
 */
export function getOverlayWindowOnMain(bounds: TimelineBounds): {
  start: number;
  end: number;
  overlapStart: number;
  overlapEnd: number;
  hasOverlap: boolean;
} {
  const start = bounds.syncOffset;
  const end = bounds.syncOffset + bounds.overlayDuration;
  const overlapStart = Math.max(0, start);
  const overlapEnd = Math.min(bounds.mainDuration, end);
  return {
    start,
    end,
    overlapStart,
    overlapEnd,
    hasOverlap: overlapEnd - overlapStart >= MIN_TRIM_DURATION,
  };
}

/**
 * Computes the export [start, end] range in Main Video timeline coordinates for a given TrimMode.
 */
export function computeTrimRangeForMode(
  mode: TrimMode,
  bounds: TimelineBounds,
  current?: Partial<TrimSettings>,
): TrimSettings {
  const mainDur = Math.max(MIN_TRIM_DURATION, bounds.mainDuration);
  const beepPreRoll = current?.beepPreRoll ?? DEFAULT_BEEP_PRE_ROLL_SEC;
  const win = getOverlayWindowOnMain(bounds);

  let start = 0;
  let end = mainDur;

  switch (mode) {
    case 'full-main': {
      start = 0;
      end = mainDur;
      break;
    }
    case 'overlap-only': {
      if (bounds.hasOverlay === false) {
        // Single-video mode: trim start a few seconds before the detected beep
        start =
          bounds.beepTimeMain > 0
            ? Math.max(0, Math.min(mainDur - MIN_TRIM_DURATION, bounds.beepTimeMain - beepPreRoll))
            : 0;
        end = mainDur;
      } else if (win.hasOverlap) {
        start = win.overlapStart;
        end = win.overlapEnd;
      } else {
        start = 0;
        end = mainDur;
      }
      break;
    }
    case 'from-beep': {
      start = Math.max(0, Math.min(mainDur - MIN_TRIM_DURATION, bounds.beepTimeMain - beepPreRoll));
      end = mainDur;
      break;
    }
    case 'custom': {
      const rawStart = current?.start ?? 0;
      const rawEnd = current?.end ?? mainDur;
      start = Math.max(0, Math.min(mainDur - MIN_TRIM_DURATION, rawStart));
      end = Math.max(start + MIN_TRIM_DURATION, Math.min(mainDur, rawEnd));
      break;
    }
  }

  return {
    mode,
    start: Number(start.toFixed(3)),
    end: Number(end.toFixed(3)),
    beepPreRoll,
  };
}

/**
 * Maps a Main Video timeline timestamp `tMain` to the corresponding Overlay Video timestamp,
 * or returns `null` if the overlay clip is not active at `tMain`.
 */
export function getOverlayTimeAtMainTime(
  tMain: number,
  syncOffset: number,
  overlayDuration: number,
): number | null {
  const tOverlay = tMain - syncOffset;
  if (tOverlay < -0.0005 || tOverlay > overlayDuration + 0.0005) {
    return null;
  }
  return Math.max(0, Math.min(overlayDuration, tOverlay));
}

export function formatTimestamp(seconds: number, includeMillis = true): string {
  const clamped = Math.max(0, seconds);
  const mins = Math.floor(clamped / 60);
  const secs = Math.floor(clamped % 60);
  const ms = Math.round((clamped - Math.floor(clamped)) * 1000);
  if (ms === 1000) {
    return formatTimestamp(Math.floor(clamped) + 1, includeMillis);
  }
  const mm = String(mins).padStart(2, '0');
  const ss = String(secs).padStart(2, '0');
  if (!includeMillis) return `${mm}:${ss}`;
  const mmm = String(ms).padStart(3, '0');
  return `${mm}:${ss}.${mmm}`;
}

export function parseTimestampInput(text: string): number | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    return Number(trimmed);
  }
  const match = trimmed.match(/^(\d+):([0-5]?\d(?:\.\d+)?)$/);
  if (!match) return null;
  const mins = Number(match[1]);
  const secs = Number(match[2]);
  if (!Number.isFinite(mins) || !Number.isFinite(secs)) return null;
  return mins * 60 + secs;
}

import { describe, expect, it } from 'vitest';
import { computeTrimRangeForMode } from '../src/timeline/trimLogic';

describe('Timeline Trim Modes (Overlap Only Default)', () => {
  it('trims to the exact active overlay overlap window on the main timeline for overlap-only mode', () => {
    const bounds = {
      mainDuration: 25.0,
      overlayDuration: 19.5,
      // Main beep @ 2.20s, Overlay beep @ 1.00s -> syncOffset = +1.20s (overlay runs 1.20s..20.70s on main)
      syncOffset: 1.2,
      beepTimeMain: 2.2,
    };

    const trim = computeTrimRangeForMode('overlap-only', bounds);
    expect(trim.mode).toBe('overlap-only');
    expect(trim.start).toBeCloseTo(1.2, 3);
    expect(trim.end).toBeCloseTo(20.7, 3);
  });

  it('clamps overlap-only within [0, mainDuration] when overlay starts earlier and ends later than main', () => {
    const bounds = {
      mainDuration: 18.0,
      overlayDuration: 24.0,
      syncOffset: -2.5,
      beepTimeMain: 1.5,
    };

    const trim = computeTrimRangeForMode('overlap-only', bounds);
    expect(trim.start).toBe(0);
    expect(trim.end).toBe(18.0);
  });

  it('trims a single Main video (hasOverlay: false) starting 2.0s before the detected beep up to mainDuration', () => {
    const singleBounds = {
      mainDuration: 22.5,
      overlayDuration: 10.0,
      syncOffset: 0,
      beepTimeMain: 7.4,
      hasOverlay: false,
    };

    const trim = computeTrimRangeForMode('overlap-only', singleBounds);
    expect(trim.mode).toBe('overlap-only');
    expect(trim.start).toBeCloseTo(5.4, 3);
    expect(trim.end).toBeCloseTo(22.5, 3);
  });

  it('clamps single-video start trim to 0 when the beep occurs within the first 2.0s or no beep was detected', () => {
    const earlyBeepTrim = computeTrimRangeForMode('overlap-only', {
      mainDuration: 15.0,
      overlayDuration: 10.0,
      syncOffset: 0,
      beepTimeMain: 1.15,
      hasOverlay: false,
    });
    expect(earlyBeepTrim.start).toBe(0);
    expect(earlyBeepTrim.end).toBe(15.0);

    const noBeepTrim = computeTrimRangeForMode('overlap-only', {
      mainDuration: 15.0,
      overlayDuration: 10.0,
      syncOffset: 0,
      beepTimeMain: 0,
      hasOverlay: false,
    });
    expect(noBeepTrim.start).toBe(0);
    expect(noBeepTrim.end).toBe(15.0);
  });
});

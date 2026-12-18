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
});

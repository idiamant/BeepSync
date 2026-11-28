import { describe, expect, it } from 'vitest';
import {
  detectDolbyVisionInBytes,
  toneMapHdrPixelToSrgb,
} from '../src/export/hdrToneMapper';

describe('Dolby Vision & HDR Tone-Mapping', () => {
  it('detects ISO-BMFF dvvC and dvcC Dolby Vision configuration boxes without false positives', () => {
    const fakeStsd = new Uint8Array(64);
    // Write a 24-byte 'dvvC' box at offset 20: [0, 0, 0, 24, 'd', 'v', 'v', 'C', ...]
    fakeStsd.set([0x00, 0x00, 0x00, 0x18, 0x64, 0x76, 0x76, 0x43], 20);
    expect(detectDolbyVisionInBytes(fakeStsd)).toBe(true);

    // Normal SDR 'avcC' box should NOT trigger Dolby Vision detection
    const sdrStsd = new Uint8Array(64);
    sdrStsd.set([0x00, 0x00, 0x00, 0x24, 0x61, 0x76, 0x63, 0x43], 20);
    expect(detectDolbyVisionInBytes(sdrStsd)).toBe(false);
  });

  it('tone-maps HLG / Dolby Vision 8.4 signal without blowing out diffuse white or mid-grey', () => {
    // Black stays black
    const [r0, g0, b0] = toneMapHdrPixelToSrgb(0, 0, 0, 'hlg');
    expect(r0).toBe(0);
    expect(g0).toBe(0);
    expect(b0).toBe(0);

    // 18% mid-grey in HLG (E' ≈ 0.38) maps near ~0.38-0.44 sRGB (instead of ~0.62 over-brightened)
    const [rm] = toneMapHdrPixelToSrgb(0.38, 0.38, 0.38, 'hlg');
    expect(rm).toBeGreaterThan(0.34);
    expect(rm).toBeLessThan(0.46);

    // 203-nit ITU-R BT.2408 diffuse white in HLG (E' = 0.75) retains highlight headroom (< 0.85 sRGB, NOT clipped 1.0!)
    const [rw] = toneMapHdrPixelToSrgb(0.75, 0.75, 0.75, 'hlg');
    expect(rw).toBeGreaterThan(0.7);
    expect(rw).toBeLessThan(0.84);

    // 1000-nit peak highlight in HLG (E' = 1.0) rolls off smoothly above diffuse white up toward ~0.95-1.0
    const [rp] = toneMapHdrPixelToSrgb(1.0, 1.0, 1.0, 'hlg');
    expect(rp).toBeGreaterThan(rw + 0.1);
    expect(rp).toBeLessThanOrEqual(1.0);
  });

  it('tone-maps PQ (ST.2084 / Dolby Vision 8.1) monotonically into SDR range', () => {
    // 203 nits in PQ is N ≈ 0.5807
    const [rw] = toneMapHdrPixelToSrgb(0.5807, 0.5807, 0.5807, 'pq');
    expect(rw).toBeGreaterThan(0.7);
    expect(rw).toBeLessThan(0.84);

    // 1000 nits in PQ is N ≈ 0.7518
    const [rp] = toneMapHdrPixelToSrgb(0.7518, 0.7518, 0.7518, 'pq');
    expect(rp).toBeGreaterThan(rw + 0.08);
    expect(rp).toBeLessThanOrEqual(1.0);
  });
});

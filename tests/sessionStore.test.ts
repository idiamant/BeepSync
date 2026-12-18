import { describe, expect, it } from 'vitest';
import { decideStartupSessionAction } from '../src/storage/sessionStore';

describe('Workspace Session Restore vs. Explicit Refresh Policy', () => {
  const now = 1_700_000_000_000;

  it('restores workspace when returning from another app after iOS Safari evicts background tab (navigate)', () => {
    expect(
      decideStartupSessionAction({
        navType: 'navigate',
        hasTabSessionToken: true,
        wasBackgroundedFlag: true,
        wasExportInProgress: false,
        hadCleanForegroundUnload: false,
        bgHiddenTimestampMs: now - 90_000,
        nowMs: now,
      }),
    ).toBe('restore');
  });

  it('restores workspace even if sessionStorage was purged by OS memory pressure when recent background flag exists', () => {
    expect(
      decideStartupSessionAction({
        navType: 'navigate',
        hasTabSessionToken: false,
        wasBackgroundedFlag: true,
        wasExportInProgress: false,
        hadCleanForegroundUnload: false,
        bgHiddenTimestampMs: now - 5 * 60_000,
        nowMs: now,
      }),
    ).toBe('restore');
  });

  it('always restores workspace if browser reloads mid-export (mobile OOM crash or HMR reload)', () => {
    expect(
      decideStartupSessionAction({
        navType: 'reload',
        hasTabSessionToken: true,
        wasBackgroundedFlag: false,
        wasExportInProgress: true,
        hadCleanForegroundUnload: true,
        bgHiddenTimestampMs: null,
        nowMs: now,
      }),
    ).toBe('restore');
  });

  it('restores workspace if foreground tab crashed (OS SIGKILL without clean pagehide unload)', () => {
    expect(
      decideStartupSessionAction({
        navType: 'reload',
        hasTabSessionToken: true,
        wasBackgroundedFlag: false,
        wasExportInProgress: false,
        hadCleanForegroundUnload: false,
        bgHiddenTimestampMs: null,
        nowMs: now,
      }),
    ).toBe('restore');
  });

  it('resets workspace when user explicitly refreshes the foreground page (clean pagehide + reload)', () => {
    expect(
      decideStartupSessionAction({
        navType: 'reload',
        hasTabSessionToken: true,
        wasBackgroundedFlag: false,
        wasExportInProgress: false,
        hadCleanForegroundUnload: true,
        bgHiddenTimestampMs: null,
        nowMs: now,
      }),
    ).toBe('reset');
  });

  it('resets workspace on a brand-new browser tab visit with no active backgrounded session', () => {
    expect(
      decideStartupSessionAction({
        navType: 'navigate',
        hasTabSessionToken: false,
        wasBackgroundedFlag: false,
        wasExportInProgress: false,
        hadCleanForegroundUnload: false,
        bgHiddenTimestampMs: null,
        nowMs: now,
      }),
    ).toBe('reset');
  });
});

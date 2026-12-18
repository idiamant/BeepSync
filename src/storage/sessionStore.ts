import type {
  AudioMixSettings,
  CornerPreset,
  ExportResolution,
  LogoPlacement,
  OverlayPlacement,
  ShotTimerSettings,
  SyncResult,
  TrimSettings,
} from '../types';

export interface PersistedWorkspaceSettings {
  updatedAt: number;
  advancedMode?: boolean;
  syncResult: SyncResult | null;
  placement: OverlayPlacement;
  activeOverlayPreset: CornerPreset | null;
  logoPlacement: LogoPlacement;
  activeLogoPreset: CornerPreset | null;
  logoMode: 'brand' | 'custom' | 'none';
  trimSettings: TrimSettings;
  audioMix: AudioMixSettings;
  resolution: ExportResolution;
  toneMapHdr: boolean;
  shotTimer: ShotTimerSettings;
  playheadTime: number;
}

export interface PersistedCustomLogo {
  blob: Blob;
  name: string;
}

export interface PersistedExportedMp4 {
  blob: Blob;
  fileName: string;
  readyMessage: string;
}

export interface LoadedWorkspaceSession {
  settings: PersistedWorkspaceSettings | null;
  mainFile: File | null;
  overlayFile: File | null;
  customLogo: PersistedCustomLogo | null;
  exportedMp4: PersistedExportedMp4 | null;
}

const DB_NAME = 'beepsync-workspace-v1';
const STORE_NAME = 'kv';
const DB_VERSION = 1;

const TAB_ACTIVE_KEY = 'beepsync_tab_active';
const BG_FLAG_KEY = 'beepsync_bg_hidden';
const BG_TS_KEY = 'beepsync_bg_hidden_ts';
const EXPORT_ACTIVE_TS_KEY = 'beepsync_export_active_ts';
const CLEAN_UNLOAD_TS_KEY = 'beepsync_clean_fg_unload_ts';

/** Max age (12 hours) for recovering a tab killed by mobile OS memory eviction */
const MAX_BG_RECOVERY_AGE_MS = 12 * 60 * 60 * 1000;
/** Max age (30 minutes) for detecting an interrupted active export reload/crash */
const MAX_EXPORT_ACTIVE_AGE_MS = 30 * 60 * 1000;
/** Max age (15 seconds) for matching a clean foreground unload to an incoming reload */
const MAX_CLEAN_UNLOAD_AGE_MS = 15 * 1000;

export interface StartupDecisionInput {
  navType: string;
  hasTabSessionToken: boolean;
  wasBackgroundedFlag: boolean;
  wasExportInProgress: boolean;
  hadCleanForegroundUnload: boolean;
  bgHiddenTimestampMs: number | null;
  nowMs: number;
}

/**
 * Pure startup policy:
 * 1. Interrupted mid-export reload (mobile OOM tab crash or dev HMR reload while exporting) -> `'restore'`
 * 2. Explicit user browser refresh (`navType === 'reload'` after clean foreground unload while not backgrounded) -> `'reset'`
 * 3. Returning to an active/background-evicted tab -> `'restore'`
 * 4. Brand-new browser tab with no active session -> `'reset'`
 */
export function decideStartupSessionAction(input: StartupDecisionInput): 'restore' | 'reset' {
  const {
    navType,
    hasTabSessionToken,
    wasBackgroundedFlag,
    wasExportInProgress,
    hadCleanForegroundUnload,
    bgHiddenTimestampMs,
    nowMs,
  } = input;

  if (wasExportInProgress) {
    return 'restore';
  }

  const hasRecentBgTimestamp =
    bgHiddenTimestampMs !== null &&
    Number.isFinite(bgHiddenTimestampMs) &&
    nowMs - bgHiddenTimestampMs >= 0 &&
    nowMs - bgHiddenTimestampMs <= MAX_BG_RECOVERY_AGE_MS;

  // Explicit user manual refresh while viewing the foreground page
  if (navType === 'reload' && !wasBackgroundedFlag && hadCleanForegroundUnload) {
    return 'reset';
  }

  // Returning to an existing tab (including OS background tab eviction or foreground crash without clean unload)
  if (hasTabSessionToken || (wasBackgroundedFlag && hasRecentBgTimestamp)) {
    return 'restore';
  }

  return 'reset';
}

function safeStorageGet(storage: Storage | undefined, key: string): string | null {
  try {
    return storage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function safeStorageSet(storage: Storage | undefined, key: string, value: string): void {
  try {
    storage?.setItem(key, value);
  } catch {
    // Ignore storage errors in restricted contexts
  }
}

function safeStorageRemove(storage: Storage | undefined, key: string): void {
  try {
    storage?.removeItem(key);
  } catch {
    // Ignore
  }
}

function setBackgroundedMarkers(active: boolean): void {
  const ss = typeof sessionStorage !== 'undefined' ? sessionStorage : undefined;
  const ls = typeof localStorage !== 'undefined' ? localStorage : undefined;
  if (active) {
    const ts = String(Date.now());
    safeStorageSet(ss, BG_FLAG_KEY, '1');
    safeStorageSet(ls, BG_FLAG_KEY, '1');
    safeStorageSet(ls, BG_TS_KEY, ts);
  } else {
    safeStorageRemove(ss, BG_FLAG_KEY);
    safeStorageRemove(ls, BG_FLAG_KEY);
    safeStorageRemove(ls, BG_TS_KEY);
  }
}

/**
 * Marks whether an MP4 export is currently running so an unexpected OS memory crash or
 * external page reload mid-export preserves the user's uploaded videos and settings.
 */
export function setExportInProgressMarker(active: boolean): void {
  const ss = typeof sessionStorage !== 'undefined' ? sessionStorage : undefined;
  const ls = typeof localStorage !== 'undefined' ? localStorage : undefined;
  if (active) {
    const ts = String(Date.now());
    safeStorageSet(ss, EXPORT_ACTIVE_TS_KEY, ts);
    safeStorageSet(ls, EXPORT_ACTIVE_TS_KEY, ts);
  } else {
    safeStorageRemove(ss, EXPORT_ACTIVE_TS_KEY);
    safeStorageRemove(ls, EXPORT_ACTIVE_TS_KEY);
  }
}

export interface StartupLifecycleEvaluation {
  action: 'restore' | 'reset';
  wasInterruptedMidExport: boolean;
}

/**
 * Evaluates whether this page boot should restore the saved workspace or reset clean,
 * and installs `visibilitychange`, `pagehide`, and `beforeunload` hooks.
 */
export function initPageLifecycleSessionPolicy(
  onAppBackgrounded?: () => void,
): StartupLifecycleEvaluation {
  const ss = typeof sessionStorage !== 'undefined' ? sessionStorage : undefined;
  const ls = typeof localStorage !== 'undefined' ? localStorage : undefined;
  const nowMs = Date.now();

  const navEntries =
    typeof performance !== 'undefined' && typeof performance.getEntriesByType === 'function'
      ? (performance.getEntriesByType('navigation') as PerformanceNavigationTiming[])
      : [];
  const navType = navEntries[0]?.type ?? 'navigate';

  const hasTabSessionToken = safeStorageGet(ss, TAB_ACTIVE_KEY) === '1';
  const wasBackgroundedFlag =
    safeStorageGet(ss, BG_FLAG_KEY) === '1' || safeStorageGet(ls, BG_FLAG_KEY) === '1';
  const rawBgTs = safeStorageGet(ls, BG_TS_KEY);
  const bgHiddenTimestampMs = rawBgTs ? Number(rawBgTs) : null;

  const rawExportTs =
    safeStorageGet(ss, EXPORT_ACTIVE_TS_KEY) ?? safeStorageGet(ls, EXPORT_ACTIVE_TS_KEY);
  const exportTs = rawExportTs ? Number(rawExportTs) : null;
  const wasExportInProgress =
    exportTs !== null &&
    Number.isFinite(exportTs) &&
    nowMs - exportTs >= 0 &&
    nowMs - exportTs <= MAX_EXPORT_ACTIVE_AGE_MS;

  const rawCleanUnloadTs = safeStorageGet(ss, CLEAN_UNLOAD_TS_KEY);
  const cleanUnloadTs = rawCleanUnloadTs ? Number(rawCleanUnloadTs) : null;
  const hadCleanForegroundUnload =
    cleanUnloadTs !== null &&
    Number.isFinite(cleanUnloadTs) &&
    nowMs - cleanUnloadTs >= 0 &&
    nowMs - cleanUnloadTs <= MAX_CLEAN_UNLOAD_AGE_MS;

  // Consume one-shot transient markers
  setExportInProgressMarker(false);
  safeStorageRemove(ss, CLEAN_UNLOAD_TS_KEY);

  const action = decideStartupSessionAction({
    navType,
    hasTabSessionToken,
    wasBackgroundedFlag,
    wasExportInProgress,
    hadCleanForegroundUnload,
    bgHiddenTimestampMs,
    nowMs,
  });

  // Mark this tab container active for future recoveries
  safeStorageSet(ss, TAB_ACTIVE_KEY, '1');

  let clearBgTimer = 0;
  let visibleSinceMs = document.visibilityState === 'visible' ? Date.now() : 0;
  let isForegroundUnloading = false;

  if (document.visibilityState === 'visible') {
    clearBgTimer = window.setTimeout(() => {
      setBackgroundedMarkers(false);
    }, 1800);
  }

  const markForegroundUnloadIfSettled = () => {
    if (visibleSinceMs > 0 && Date.now() - visibleSinceMs >= 1500) {
      isForegroundUnloading = true;
      window.clearTimeout(clearBgTimer);
      setBackgroundedMarkers(false);
      safeStorageSet(ss, CLEAN_UNLOAD_TS_KEY, String(Date.now()));
    }
  };

  window.addEventListener('beforeunload', () => {
    if (document.visibilityState === 'visible') {
      markForegroundUnloadIfSettled();
    }
  });

  window.addEventListener('pagehide', (event) => {
    if (!event.persisted) {
      markForegroundUnloadIfSettled();
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      window.clearTimeout(clearBgTimer);
      if (!isForegroundUnloading) {
        setBackgroundedMarkers(true);
      }
      onAppBackgrounded?.();
    } else if (document.visibilityState === 'visible') {
      isForegroundUnloading = false;
      visibleSinceMs = Date.now();
      window.clearTimeout(clearBgTimer);
      clearBgTimer = window.setTimeout(() => {
        setBackgroundedMarkers(false);
      }, 1800);
    }
  });

  return {
    action,
    wasInterruptedMidExport: wasExportInProgress,
  };
}

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openWorkspaceDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  if (dbPromise) return dbPromise;

  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });

  return dbPromise;
}

async function idbPut(key: string, value: unknown): Promise<void> {
  const db = await openWorkspaceDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      if (value === null || value === undefined) {
        store.delete(key);
      } else {
        store.put(value, key);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function idbGet<T>(key: string): Promise<T | null> {
  const db = await openWorkspaceDb();
  if (!db) return null;
  return new Promise<T | null>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(key);
      req.onsuccess = () => resolve((req.result as T | undefined) ?? null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function saveSessionClipFile(
  slot: 'main' | 'overlay',
  file: File | null,
): Promise<void> {
  await idbPut(slot === 'main' ? 'mainFile' : 'overlayFile', file);
}

export async function saveSessionCustomLogo(logo: PersistedCustomLogo | null): Promise<void> {
  await idbPut('customLogo', logo);
}

export async function saveSessionExportedMp4(exported: PersistedExportedMp4 | null): Promise<void> {
  await idbPut('exportedMp4', exported);
}

export async function saveSessionSettings(settings: PersistedWorkspaceSettings): Promise<void> {
  await idbPut('settings', structuredClone(settings));
}

export async function loadFullWorkspaceSession(): Promise<LoadedWorkspaceSession> {
  const [settings, mainFile, overlayFile, customLogo, exportedMp4] = await Promise.all([
    idbGet<PersistedWorkspaceSettings>('settings'),
    idbGet<File>('mainFile'),
    idbGet<File>('overlayFile'),
    idbGet<PersistedCustomLogo>('customLogo'),
    idbGet<PersistedExportedMp4>('exportedMp4'),
  ]);

  return {
    settings,
    mainFile,
    overlayFile,
    customLogo,
    exportedMp4,
  };
}

export async function clearSavedWorkspaceSession(): Promise<void> {
  setBackgroundedMarkers(false);
  setExportInProgressMarker(false);
  const db = await openWorkspaceDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

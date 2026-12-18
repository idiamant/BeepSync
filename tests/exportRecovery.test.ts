import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  isRecoverableCodecError,
  waitForForegroundIfHidden,
} from '../src/export/mp4Exporter';

describe('Export Codec Error Classification & Background Pause/Resume Gate', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('classifies mobile VideoDecoder and VideoEncoder invalidation errors as recoverable while excluding AbortError', () => {
    expect(isRecoverableCodecError(new Error('Decoder error'))).toBe(true);
    expect(isRecoverableCodecError(new Error('Encoder error: hardware session invalidated'))).toBe(
      true,
    );
    expect(
      isRecoverableCodecError(new DOMException('Decoding failed', 'EncodingError')),
    ).toBe(true);
    expect(
      isRecoverableCodecError(new DOMException('Codec closed', 'InvalidStateError')),
    ).toBe(true);
    expect(
      isRecoverableCodecError(new DOMException('Export canceled by user.', 'AbortError')),
    ).toBe(false);
    expect(isRecoverableCodecError(new Error('Out of disk quota'))).toBe(false);
  });

  it('returns false immediately when document is already visible', async () => {
    const target = new EventTarget();
    const fakeDoc = Object.assign(target, { visibilityState: 'visible' as DocumentVisibilityState });
    vi.stubGlobal('document', fakeDoc);

    let pausedCalled = false;
    const didWait = await waitForForegroundIfHidden(undefined, 10, () => {
      pausedCalled = true;
    });

    expect(didWait).toBe(false);
    expect(pausedCalled).toBe(false);
  });

  it('pauses while document is hidden and resumes once visibilitychange reports visible', async () => {
    const target = new EventTarget();
    const fakeDoc = Object.assign(target, { visibilityState: 'hidden' as DocumentVisibilityState });
    vi.stubGlobal('document', fakeDoc);

    let pausedCount = 0;
    const waitPromise = waitForForegroundIfHidden(undefined, 15, () => {
      pausedCount++;
    });

    expect(pausedCount).toBe(1);

    setTimeout(() => {
      fakeDoc.visibilityState = 'visible';
      fakeDoc.dispatchEvent(new Event('visibilitychange'));
    }, 10);

    const didWait = await waitPromise;
    expect(didWait).toBe(true);
  });

  it('rejects with AbortError if user cancels export while backgrounded', async () => {
    const target = new EventTarget();
    const fakeDoc = Object.assign(target, { visibilityState: 'hidden' as DocumentVisibilityState });
    vi.stubGlobal('document', fakeDoc);

    const controller = new AbortController();
    const waitPromise = waitForForegroundIfHidden(controller.signal, 50);
    setTimeout(() => controller.abort(), 5);

    await expect(waitPromise).rejects.toMatchObject({ name: 'AbortError' });
  });
});

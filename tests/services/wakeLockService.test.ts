import { describe, expect, it, vi } from 'vitest';

import {
  acquireScreenWakeLock,
  subscribeVisibilityChange,
} from '../../src/services/wakeLockService';

describe('wakeLockService (TASK-016)', () => {
  it('acquires and releases screen wake lock cleanly when supported', async () => {
    const release = vi.fn(async () => undefined);
    const request = vi.fn(async () => ({ released: false, release }));

    const handle = await acquireScreenWakeLock({ wakeLock: { request } });
    expect(request).toHaveBeenCalledWith('screen');
    expect(handle.supported).toBe(true);
    expect(handle.active).toBe(true);

    await handle.release();
    expect(release).toHaveBeenCalledTimes(1);
    expect(handle.active).toBe(false);

    // Second release is idempotent
    await handle.release();
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('falls back silently when Wake Lock API is missing or denied', async () => {
    const missing = await acquireScreenWakeLock({});
    expect(missing.supported).toBe(false);
    expect(missing.active).toBe(false);
    await expect(missing.release()).resolves.toBeUndefined();

    const denied = await acquireScreenWakeLock({
      wakeLock: {
        request: vi.fn(async () => {
          throw new Error('NotAllowedError');
        }),
      },
    });
    expect(denied.supported).toBe(true);
    expect(denied.active).toBe(false);
    await expect(denied.release()).resolves.toBeUndefined();
  });

  it('subscribes to document visibilitychange and unsubscribes cleanly', () => {
    const listeners = new Map<string, () => void>();
    const fakeDoc = {
      hidden: false,
      addEventListener: vi.fn((event: string, fn: () => void) => {
        listeners.set(event, fn);
      }),
      removeEventListener: vi.fn((event: string) => {
        listeners.delete(event);
      }),
    };

    const states: boolean[] = [];
    const unsubscribe = subscribeVisibilityChange(
      (hidden) => states.push(hidden),
      fakeDoc as unknown as Document,
    );

    fakeDoc.hidden = true;
    listeners.get('visibilitychange')?.();
    fakeDoc.hidden = false;
    listeners.get('visibilitychange')?.();

    expect(states).toEqual([true, false]);

    unsubscribe();
    expect(fakeDoc.removeEventListener).toHaveBeenCalledWith(
      'visibilitychange',
      expect.any(Function),
    );
  });
});

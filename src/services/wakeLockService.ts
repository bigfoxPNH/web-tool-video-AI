/**
 * TASK-016: Screen Wake Lock & Tab Visibility Guard Service.
 *
 * Prevents the host screen from sleeping during long local batch renders via
 * `navigator.wakeLock.request('screen')` (gracefully silent fallback when
 * unsupported or denied), and exposes a clean `document.visibilitychange`
 * subscription so UI can show a gentle warning if the user switches tabs.
 *
 * Pure/browser service: no React, no Ant Design.
 */

export interface WakeLockSentinelLike {
  released?: boolean;
  release(): Promise<void>;
}

export interface WakeLockNavigatorLike {
  wakeLock?: {
    request(type: 'screen'): Promise<WakeLockSentinelLike>;
  };
}

export interface ScreenWakeLockHandle {
  readonly active: boolean;
  readonly supported: boolean;
  release(): Promise<void>;
}

/**
 * Requests a Screen Wake Lock if supported by the browser.
 * Never throws: falls back silently when unavailable or blocked by permissions.
 */
export async function acquireScreenWakeLock(
  nav: WakeLockNavigatorLike | null = typeof navigator !== 'undefined'
    ? (navigator as unknown as WakeLockNavigatorLike)
    : null,
): Promise<ScreenWakeLockHandle> {
  if (!nav?.wakeLock || typeof nav.wakeLock.request !== 'function') {
    return {
      active: false,
      supported: false,
      async release() {
        /* no-op */
      },
    };
  }

  try {
    const sentinel = await nav.wakeLock.request('screen');
    let isActive = true;
    return {
      get active() {
        return isActive && !sentinel.released;
      },
      supported: true,
      async release() {
        if (!isActive) return;
        isActive = false;
        try {
          await sentinel.release();
        } catch {
          /* ignore release errors on already-released sentinels */
        }
      },
    };
  } catch {
    return {
      active: false,
      supported: true,
      async release() {
        /* no-op */
      },
    };
  }
}

/**
 * Subscribes to `document.visibilitychange` and notifies whenever tab hidden state changes.
 * Returns an unsubscribe function; safely no-ops in headless/Node environments.
 */
export function subscribeVisibilityChange(
  onHiddenChange: (hidden: boolean) => void,
  doc: Pick<
    Document,
    'hidden' | 'addEventListener' | 'removeEventListener'
  > | null = typeof document !== 'undefined' ? document : null,
): () => void {
  if (!doc || typeof doc.addEventListener !== 'function') {
    return () => {
      /* no-op */
    };
  }
  const handler = () => {
    onHiddenChange(Boolean(doc.hidden));
  };
  doc.addEventListener('visibilitychange', handler);
  return () => {
    doc.removeEventListener('visibilitychange', handler);
  };
}

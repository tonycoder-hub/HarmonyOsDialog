/**
 * Show/hide race queue extracted from @abner/dialog 1.2.6
 * (Loading / LoadingId / XDialog / DialogEx).
 *
 * Verified no-device bug (AbnerMing888/HarmonyOsDialog#65, #56):
 *   loading() / showDialogParams() await getUseWindowPromise() (and
 *   XDialog.delayedWindow()) before pushing into mComponentContentArray
 *   or dialogHashMap. hide() / closeLoading(id) only close when that
 *   registry is already populated, so an immediate hide is dropped and
 *   the dialog still appears.
 *
 * This helper is the minimal host-runnable fix: mark a show as in-flight
 * before the async window lookup, and either cancel a not-yet-shown
 * dialog or queue a pending-close that is applied when show resumes.
 *
 * Wire into the compiled library (no device APIs):
 *   loading / showDialog* : beginShow(id) before await;
 *                           if (!shouldOpen(key)) return;
 *                           register + openCustomDialog;
 *                           if (markShown(key).action === 'close') close now
 *   hide / closeLoading   : requestHide(id);
 *                           'close' -> existing close path
 *                           'queue' -> return (show will abort/close)
 *   DialogEx.hide         : requestHide() even when isShowLoading() is
 *                           still false (covers a pending LoadingId show)
 */

const ANON_PREFIX = '__anon__:';

export function createDialogShowHideRace() {
  let seq = 0;
  /** @type {Map<string, { status: 'pending' | 'pending-close' | 'shown' }>} */
  const records = new Map();
  /** Recency stack of keys (named + anonymous). hide() without id pops last. */
  const recency = [];

  function namedKey(id) {
    if (id == null || id === '') {
      return null;
    }
    return String(id);
  }

  function removeRecency(key) {
    for (let i = recency.length - 1; i >= 0; i--) {
      if (recency[i] === key) {
        recency.splice(i, 1);
        break;
      }
    }
  }

  function drop(key) {
    records.delete(key);
    removeRecency(key);
  }

  /**
   * Call at the start of loading() / showDialog*(), before any await.
   * @param {string | number | undefined | null} id
   * @returns {{ key: string, action: 'continue' }}
   */
  function beginShow(id) {
    const key = namedKey(id) ?? `${ANON_PREFIX}${++seq}`;
    records.set(key, { status: 'pending' });
    recency.push(key);
    return { key, action: 'continue' };
  }

  function resolveHideKey(id) {
    const named = namedKey(id);
    if (named != null) {
      return named;
    }
    return recency.length > 0 ? recency[recency.length - 1] : null;
  }

  /**
   * Call from hide() / closeLoading(id) / hideDialogId(id).
   * @param {string | number | undefined | null} id
   * @returns {{ action: 'none' | 'queue' | 'close', key?: string }}
   */
  function requestHide(id) {
    const key = resolveHideKey(id);
    if (key == null) {
      return { action: 'none' };
    }
    const rec = records.get(key);
    if (!rec) {
      return { action: 'none' };
    }
    if (rec.status === 'pending' || rec.status === 'pending-close') {
      rec.status = 'pending-close';
      return { action: 'queue', key };
    }
    drop(key);
    return { action: 'close', key };
  }

  /**
   * Call after the async window lookup, before register / openCustomDialog.
   * False means cancel a not-yet-shown dialog (do not open).
   * @param {string} key
   */
  function shouldOpen(key) {
    const rec = records.get(key);
    if (!rec || rec.status === 'pending-close') {
      if (rec) {
        drop(key);
      }
      return false;
    }
    return rec.status === 'pending';
  }

  /**
   * Call after the dialog is registered / opened.
   * 'close' means a hide arrived in the last moment — close immediately.
   * @param {string} key
   * @returns {{ action: 'none' | 'keep' | 'close', key: string }}
   */
  function markShown(key) {
    const rec = records.get(key);
    if (!rec || rec.status === 'pending-close') {
      if (rec) {
        drop(key);
      }
      return { action: 'close', key };
    }
    rec.status = 'shown';
    return { action: 'keep', key };
  }

  function requestHideAll() {
    /** @type {string[]} */
    const toClose = [];
    for (const [key, rec] of records) {
      if (rec.status === 'shown') {
        toClose.push(key);
      } else {
        rec.status = 'pending-close';
      }
    }
    for (const key of toClose) {
      drop(key);
    }
    return { action: toClose.length > 0 ? 'close' : 'queue', keys: toClose };
  }

  function status(id) {
    const key = namedKey(id);
    if (key == null) {
      const last = recency[recency.length - 1];
      return last ? records.get(last)?.status ?? null : null;
    }
    return records.get(key)?.status ?? null;
  }

  function reset() {
    records.clear();
    recency.length = 0;
    seq = 0;
  }

  return {
    beginShow,
    requestHide,
    requestHideAll,
    shouldOpen,
    markShown,
    status,
    reset,
    get recency() {
      return recency.slice();
    }
  };
}

/**
 * Session-shaped wrapper used by host tests: same public calls as
 * DialogEx (loading / closeLoading / showDialogParams / hide) with a
 * controllable async gap instead of HarmonyOS window APIs.
 */
export function createDialogSession() {
  const race = createDialogShowHideRace();
  /** Keys that actually reached openCustomDialog and were not closed. */
  const opened = new Set();

  function waitFor(delayOrPromise) {
    if (delayOrPromise == null) {
      return Promise.resolve();
    }
    if (typeof delayOrPromise.then === 'function') {
      return delayOrPromise;
    }
    const ms = Number(delayOrPromise);
    if (!Number.isFinite(ms) || ms <= 0) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      setTimeout(resolve, ms);
    });
  }

  async function runShow(id, delayOrPromise) {
    const { key } = race.beginShow(id);
    await waitFor(delayOrPromise);
    if (!race.shouldOpen(key)) {
      return { key, opened: false, cancelled: true };
    }
    opened.add(key);
    const after = race.markShown(key);
    if (after.action === 'close') {
      opened.delete(key);
      return { key, opened: false, closedAfterShow: true };
    }
    return { key, opened: true };
  }

  function applyHide(result) {
    if (result.action === 'close' && result.key != null) {
      opened.delete(result.key);
    }
    return result;
  }

  return {
    race,
    loading(opts, delayOrPromise) {
      return runShow(opts && opts.id, delayOrPromise);
    },
    showDialogParams(delayOrPromise) {
      return runShow(undefined, delayOrPromise);
    },
    closeLoading(id) {
      return applyHide(race.requestHide(id));
    },
    hide() {
      return applyHide(race.requestHide());
    },
    hideDialogId(id) {
      return applyHide(race.requestHide(id));
    },
    hideAll() {
      const result = race.requestHideAll();
      for (const key of result.keys) {
        opened.delete(key);
      }
      return result;
    },
    isOpen(id) {
      if (id == null) {
        return opened.size > 0;
      }
      return opened.has(String(id));
    },
    openCount() {
      return opened.size;
    }
  };
}

export function deferred() {
  /** @type {(value?: unknown) => void} */
  let resolve = () => {};
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

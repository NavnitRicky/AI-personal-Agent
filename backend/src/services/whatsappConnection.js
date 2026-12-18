// WhatsApp connection state machine (Phase 2 hardening).
//
// The raw page probe can only say connected / awaiting_qr / unknown
// at an instant. This module turns observations into an honest
// connection status:
//   disconnected    — never connected, or user disconnected
//   awaiting_qr     — QR shown, waiting for a scan (first link)
//   connected       — verified connected recently (see stale rule)
//   reconnecting    — was connected, connection dropped, bounded
//                     auto-reconnect attempts are running
//   session_expired — was connected, WhatsApp now shows a QR again:
//                     the linked session expired/was unlinked and a
//                     fresh scan is required (never auto-retried
//                     into a fake "connected")
//   unknown         — cannot tell right now (page loading, probe
//                     failed); never reported as connected
//
// Stale rule: "connected" is only reported while the last positive
// verification is fresh (STALE_MS). A status read after that must
// re-probe; if the probe cannot confirm, the status degrades to
// unknown/reconnecting instead of showing a stale Connected.
//
// Auto-reconnect is bounded: at most MAX_ATTEMPTS reloads with
// exponential backoff, then it stops and reports disconnected with
// the reason. Manual reconnect resets the budget. The scheduler and
// clock are injectable so the machine is unit-testable without
// timers or a browser.

const MAX_ATTEMPTS = 5;
const BACKOFF_MS = [1000, 2000, 5000, 10000, 30000];
const STALE_MS = 45000;

function createConnectionMachine({ now = () => Date.now(), schedule = (fn, ms) => setTimeout(fn, ms), cancel = (t) => clearTimeout(t), onReconnectAttempt = null } = {}) {
  let state = 'disconnected';
  let everConnected = false;
  let lastVerifiedAt = null;
  let lastObservedAt = null;
  let attempts = 0;
  let nextRetryAt = null;
  let timer = null;
  let detail = '';

  function clearTimer() {
    if (timer) { cancel(timer); timer = null; }
    nextRetryAt = null;
  }

  function scheduleReconnect() {
    if (attempts >= MAX_ATTEMPTS) {
      state = 'disconnected';
      detail = `WhatsApp disconnected and ${MAX_ATTEMPTS} automatic reconnect attempts did not restore it. Use Reconnect, and check your phone is online.`;
      clearTimer();
      return;
    }
    const delay = BACKOFF_MS[Math.min(attempts, BACKOFF_MS.length - 1)];
    attempts += 1;
    state = 'reconnecting';
    nextRetryAt = new Date(now() + delay).toISOString();
    detail = `Connection dropped — reconnect attempt ${attempts} of ${MAX_ATTEMPTS} in ${Math.round(delay / 1000)}s. Your phone must stay online.`;
    clearTimerKeepRetry();
    timer = schedule(() => {
      timer = null;
      nextRetryAt = null;
      if (onReconnectAttempt) {
        Promise.resolve(onReconnectAttempt(attempts)).catch(() => {});
      }
    }, delay);
    if (timer && typeof timer.unref === 'function') timer.unref();
  }
  function clearTimerKeepRetry() {
    if (timer) { cancel(timer); timer = null; }
  }

  // Feed one probe observation: 'connected' | 'awaiting_qr' |
  // 'unknown' | 'disconnected'.
  function observe(observed) {
    lastObservedAt = now();
    if (observed === 'connected') {
      const wasReconnecting = state === 'reconnecting';
      state = 'connected';
      everConnected = true;
      lastVerifiedAt = now();
      attempts = 0;
      detail = wasReconnecting ? 'Reconnected.' : '';
      clearTimer();
      return snapshot();
    }
    if (observed === 'awaiting_qr') {
      clearTimer();
      if (everConnected) {
        // We had a session and WhatsApp wants a QR again: expired
        // or unlinked from the phone. Honest re-scan state.
        state = 'session_expired';
        detail = 'Your WhatsApp session expired or was unlinked from the phone. Scan the QR code again to reconnect — messages cannot send until you do.';
      } else {
        state = 'awaiting_qr';
        detail = 'Scan the QR code with your phone to connect.';
      }
      return snapshot();
    }
    if (observed === 'disconnected') {
      if (everConnected && state !== 'disconnected') {
        scheduleReconnect();
      } else {
        state = 'disconnected';
        clearTimer();
      }
      return snapshot();
    }
    // unknown
    if (state === 'connected') {
      // A single unknown probe right after a verified connection is
      // usually the page reloading; keep connected only while the
      // verification is fresh, then degrade honestly.
      if (lastVerifiedAt && now() - lastVerifiedAt > STALE_MS) {
        scheduleReconnect();
      }
      return snapshot();
    }
    if (everConnected && state !== 'session_expired' && state !== 'awaiting_qr') {
      if (state !== 'reconnecting') scheduleReconnect();
      return snapshot();
    }
    state = 'unknown';
    return snapshot();
  }

  // User pressed Connect/Reconnect: fresh attempt budget.
  function manualReconnect() {
    attempts = 0;
    clearTimer();
    if (state === 'disconnected' || state === 'session_expired' || state === 'unknown') {
      state = 'unknown';
      detail = 'Reconnecting…';
    }
    return snapshot();
  }

  // User pressed Disconnect: forget everything, cancel retries.
  function reset() {
    state = 'disconnected';
    everConnected = false;
    lastVerifiedAt = null;
    attempts = 0;
    detail = '';
    clearTimer();
    return snapshot();
  }

  function snapshot() {
    let status = state;
    // Stale-connected guard at read time.
    if (status === 'connected' && lastVerifiedAt && now() - lastVerifiedAt > STALE_MS) {
      status = 'unknown';
    }
    return {
      status,
      detail: status === 'unknown' && state === 'connected'
        ? 'Connection has not been verified recently — checking…'
        : detail,
      lastVerifiedAt: lastVerifiedAt ? new Date(lastVerifiedAt).toISOString() : null,
      reconnectAttempts: attempts,
      maxReconnectAttempts: MAX_ATTEMPTS,
      nextRetryAt,
      sessionExpired: state === 'session_expired',
    };
  }

  return { observe, manualReconnect, reset, snapshot };
}

module.exports = { createConnectionMachine, MAX_ATTEMPTS, BACKOFF_MS, STALE_MS };

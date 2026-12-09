// In-app toast — replaces window.alert() everywhere. Any component
// can call showToast(message); the host renders it at the bottom of
// the screen and dismisses it after a few seconds.
export function showToast(message, durationMs = 5000) {
  window.dispatchEvent(
    new CustomEvent('mpa-toast', { detail: { message: String(message || 'Something went wrong.'), durationMs } })
  );
}

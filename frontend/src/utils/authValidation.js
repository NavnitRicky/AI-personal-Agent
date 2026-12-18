// Client-side auth input checks (Phase 3). These mirror the backend
// rules for instant feedback only — the backend re-validates
// everything and is the authority.
export function validateEmail(email) {
  const clean = String(email || '').trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) return 'Enter a valid email address.';
  return '';
}

export function validatePassword(password) {
  if (!password || password.length < 8) return 'Password must be at least 8 characters.';
  return '';
}

export function initialsFor(user) {
  const source = (user?.name || user?.email || '?').trim();
  return source.slice(0, 2).toUpperCase() || '?';
}

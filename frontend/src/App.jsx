import { useCallback, useEffect, useState } from 'react';
import Home from './pages/Home.jsx';
import AuthScreen from './components/AuthScreen.jsx';
import ErrorBoundary from './components/ErrorBoundary.jsx';
import ToastHost from './components/Toast.jsx';
import { getAuthStatus, logoutAccount, UNAUTHORIZED_EVENT } from './services/apiService.js';

// Phase 3: the app is behind an account. On load we ask the backend
// who (if anyone) the session cookie belongs to; unauthenticated
// users get the login / first-run screen and never see app data.
// The session itself is an httpOnly cookie — nothing auth-related
// is stored in JS/localStorage.
export default function App() {
  const [auth, setAuth] = useState({ loading: true, user: null, firstRun: false, emailResetAvailable: false, backendDown: false });

  const refresh = useCallback(async () => {
    try {
      const status = await getAuthStatus();
      setAuth({
        loading: false,
        user: status.authenticated ? status.user : null,
        firstRun: Boolean(status.firstRun),
        emailResetAvailable: Boolean(status.emailResetAvailable),
        backendDown: false,
      });
    } catch {
      // Backend unreachable: say so honestly instead of showing a
      // login form that cannot work.
      setAuth((a) => ({ ...a, loading: false, backendDown: true }));
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  // Session expired/revoked mid-use: any API 401 lands here.
  useEffect(() => {
    const onUnauthorized = () => setAuth((a) => ({ ...a, user: null, firstRun: false }));
    window.addEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
  }, []);

  const handleLogout = useCallback(async () => {
    try {
      await logoutAccount();
    } catch {
      /* session already gone server-side — still leave the app */
    }
    setAuth((a) => ({ ...a, user: null, firstRun: false }));
  }, []);

  const resetToken = new URLSearchParams(window.location.search).get('resetToken');

  return (
    <ErrorBoundary>
      {auth.loading ? (
        <div className="flex min-h-full items-center justify-center bg-bg text-sm text-text-3">
          Loading MyPersonalAI…
        </div>
      ) : auth.backendDown && !auth.user ? (
        <div className="flex min-h-full items-center justify-center bg-bg px-4 text-center">
          <div>
            <p className="text-base font-semibold text-text">Backend is offline</p>
            <p className="mt-2 max-w-sm text-sm leading-relaxed text-text-3">
              In a terminal run <b>npm run dev:backend</b>, wait for “Server is listening on
              port 5001”, then try again.
            </p>
            <button
              type="button"
              onClick={refresh}
              className="btn-primary mt-4 rounded-xl px-4 py-2.5 text-sm font-semibold text-white transition hover:opacity-90"
            >
              Try again
            </button>
          </div>
        </div>
      ) : auth.user ? (
        <Home user={auth.user} onLogout={handleLogout} />
      ) : (
        <AuthScreen
          firstRun={auth.firstRun}
          emailResetAvailable={auth.emailResetAvailable}
          resetToken={resetToken}
          onAuthenticated={(user) => {
            // Drop any reset token from the URL once signed in.
            if (resetToken) window.history.replaceState({}, '', window.location.pathname);
            setAuth((a) => ({ ...a, user, firstRun: false }));
          }}
        />
      )}
      <ToastHost />
    </ErrorBoundary>
  );
}

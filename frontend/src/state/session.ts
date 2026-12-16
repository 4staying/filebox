import { useState, useCallback, useEffect, useRef } from 'react';
import * as api from '../api/client';
import { currentSession, rotateSession, serializeSessionChange } from './sessionScope';
import { forwardNext } from './forwardNext';

const SESSION_CHANGE = 'filebox.sessionChange';

function notifyOtherTabs() {
  // A wake-up only. Never store session or CSRF credentials.
  try { localStorage.setItem(SESSION_CHANGE, String(Date.now()) + Math.random()); } catch { /* private mode */ }
}

const navigate = (path: string) => window.location.replace(path);

export function useSession(navigateTo: (path: string) => void = navigate) {
  const [loggedIn, setLoggedIn] = useState<boolean | null>(null);
  const [loggingOut, setLoggingOut] = useState(false);
  const pendingLogout = useRef<Promise<void> | null>(null);
  const redirected = useRef(false);
  const resumeForward = useCallback(() => {
    const next = forwardNext(window.location.search, window.location.origin);
    if (next && !redirected.current) {
      redirected.current = true;
      navigateTo(next);
    }
  }, [navigateTo]);

  useEffect(() => {
    let cancelled = false;
    const owner = currentSession();

    const verify = async () => {
      // Resolve opaque cookie suffix from the hub before CSRF cookie reads.
      await api.ensureCookieSuffix();
      // A single blip (hub restarting, brief network loss) must not force the
      // login screen when a session cookie is still present.
      const maxAttempts = 3;
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        if (cancelled || owner.aborted) return;
        try {
          await api.getAgents();
          if (!cancelled && !owner.aborted) { api.bindSessionCookie(); setLoggedIn(true); resumeForward(); }
          return;
        } catch (error) {
          if (cancelled || owner.aborted) return;
          const { status, error: code } = (error ?? {}) as api.ApiError;
          const authDead =
            status === 401
            || code === 'unauthorized'
            || code === 'session_expired';
          if (authDead) {
            setLoggedIn(false);
            return;
          }
          if (attempt + 1 < maxAttempts) {
            await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
            continue;
          }
          // Exhausted retries on a non-auth failure. If a CSRF cookie exists the
          // browser likely still has a session — stay optimistic rather than
          // bouncing the user to login over a transient outage.
          api.bindSessionCookie();
          setLoggedIn(!!api.getCsrfToken());
        }
      }
    };

    verify();
    return () => {
      cancelled = true;
    };
  }, [resumeForward]);

  useEffect(() => {
    const onExpired = () => {
      // Logout owns the transition until the Hub has cleared its cookies.
      if (pendingLogout.current) return;
      rotateSession();
      api.setCsrfToken(null);
      setLoggedIn(false);
    };
    const checkCookie = () => {
      if (api.sessionCookieChanged()) onExpired();
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === SESSION_CHANGE) checkCookie();
    };
    window.addEventListener('storage', onStorage);
    window.addEventListener('pageshow', checkCookie);
    window.addEventListener('focus', checkCookie);
    window.addEventListener('filebox:session-expired', onExpired);
    return () => {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('pageshow', checkCookie);
      window.removeEventListener('focus', checkCookie);
      window.removeEventListener('filebox:session-expired', onExpired);
    };
  }, []);

  const login = useCallback(
    (username: string, password: string, remember: boolean, powId: string, powNonce: string) => {
      const owner = currentSession();
      return serializeSessionChange(async () => {
        if (owner.aborted) return false;
        const result = await api.exchangeSession(username, password, remember, powId, powNonce);
        if (!result.ok || owner.aborted) return false;
        rotateSession();
        api.setCsrfToken(result.csrf_token ?? null);
        api.bindSessionCookie();
        notifyOtherTabs();
        setLoggedIn(true);
        resumeForward();
        return true;
      });
    },
    [resumeForward],
  );

  const logout = useCallback(() => {
    if (pendingLogout.current) return pendingLogout.current;
    const changed = api.sessionCookieChanged();
    const csrf = api.getCsrfToken();
    rotateSession();
    const owner = currentSession();
    setLoggingOut(true);
    setLoggedIn(null);
    const pending = serializeSessionChange(async () => {
      // A different tab may have signed in while this request waited.
      if (!changed && !owner.aborted && api.getCsrfToken() === csrf) {
        await api.logout();
        notifyOtherTabs();
      }
    }).catch(() => {
      // A failed logout still ends the local session.
    }).finally(() => {
      pendingLogout.current = null;
      setLoggingOut(false);
      if (owner.aborted) return;
      api.setCsrfToken(null);
      setLoggedIn(false);
    });
    pendingLogout.current = pending;
    return pending;
  }, []);

  return { loggedIn, loggingOut, login, logout };
}

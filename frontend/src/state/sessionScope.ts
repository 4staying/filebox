// One identity per authenticated lifetime. Cookie rotation within that lifetime
// does not supersede work. Logout, expiry and successful sign-in do.
let lifetime = new AbortController();

export function currentSession() {
  return lifetime.signal;
}

export function rotateSession() {
  const previous = lifetime;
  lifetime = new AbortController();
  previous.abort();
}

// Cookie mutations are ordered by the browser when responses arrive. A stale
// Set-Cookie cannot be undone by ignoring a Promise result in React. Keep the
// lock through the response, including across tabs where Web Locks is available.
let changes = Promise.resolve();
export function serializeSessionChange<T>(change: () => Promise<T>): Promise<T> {
  const next = changes.then(() => navigator.locks
    ? navigator.locks.request('filebox:session-change', change)
    : change());
  changes = next.then(() => {}, () => {});
  return next;
}

// Couple the public layout partition to the exact authenticated snapshot.
// A later poll cannot grant an older response access to a new login.
export const workspaceScopes = new WeakMap<object, string>();

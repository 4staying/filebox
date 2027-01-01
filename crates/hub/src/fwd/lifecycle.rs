use super::*;

pub(super) struct Active {
    principal: String, agent: String, port: u16,
    pub(super) cancel: CancellationToken, connection: Option<CancellationToken>,
}
impl Active {
    fn cancel(&self) {
        self.cancel.cancel();
        if let Some(connection) = &self.connection { connection.cancel(); }
    }
}
pub(super) struct Scope { store: Arc<TunnelStore>, id: String, pub cancel: CancellationToken }
impl Scope {
    pub fn attach(&self, connection: &CancellationToken) {
        if let Some(entry) = self.store.active.lock().unwrap().get_mut(&self.id) {
            entry.connection = Some(connection.clone());
            if entry.cancel.is_cancelled() { connection.cancel(); }
        } else { connection.cancel(); }
    }
    pub fn recycle(&self, key: (String, u16), connection: pool::Connection) {
        let mut active = self.store.active.lock().unwrap();
        if active.get(&self.id).is_some_and(|entry| !entry.cancel.is_cancelled()) { self.store.put_idle(key, connection); }
        active.remove(&self.id);
        self.cancel.cancel();
    }
}
impl Drop for Scope {
    fn drop(&mut self) {
        if let Some(entry) = self.store.active.lock().unwrap().remove(&self.id) { entry.cancel(); }
        self.cancel.cancel();
    }
}
impl TunnelStore {
    pub fn cancel_session(&self, principal: &str) {
        for entry in self.active.lock().unwrap().values().filter(|entry| entry.principal == principal) { entry.cancel(); }
        if let Some((_, _, watcher)) = self.session_watchers.lock().unwrap().remove(principal) { watcher.cancel(); }
    }
    pub fn cancel_forward(&self, agent: &str, port: u16) {
        for ((id, _), routes) in self.streaming.lock().unwrap().iter_mut() {
            if id == agent { routes.retain(|(p, _), _| *p != port); }
        }
        for entry in self.active.lock().unwrap().values().filter(|entry| entry.agent == agent && entry.port == port) { entry.cancel(); }
        self.idle.lock().unwrap().remove(&(agent.into(), port));
    }
    pub(super) fn scope(self: &Arc<Self>, state: AppState, principal: String, mut expires_at: u64, agent: String, port: u16) -> Scope {
        static NEXT_WATCHER_ID: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
        let id = uuid::Uuid::new_v4().to_string();
        let cancel = CancellationToken::new();
        self.active.lock().unwrap().insert(id.clone(), Active { principal: principal.clone(), agent, port, cancel: cancel.clone(), connection: None });
        let scope = Scope { store: self.clone(), id, cancel };

        // Maintain at most ONE background expiry watcher per active principal
        // instead of spawning a task and acquiring state.inner.read() per request.
        let watcher = {
            let mut watchers = self.session_watchers.lock().unwrap();
            let needs_spawn = match watchers.get(&principal) {
                Some((_, watched_exp, existing)) if !existing.is_cancelled() && *watched_exp <= expires_at => false,
                Some((_, _, existing)) => {
                    existing.cancel();
                    true
                }
                None => true,
            };
            if needs_spawn {
                let watcher_id = NEXT_WATCHER_ID.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                let token = CancellationToken::new();
                watchers.insert(principal.clone(), (watcher_id, expires_at, token.clone()));
                Some((watcher_id, token))
            } else {
                None
            }
        };

        if let Some((watcher_id, watcher_cancel)) = watcher {
            let store = Arc::downgrade(self);
            tokio::spawn(async move {
                loop {
                    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_secs();
                    let delay = Duration::from_secs(expires_at.saturating_add(1).saturating_sub(now).max(1));
                    tokio::select! {
                        _ = watcher_cancel.cancelled() => break,
                        _ = tokio::time::sleep(delay) => {}
                    }
                    let Some(store) = store.upgrade() else { break; };
                    let next_expires = state.inner.read().await.sessions.get_session_by_principal(&principal).map(|s| s.expires_at);
                    match next_expires {
                        None => {
                            store.cancel_session(&principal);
                            break;
                        }
                        Some(new_exp) => {
                            let still_active = store.active.lock().unwrap().values().any(|entry| entry.principal == principal);
                            if !still_active {
                                let mut watchers = store.session_watchers.lock().unwrap();
                                if watchers.get(&principal).is_some_and(|(id, _, _)| *id == watcher_id) {
                                    watchers.remove(&principal);
                                }
                                break;
                            }
                            expires_at = new_exp;
                        }
                    }
                }
            });
        }
        scope
    }
}

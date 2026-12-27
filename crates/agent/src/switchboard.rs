//! Fixed loopback sockets belong to the Agent, independent of the Hub session.
//! A bounded worker serializes edits and persists them off the WS reader.
use std::net::Ipv4Addr;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use filebox_protocol::message::AgentMessage;
use filebox_protocol::switchboard::{SwitchboardAction, SwitchboardState, SwitchboardUpdate, MAX_OUTLETS};
use serde::{Deserialize, Serialize};
use tokio::net::TcpListener;
use tokio::sync::{mpsc, watch, Semaphore};
use tokio::task::JoinHandle;

use crate::trusted_ports::TrustedPorts;
use relay::{Counters, Target};

mod relay;

pub struct Request {
    pub req_id: String,
    pub update: Option<SwitchboardUpdate>,
    pub forwards: Vec<u16>,
    pub reply: mpsc::OwnedPermit<AgentMessage>,
}

pub fn start(data_dir: PathBuf, trusted: TrustedPorts, mut forwards: Vec<u16>) -> mpsc::Sender<Request> {
    let (tx, mut rx) = mpsc::channel::<Request>(8);
    tokio::spawn(async move {
        let mut board = Board::load(data_dir.join("switchboard.json"), trusted, &forwards).await;
        if let Err(error) = &board { tracing::error!(%error, "Cannot start switchboard"); }
        let mut retry = tokio::time::interval(Duration::from_secs(5));
        retry.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            tokio::select! {
                _ = retry.tick() => {
                    if let Ok(board) = &mut board { board.restore(&forwards).await; }
                }
                request = rx.recv() => {
                    let Some(Request { req_id, update, forwards: current, reply }) = request else { break; };
                    // The trust policy is immutable, but a legacy untrusted
                    // Web forward may have been removed since startup.
                    forwards = current;
                    let result = match &mut board {
                        Err(error) => Err(error.clone()),
                        Ok(board) => board.handle(update, &forwards).await,
                    };
                    let (board, error) = match result {
                        Ok(state) => (Some(state), None),
                        Err(error) => (None, Some(error)),
                    };
                    reply.send(AgentMessage::SwitchboardResponse { req_id, board, error });
                }
            }
        }
    });
    tx
}

#[derive(Clone, Copy, Serialize, Deserialize)]
struct Wire {
    port: u16,
    target: Option<u16>,
}

#[derive(Default, Serialize, Deserialize)]
struct Saved {
    revision: u64,
    outlets: Vec<Wire>,
}

struct Outlet {
    port: u16,
    route: watch::Sender<Option<Arc<Target>>>,
    stats: Arc<Counters>,
    listener: Option<JoinHandle<()>>,
    error: Option<String>,
}

impl Outlet {
    fn new(wire: Wire) -> Self {
        Self {
            port: wire.port, route: watch::channel(wire.target.map(Target::new)).0,
            stats: Arc::default(), listener: None, error: None,
        }
    }

    fn wire(&self) -> Wire {
        Wire { port: self.port, target: self.route.borrow().as_ref().map(|t| t.port) }
    }

    fn listen(&mut self, socket: TcpListener, slots: Arc<Semaphore>) {
        self.error = None;
        self.listener = Some(tokio::spawn(relay::serve(
            socket, self.route.subscribe(), self.stats.clone(), slots,
        )));
    }
}

impl Drop for Outlet {
    fn drop(&mut self) {
        if let Some(task) = &self.listener { task.abort(); }
    }
}

struct Board {
    path: PathBuf,
    trusted: TrustedPorts,
    revision: u64,
    outlets: Vec<Outlet>,
    slots: Arc<Semaphore>,
}

impl Board {
    async fn load(path: PathBuf, trusted: TrustedPorts, forwards: &[u16]) -> Result<Self, String> {
        let saved: Saved = match tokio::fs::read(&path).await {
            Ok(data) => serde_json::from_slice(&data).map_err(|e| format!("Invalid switchboard.json: {e}"))?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Saved::default(),
            Err(e) => return Err(format!("Cannot load switchboard.json: {e}")),
        };
        if saved.outlets.len() > MAX_OUTLETS || saved.outlets.iter().enumerate().any(|(i, w)| {
            w.port == 0 || w.target == Some(0) || saved.outlets[..i].iter().any(|o| o.port == w.port)
                || saved.outlets.iter().any(|o| Some(o.port) == w.target)
        }) {
            return Err("Invalid outlets in switchboard.json".into());
        }
        let mut board = Self {
            path, trusted, revision: saved.revision, slots: Arc::new(Semaphore::new(256)),
            outlets: saved.outlets.into_iter().map(Outlet::new).collect(),
        };
        board.restore(forwards).await;
        Ok(board)
    }

    // Never substitute a different port on restart. Recheck the current
    // Agent-local Web policy before even attempting to bind a saved socket.
    async fn restore(&mut self, forwards: &[u16]) {
        for outlet in &mut self.outlets {
            if outlet.listener.as_ref().is_some_and(|task| !task.is_finished()) { continue; }
            match bind(outlet.port, &self.trusted, forwards).await {
                Ok(socket) => outlet.listen(socket, self.slots.clone()),
                Err(error) => {
                    if outlet.error.as_ref() != Some(&error) {
                        tracing::warn!(%error, "Switchboard outlet unavailable");
                    }
                    outlet.error = Some(error);
                }
            }
        }
    }

    async fn save(&mut self, outlets: Vec<Wire>) -> Result<(), String> {
        let revision = self.revision.checked_add(1).ok_or("Switchboard revision overflow")?;
        let path = self.path.clone();
        tokio::task::spawn_blocking(move || -> std::io::Result<()> {
            let mut tmp = tempfile::NamedTempFile::new_in(path.parent().unwrap())?;
            serde_json::to_writer(&mut tmp, &Saved { revision, outlets })?;
            tmp.as_file().sync_all()?;
            tmp.persist(path)?;
            Ok(())
        }).await.map_err(|e| e.to_string())?.map_err(|e| format!("Cannot save switchboard.json: {e}"))?;
        self.revision = revision;
        Ok(())
    }

    async fn handle(&mut self, update: Option<SwitchboardUpdate>, forwards: &[u16]) -> Result<SwitchboardState, String> {
        if let Some(update) = update {
            if update.revision != self.revision {
                return Err("The wiring changed elsewhere. Review the latest routes and try again.".into());
            }
            self.apply(update.action, forwards).await?;
        }
        Ok(SwitchboardState {
            revision: self.revision,
            outlets: self.outlets.iter().map(|o| {
                o.stats.status(o.port, o.route.borrow().as_deref(), o.error.clone())
            }).collect(),
        })
    }

    async fn apply(&mut self, action: SwitchboardAction, forwards: &[u16]) -> Result<(), String> {
        use SwitchboardAction::*;
        let mut wires: Vec<_> = self.outlets.iter().map(Outlet::wire).collect();
        let target = match action {
            Connect { target, .. } => Some(target),
            Reserve { target, .. } => target,
            _ => None,
        };
        if target == Some(0) || wires.iter().any(|w| Some(w.port) == target) {
            return Err("Choose a service port from 1 to 65535 outside the fixed outlets.".into());
        }
        let find = |port| self.outlets.iter().position(|o| o.port == port).ok_or("Outlet no longer exists.");
        match action {
            Reserve { port, target } => {
                if wires.len() >= MAX_OUTLETS { return Err("All three outlets are in use.".into()); }
                let socket = self.reserve(port, target, forwards).await?;
                let wire = Wire { port: socket.local_addr().map_err(|e| e.to_string())?.port(), target };
                wires.push(wire);
                self.save(wires).await?;
                let mut outlet = Outlet::new(wire);
                outlet.listen(socket, self.slots.clone());
                self.outlets.push(outlet);
            }
            Release { port } => {
                let index = find(port)?;
                wires.remove(index);
                self.save(wires).await?;
                let mut outlet = self.outlets.remove(index);
                if let Some(task) = outlet.listener.take() {
                    task.abort();
                    let _ = task.await;
                }
            }
            Check { port } => {
                let index = find(port)?;
                let current = self.outlets[index].route.borrow().clone().ok_or("No service connected.")?;
                let _ = current.dial().await;
            }
            Connect { port, .. } | Disconnect { port } => {
                let index = find(port)?;
                if wires[index].target != target {
                    wires[index].target = target;
                    self.save(wires).await?;
                    self.outlets[index].route.send_replace(target.map(Target::new));
                }
            }
        }
        Ok(())
    }

    async fn reserve(&self, port: Option<u16>, target: Option<u16>, forwards: &[u16]) -> Result<TcpListener, String> {
        if self.trusted == TrustedPorts::All {
            return Err("No outlet is available because trusted_ports = all reserves every port for Web forwarding.".into());
        }
        let conflict = |p| Some(p) == target || self.outlets.iter().any(|o| {
            o.port == p || o.wire().target == Some(p)
        });
        if let Some(port) = port {
            if conflict(port) { return Err(format!("Port {port} is already an outlet or a target.")); }
            return bind(port, &self.trusted, forwards).await;
        }
        // Prefer memorable consecutive numbers. Bind directly, without a
        // separate availability probe or any change to the Web allowlist.
        let candidates = (12480..=u16::MAX).chain(1024..12480)
            .filter(|&p| !self.trusted.allows(p) && !forwards.contains(&p) && !conflict(p));
        for candidate in candidates.take(64) {
            if let Ok(socket) = bind(candidate, &self.trusted, forwards).await { return Ok(socket); }
        }
        Err("No free outlet found outside trusted_ports. Try a specific port.".into())
    }
}

async fn bind(port: u16, trusted: &TrustedPorts, forwards: &[u16]) -> Result<TcpListener, String> {
    if port == 0 { return Err("Enter a port from 1 to 65535.".into()); }
    if trusted.allows(port) || forwards.contains(&port) {
        return Err(format!("Port {port} is reserved for Web forwarding. Choose an outlet outside trusted_ports and saved forwards."));
    }
    TcpListener::bind((Ipv4Addr::LOCALHOST, port)).await
        .map_err(|e| format!("Cannot listen on 127.0.0.1:{port} ({e})."))
}

#[cfg(test)]
mod tests;

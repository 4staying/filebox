//! Fixed loopback sockets belong to the Agent, independent of the Hub session.
//! The worker owns sockets. The Agent's resource manager owns persisted state.
use std::collections::HashSet;
use std::net::Ipv4Addr;
use std::sync::Arc;
use std::time::Duration;

use filebox_protocol::message::AgentMessage;
use filebox_protocol::switchboard::{SwitchboardAction, SwitchboardState, SwitchboardUpdate};
use serde::{Deserialize, Serialize};
use tokio::net::TcpListener;
use tokio::sync::{mpsc, oneshot, watch, Semaphore};
use tokio::task::JoinHandle;

use crate::trusted_ports::TrustedPorts;
use relay::{Counters, Target};

mod relay;

pub struct Request {
    pub req_id: String,
    pub update: Option<SwitchboardUpdate>,
    pub reply: mpsc::OwnedPermit<AgentMessage>,
    pub changes: mpsc::Sender<WiringChange>,
}

// Each session supplies its own return path. A disconnected session drops
// any uncommitted edits instead of replaying them on the next connection.
pub struct WiringChange {
    pub value: Box<serde_json::value::RawValue>,
    pub done: oneshot::Sender<Result<(), String>>,
}

pub fn start(saved: Option<Box<serde_json::value::RawValue>>, trusted: TrustedPorts) -> mpsc::Sender<Request> {
    let (tx, mut rx) = mpsc::channel::<Request>(8);
    tokio::spawn(async move {
        let mut board = Board::load(saved, trusted).await;
        if let Err(error) = &board { tracing::error!(%error, "Cannot start switchboard"); }
        let mut retry = tokio::time::interval(Duration::from_secs(5));
        retry.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            tokio::select! {
                _ = retry.tick() => {
                    if let Ok(board) = &mut board { board.restore().await; }
                }
                request = rx.recv() => {
                    let Some(Request { req_id, update, reply, changes }) = request else { break; };
                    let operation = async {
                        match &mut board {
                            Err(error) => Err(error.clone()),
                            Ok(board) => board.handle(&changes, update).await,
                        }
                    };
                    tokio::pin!(operation);
                    // A pending operation owns the sockets. Keep other requests
                    // from tying up the shared stats queue or editing stale data.
                    let mut reply = Some(reply);
                    let deadline = tokio::time::sleep(Duration::from_secs(24));
                    tokio::pin!(deadline);
                    loop {
                        tokio::select! {
                            biased;
                            result = &mut operation => {
                                if let Some(reply) = reply.take() {
                                    let (board, error) = match result {
                                        Ok(state) => (Some(state), None),
                                        Err(error) => (None, Some(error)),
                                    };
                                    reply.send(AgentMessage::SwitchboardResponse { req_id, board, error });
                                }
                                break;
                            }
                            // The file job cancels uncommitted writes at 20s.
                            // Before the Hub's 30s deadline, report uncertainty
                            // for an issued rename and keep awaiting its outcome.
                            _ = &mut deadline, if reply.is_some() => {
                                if let Some(reply) = reply.take() {
                                    reply.send(AgentMessage::SwitchboardResponse {
                                        req_id: req_id.clone(), board: None,
                                        error: Some("The Agent is still saving. Check the wiring before retrying.".into()),
                                    });
                                }
                            }
                            Some(next) = rx.recv() => {
                                next.reply.send(AgentMessage::SwitchboardResponse {
                                    req_id: next.req_id, board: None, error: Some("Switchboard busy. Try again.".into()),
                                });
                            }
                        }
                    }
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

// Keep the Agent's Web policy private. Report the same error as a busy port.
const UNAVAILABLE: &str = "Port unavailable on this Agent. Choose another port.";
const NO_FREE_PORT: &str = "No free outlet found. Try a specific port.";

fn validate_port(port: u16, trusted: &TrustedPorts) -> Result<(), String> {
    if port == 0 { return Err("Enter a port from 1 to 65535.".into()); }
    if trusted.allows(port) { return Err(UNAVAILABLE.into()); }
    Ok(())
}

impl Wire {
    fn validate(&self, trusted: &TrustedPorts) -> Result<(), String> {
        validate_port(self.port, trusted)?;
        if let Some(target) = self.target {
            validate_port(target, trusted)?;
        }
        Ok(())
    }
}

#[derive(Default, Serialize, Deserialize)]
struct Saved {
    revision: u64,
    outlets: Vec<Wire>,
}

struct Listener {
    task: JoinHandle<()>,
    replacements: mpsc::Sender<relay::Replacement>,
}

struct Outlet {
    port: u16,
    route: watch::Sender<Option<Arc<Target>>>,
    stats: Arc<Counters>,
    listener: Option<Listener>,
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

    // Retain a conflicting saved route for repair without opening a socket.
    // One unavailable outlet must not interrupt any of the others.
    async fn restore(&mut self, trusted: &TrustedPorts, slots: &Arc<Semaphore>) {
        if self.listener.as_ref().is_some_and(|listener| !listener.task.is_finished()) { return; }
        match bind(self.wire(), trusted).await {
            Ok(socket) => self.listen(socket, slots.clone()).await,
            Err(error) => {
                if self.error.as_ref() != Some(&error) {
                    tracing::warn!(port = self.port, %error, "Switchboard outlet unavailable");
                    self.error = Some(error);
                }
            }
        }
    }

    async fn listen(&mut self, socket: TcpListener, slots: Arc<Semaphore>) {
        self.error = None;
        if let Some(listener) = &self.listener {
            if let Ok(permit) = listener.replacements.reserve().await {
                let (ack, applied) = oneshot::channel();
                permit.send((socket, ack));
                if applied.await.is_err() {
                    self.error = Some("Listener stopped. Retrying…".into());
                }
                return;
            }
        }
        let (replacements, rx) = mpsc::channel(1);
        let task = tokio::spawn(relay::serve(
            socket, rx, self.route.subscribe(), self.stats.clone(), slots,
        ));
        self.listener = Some(Listener { task, replacements });
    }
}

impl Drop for Outlet {
    fn drop(&mut self) {
        if let Some(listener) = &self.listener { listener.task.abort(); }
    }
}

struct Board {
    trusted: TrustedPorts,
    revision: u64,
    outlets: Vec<Outlet>,
    slots: Arc<Semaphore>,
}

impl Board {
    async fn load(value: Option<Box<serde_json::value::RawValue>>, trusted: TrustedPorts) -> Result<Self, String> {
        let saved: Saved = value.map(|raw| serde_json::from_str(raw.get())).transpose()
            .map_err(|_| "Invalid saved wiring")?.unwrap_or_default();
        let ports: HashSet<_> = saved.outlets.iter().map(|wire| wire.port).collect();
        if ports.len() != saved.outlets.len() || ports.contains(&0) || saved.outlets.iter().any(|w| {
            w.target.is_some_and(|port| port == 0 || ports.contains(&port))
        }) {
            return Err("Invalid saved outlets".into());
        }
        let mut board = Self {
            trusted, revision: saved.revision, slots: Arc::new(Semaphore::new(256)),
            outlets: saved.outlets.into_iter().map(Outlet::new).collect(),
        };
        board.restore().await;
        Ok(board)
    }

    // Never substitute a different port on restart. Recheck the current
    // Agent-local Web policy before even attempting to bind a saved socket.
    async fn restore(&mut self) {
        for outlet in &mut self.outlets {
            outlet.restore(&self.trusted, &self.slots).await;
        }
    }

    async fn save(&mut self, changes: &mpsc::Sender<WiringChange>, outlets: Vec<Wire>) -> Result<(), String> {
        let revision = self.revision.checked_add(1).ok_or("Switchboard revision overflow")?;
        let value = serde_json::value::to_raw_value(&Saved { revision, outlets }).map_err(|_| "Invalid wiring")?;
        let (done, result) = oneshot::channel();
        changes.send(WiringChange { value, done }).await.map_err(|_| "Session closed")?;
        result.await.map_err(|_| "Session closed")??;
        self.revision = revision;
        Ok(())
    }

    async fn handle(&mut self, changes: &mpsc::Sender<WiringChange>, update: Option<SwitchboardUpdate>) -> Result<SwitchboardState, String> {
        if let Some(update) = update {
            if update.revision != self.revision {
                return Err("The wiring changed elsewhere. Review the latest routes and try again.".into());
            }
            self.apply(changes, update.action).await?;
        }
        Ok(SwitchboardState {
            revision: self.revision,
            outlets: self.outlets.iter().map(|o| {
                o.stats.status(o.port, o.route.borrow().as_deref(), o.error.clone())
            }).collect(),
        })
    }

    async fn apply(&mut self, changes: &mpsc::Sender<WiringChange>, action: SwitchboardAction) -> Result<(), String> {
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
                let socket = self.reserve(port, target, &wires).await?;
                let wire = Wire { port: socket.local_addr().map_err(|e| e.to_string())?.port(), target };
                wires.push(wire);
                self.save(changes, wires).await?;
                let mut outlet = Outlet::new(wire);
                outlet.listen(socket, self.slots.clone()).await;
                self.outlets.push(outlet);
            }
            Rebind { port, new_port } => {
                let index = find(port)?;
                if port == new_port { return wires[index].validate(&self.trusted); }
                // Both bind and persistence must succeed before the live
                // listener changes. Retain the target, sessions and counters.
                let socket = self.reserve(Some(new_port), wires[index].target, &wires).await?;
                wires[index].port = new_port;
                self.save(changes, wires).await?;
                let outlet = &mut self.outlets[index];
                outlet.port = new_port;
                outlet.listen(socket, self.slots.clone()).await;
            }
            Release { port } => {
                let index = find(port)?;
                wires.remove(index);
                self.save(changes, wires).await?;
                let mut outlet = self.outlets.remove(index);
                if let Some(listener) = outlet.listener.take() {
                    listener.task.abort();
                    let _ = listener.task.await;
                }
            }
            Check { port } => {
                let index = find(port)?;
                wires[index].validate(&self.trusted)?;
                let current = self.outlets[index].route.borrow().clone().ok_or("No service connected.")?;
                let _ = current.dial().await;
            }
            Connect { port, .. } | Disconnect { port } => {
                let index = find(port)?;
                // Disconnect and release must remain possible even if a
                // previously saved endpoint is now reserved for the Web.
                if target.is_some() {
                    Wire { port, target }.validate(&self.trusted)?;
                }
                if wires[index].target != target {
                    wires[index].target = target;
                    self.save(changes, wires).await?;
                    let outlet = &mut self.outlets[index];
                    outlet.route.send_replace(target.map(Target::new));
                    outlet.restore(&self.trusted, &self.slots).await;
                }
            }
        }
        Ok(())
    }

    async fn reserve(&self, port: Option<u16>, target: Option<u16>, wires: &[Wire]) -> Result<TcpListener, String> {
        let mut occupied = HashSet::new();
        occupied.extend(target);
        for wire in wires {
            occupied.insert(wire.port);
            occupied.extend(wire.target);
        }
        if let Some(port) = port {
            if occupied.contains(&port) { return Err(format!("Port {port} is already an outlet or a target.")); }
            return bind(Wire { port, target }, &self.trusted).await;
        }
        if let Some(target) = target { validate_port(target, &self.trusted)?; }
        // Prefer memorable consecutive numbers. Bind directly, without a
        // separate availability probe or any change to the Web allowlist.
        let candidates = (12480..=u16::MAX).chain(1024..12480)
            .filter(|&p| !self.trusted.allows(p) && !occupied.contains(&p));
        for candidate in candidates.take(64) {
            if let Ok(socket) = bind(Wire { port: candidate, target }, &self.trusted).await { return Ok(socket); }
        }
        Err(NO_FREE_PORT.into())
    }
}

async fn bind(wire: Wire, trusted: &TrustedPorts) -> Result<TcpListener, String> {
    wire.validate(trusted)?;
    let port = wire.port;
    TcpListener::bind((Ipv4Addr::LOCALHOST, port)).await
        .map_err(|_| UNAVAILABLE.to_string())
}

#[cfg(test)]
mod tests;

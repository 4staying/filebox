//! Optional UDP ingress. No HTTP routes, bearer tokens, file access, target
//! addresses or port numbers are accepted on this socket. A one-shot sender
//! binds each offer to precisely one live forwarding lane and generation.
use super::{AppState, AgentStatus, HubMessage, TunnelStore};
use filebox_protocol::{forward_quic::{self, Connection, Endpoint}, message::QuicOffer, tunnel_resume::Repair};
use std::{collections::HashMap, io, net::SocketAddr, sync::{Arc, Mutex}, time::Duration};
use tokio::{sync::oneshot, time::{timeout, Instant}};
use uuid::Uuid;

struct Pending {
    agent: String,
    generation: u64,
    expires: Instant,
    tx: oneshot::Sender<Connection>,
}

pub(super) struct Listener {
    port: u16,
    cert: Mutex<Vec<u8>>,
    pending: Mutex<HashMap<Uuid, Pending>>,
}

impl Listener {
    pub fn disconnect(&self, agent: &str, generation: u64) {
        self.pending.lock().unwrap().retain(|_, p| p.agent != agent || p.generation != generation);
    }

    fn claim(&self, id: Uuid) -> Option<oneshot::Sender<Connection>> {
        self.pending.lock().unwrap().remove(&id)
            .filter(|p| p.expires > Instant::now() && !p.tx.is_closed()).map(|p| p.tx)
    }
}

struct Reservation(Arc<Listener>, Uuid);

impl Drop for Reservation {
    fn drop(&mut self) { self.0.pending.lock().unwrap().remove(&self.1); }
}

fn listen_addr(value: Option<&str>, tcp: SocketAddr) -> io::Result<Option<SocketAddr>> {
    let Some(value) = value.map(str::trim) else {
        return Ok(None);
    };
    if value.is_empty()
        || value.eq_ignore_ascii_case("off")
        || value.eq_ignore_ascii_case("false")
        || value == "0"
    {
        return Ok(None);
    }
    // Never broaden a loopback/private HTTP bind implicitly.
    if value.eq_ignore_ascii_case("on")
        || value.eq_ignore_ascii_case("true")
        || value == "1"
    {
        return Ok(Some(SocketAddr::new(tcp.ip(), 443)));
    }
    value.parse::<SocketAddr>().map(Some).map_err(io::Error::other)
}

pub fn start(store: &TunnelStore, tcp: SocketAddr) -> io::Result<()> {
    let value = match std::env::var("FILEBOX_QUIC_LISTEN_ADDR") {
        Ok(value) => Some(value),
        Err(std::env::VarError::NotPresent) => None,
        Err(error) => return Err(io::Error::other(error)),
    };
    let Some(addr) = listen_addr(value.as_deref(), tcp)? else {
        return Ok(());
    };
    let (config, cert) = forward_quic::identity()?;
    let endpoint = Endpoint::server(config, addr)?;
    let port = endpoint.local_addr()?.port();
    let listener = Arc::new(Listener { port, cert: Mutex::new(cert), pending: Mutex::default() });
    store.quic.set(listener.clone()).map_err(|_| io::ErrorKind::AlreadyExists)?;
    tracing::info!(%addr, port, "Forward QUIC listening");
    tokio::spawn(async move {
        let mut rotate = tokio::time::interval(Duration::from_secs(24 * 3600));
        rotate.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        rotate.tick().await;
        let mut handshakes = tokio::task::JoinSet::new();
        loop {
            tokio::select! {
                _ = rotate.tick() => match forward_quic::identity() {
                    Ok((config, cert)) => {
                        let mut current = listener.cert.lock().unwrap();
                        endpoint.set_server_config(Some(config));
                        *current = cert;
                    }
                    Err(error) => tracing::warn!(%error, "Forward QUIC identity rotation failed"),
                },
                _ = handshakes.join_next(), if !handshakes.is_empty() => {}
                incoming = endpoint.accept() => {
                    let Some(incoming) = incoming else { break; };
                    if handshakes.len() >= 64 || listener.pending.lock().unwrap().is_empty() {
                        incoming.ignore();
                        continue;
                    }
                    if !incoming.remote_address_validated() {
                        let _ = incoming.retry();
                        continue;
                    }
                    let listener = listener.clone();
                    handshakes.spawn(async move {
                        let _ = timeout(Duration::from_secs(120), async {
                            let Ok(conn) = incoming.await else { return; };
                            if let Ok(tx) = forward_quic::authenticate(&conn, |id| listener.claim(id)).await {
                                let _ = tx.send(conn);
                            }
                        }).await;
                    });
                }
            }
        }
    });
    Ok(())
}

pub(super) fn repair(
    state: &AppState, agent: &str, generation: u64, epoch: Uuid, lane: Uuid,
) -> Option<Repair<Connection>> {
    let listener = state.tunnels.quic.get()?.clone();
    let state = state.clone();
    let agent = agent.to_owned();
    Some(Arc::new(move |_| {
        let (state, listener, agent) = (state.clone(), listener.clone(), agent.clone());
        Box::pin(async move {
            let (tx, rx) = oneshot::channel();
            let ticket = Uuid::new_v4();
            let _reservation = Reservation(listener.clone(), ticket);
            let limit = {
                let inner = state.inner.read().await;
                let peer = inner.agents.get(&agent).filter(|peer| peer.forward_generation == generation
                    && peer.forward_epoch == epoch && peer.forward_instance.is_some()
                    && peer.status != AgentStatus::Offline).ok_or(())?;
                let limit = peer.link.lane_open();
                let offer = QuicOffer { port: listener.port, ticket, cert_der: listener.cert.lock().unwrap().clone() };
                {
                    let mut pending = listener.pending.lock().unwrap();
                    if pending.len() >= 4096 { return Err(()); }
                    pending.insert(ticket, Pending {
                        agent: agent.clone(), generation, expires: Instant::now() + limit, tx,
                    });
                }
                if !inner.agents.send_to_agent(&agent, HubMessage::TunnelQuic { epoch, lane, offer }) {
                    return Err(());
                }
                limit
            };
            let result = timeout(limit, rx).await.map_err(|_| ()).and_then(|r| r.map_err(|_| ()));
            tracing::debug!(%agent, generation, %lane, connected = result.is_ok(), "Forward QUIC negotiation");
            result
        })
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quic_is_disabled_unless_explicitly_enabled() {
        let tcp: SocketAddr = "127.0.0.1:3000".parse().unwrap();
        let default_udp: SocketAddr = "127.0.0.1:443".parse().unwrap();
        let custom_udp: SocketAddr = "0.0.0.0:8443".parse().unwrap();

        for disabled in [None, Some(""), Some("  "), Some("off"), Some("OFF"), Some("false"), Some("0")] {
            assert_eq!(listen_addr(disabled, tcp).unwrap(), None);
        }
        for enabled_default in [Some("on"), Some("ON"), Some("true"), Some("1"), Some(" on ")] {
            assert_eq!(listen_addr(enabled_default, tcp).unwrap(), Some(default_udp));
        }
        assert_eq!(listen_addr(Some("0.0.0.0:8443"), tcp).unwrap(), Some(custom_udp));
        assert!(listen_addr(Some("not-an-addr"), tcp).is_err());
    }

    #[tokio::test(start_paused = true)]
    async fn tickets_are_once_only_expire_and_follow_their_generation() {
        let listener = Arc::new(Listener {
            port: 443, cert: Mutex::new(Vec::new()), pending: Mutex::default(),
        });
        let issue = |generation| {
            let (tx, rx) = oneshot::channel();
            let id = Uuid::new_v4();
            listener.pending.lock().unwrap().insert(id, Pending {
                agent: "agent".into(), generation, expires: Instant::now() + Duration::from_secs(30), tx,
            });
            (id, rx)
        };
        let (old, _old_rx) = issue(1);
        let (live, _rx) = issue(2);
        listener.disconnect("agent", 1);
        assert!(listener.claim(old).is_none());
        assert!(listener.claim(live).is_some());
        assert!(listener.claim(live).is_none());
        let (expired, _rx) = issue(2);
        tokio::time::advance(Duration::from_secs(30)).await;
        assert!(listener.claim(expired).is_none());
        let (cancelled, _rx) = issue(2);
        drop(Reservation(listener.clone(), cancelled));
        assert!(listener.claim(cancelled).is_none());
        assert!(listener.pending.lock().unwrap().is_empty());
    }

    #[test]
    fn one_application_cannot_consume_other_ports_or_the_streaming_reserve() {
        let mut generation = super::super::Generation::default();
        let app = generation.application(9012);
        let slots = app.available_permits();
        assert!(slots < generation.ordinary.available_permits());
        let held = app.try_acquire_many_owned(slots as u32).unwrap();
        assert_eq!(generation.application(9012).available_permits(),0);
        assert!(generation.application(9013).try_acquire_owned().is_ok());
        drop(held);
        assert_eq!(generation.application(9012).available_permits(),slots);
    }
}

//! Only the resumable mux survives a control reconnect. Files, Sessions and
//! all other work remain tied to their original control registration.
use super::*;
use filebox_protocol::tunnel_resume::CONTROL_GRACE;
use tokio::sync::watch;
use tokio::time::Instant as Clock;
use uuid::Uuid;
use filebox_protocol::message::QuicOffer;

struct Lane {
    slots: [mpsc::Sender<String>; 2],
    quic: Option<mpsc::Sender<QuicOffer>>,
    task: tokio::task::JoinHandle<()>,
}
impl Drop for Lane {
    fn drop(&mut self) { self.task.abort(); }
}

pub(super) struct ForwardRuntime {
    pub instance: Uuid,
    pub allowed: crate::tunnel_mux::AllowedPorts,
    pub admission: Arc<Semaphore>,
    pub bandwidth: Arc<SessionBandwidth>,
    epoch: Option<Uuid>,
    suspended: watch::Sender<Option<Clock>>,
    lanes: HashMap<Uuid, Lane>,
}

impl ForwardRuntime {
    pub fn new() -> Self {
        Self {
            instance: Uuid::new_v4(), epoch: None, lanes: HashMap::new(),
            allowed: Default::default(), admission: Arc::new(Semaphore::new(256)),
            bandwidth: Arc::new(SessionBandwidth::new()), suspended: watch::channel(None).0,
        }
    }

    pub fn bind(&mut self, epoch: Uuid) {
        if self.epoch != Some(epoch) || self.suspended.borrow().is_some_and(|end| end <= Clock::now()) {
            self.lanes.clear();
        }
        self.epoch = Some(epoch);
        self.suspended.send_replace(None);
    }

    // A flapping control connection may already be backing off for minutes.
    // While a lane can still resume, preserve time for another handshake.
    pub fn reconnect_base(&self, base: u64) -> u64 {
        if let Some(end) = *self.suspended.borrow() {
            if end > Clock::now() && self.lanes.values().any(|lane| !lane.task.is_finished()) {
                return base.min((end.saturating_duration_since(Clock::now()).as_secs() / 4).clamp(1, 8));
            }
        }
        base
    }

    pub fn suspend(&self) {
        // A failed retry may not extend the original grace period.
        self.suspended.send_if_modified(|deadline| {
            if deadline.is_some() { return false; }
            *deadline = Some(Clock::now() + CONTROL_GRACE);
            true
        });
    }

    pub fn offer_quic(&self, epoch: Uuid, id: Uuid, offer: QuicOffer) {
        if self.epoch != Some(epoch) || self.suspended.borrow().is_some() { return; }
        if let Some(tx) = self.lanes.get(&id).and_then(|lane| lane.quic.as_ref()) {
            // Backpressure here must never delay the control socket. The Hub
            // retries with a fresh credential on timeout.
            let _ = tx.try_send(offer);
        }
    }

    pub fn repair(&self, epoch: Uuid, id: Uuid, slot: u8, ticket: String) -> Result<(), &'static str> {
        if self.epoch != Some(epoch) { return Err("lane_gone"); }
        if self.suspended.borrow().is_some() { return Err("busy"); }
        let tx = self.lanes.get(&id).and_then(|lane| lane.slots.get(slot as usize)).ok_or("lane_gone")?;
        tx.try_send(ticket).map_err(|error| match error {
            mpsc::error::TrySendError::Full(_) => "busy",
            mpsc::error::TrySendError::Closed(_) => "lane_gone",
        })
    }

    #[allow(clippy::too_many_arguments)]
    pub fn start(&mut self, epoch: Uuid, id: Uuid, url: String, agent: String, ticket: String,
        mirror: Option<String>, policy: crate::tunnel_mux::ForwardPolicy, link: LinkTiming,
        quic_enabled: bool) -> bool {
        self.lanes.retain(|_, lane| !lane.task.is_finished());
        if self.epoch != Some(epoch) || self.suspended.borrow().is_some()
            || self.lanes.contains_key(&id) || self.lanes.len() >= 8 {
            return false;
        }
        let (a, rx_a) = mpsc::channel(1);
        let (b, rx_b) = mpsc::channel(1);
        let mut lease = self.suspended.subscribe();
        let (quic, offers) = if quic_enabled {
            let (tx, rx) = mpsc::channel(1);
            (Some(tx), Some(rx))
        } else {
            (None, None)
        };
        let run = crate::tunnel_mux::run_lane(url, agent, ticket, mirror, true, policy,
            self.admission.clone(), self.bandwidth.clone(), link, Some(crate::tunnel_mux::Recovery {
                slots: [rx_a, rx_b], lease: lease.clone(), offers,
            }));
        let task = tokio::spawn(async move {
            tokio::pin!(run);
            loop {
                let deadline = *lease.borrow_and_update();
                tokio::select! {
                    result = &mut run => {
                        tracing::debug!(?result, "Resumable forward lane ended");
                        break;
                    }
                    changed = lease.changed() => if changed.is_err() { break; },
                    _ = async { if let Some(end) = deadline { tokio::time::sleep_until(end).await } },
                        if deadline.is_some() => {
                            // Resume can win before the timer fires but be
                            // observed in the same poll as the expired timer.
                            if *lease.borrow() == deadline { break; }
                        }
                }
            }
        });
        self.lanes.insert(id, Lane { slots: [a,b], quic, task });
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test(start_paused = true)]
    async fn only_a_live_lease_can_accept_repairs_and_failed_retries_cannot_renew_it() {
        let mut runtime = ForwardRuntime::new();
        let epoch = Uuid::new_v4();
        let id = Uuid::new_v4();
        runtime.bind(epoch);
        let (a,mut rx) = mpsc::channel(1);
        let (b,_other) = mpsc::channel(1);
        let (quic, mut offers) = mpsc::channel(1);
        runtime.lanes.insert(id,Lane { slots: [a,b], quic: Some(quic), task: tokio::spawn(std::future::pending()) });
        let offer = QuicOffer { ticket: Uuid::new_v4(), port: 443, cert_der: vec![1] };
        runtime.offer_quic(Uuid::new_v4(), id, offer.clone());
        runtime.offer_quic(epoch, Uuid::new_v4(), offer.clone());
        assert!(offers.try_recv().is_err());
        runtime.offer_quic(epoch, id, offer.clone());
        assert_eq!(offers.try_recv().unwrap().ticket, offer.ticket);
        assert_eq!(runtime.repair(Uuid::new_v4(),id,0,"wrong".into()),Err("lane_gone"));
        assert_eq!(runtime.repair(epoch,id,2,"invalid".into()),Err("lane_gone"));
        runtime.repair(epoch,id,0,"first".into()).unwrap();
        assert_eq!(runtime.repair(epoch,id,0,"full".into()),Err("busy"));
        assert_eq!(rx.recv().await.unwrap(),"first");
        assert_eq!(runtime.reconnect_base(300),300);
        runtime.suspend();
        assert_eq!(runtime.reconnect_base(300),8);
        runtime.offer_quic(epoch, id, offer);
        assert!(offers.try_recv().is_err());
        assert_eq!(runtime.repair(epoch,id,0,"suspended".into()),Err("busy"));
        tokio::time::advance(CONTROL_GRACE - Duration::from_secs(1)).await;
        assert_eq!(runtime.reconnect_base(300),1);
        runtime.bind(epoch);
        runtime.repair(epoch,id,0,"resumed".into()).unwrap();
        assert_eq!(rx.recv().await.unwrap(),"resumed");
        runtime.suspend();
        tokio::time::advance(CONTROL_GRACE / 2).await;
        runtime.suspend();
        tokio::time::advance(CONTROL_GRACE / 2).await;
        runtime.bind(epoch);
        assert_eq!(runtime.repair(epoch,id,0,"expired".into()),Err("lane_gone"));
        assert!(rx.recv().await.is_none());
        assert_eq!(runtime.reconnect_base(300),300);
    }
}

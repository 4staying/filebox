//! Only the resumable mux survives a control reconnect. Files, Sessions and
//! all other work remain tied to their original control registration.
use super::*;
use filebox_protocol::tunnel_resume::CONTROL_GRACE;
use tokio::sync::watch;
use tokio::time::Instant as Clock;
use uuid::Uuid;

struct Lane {
    slots: [mpsc::Sender<String>; 2],
    task: tokio::task::JoinHandle<()>,
}
impl Drop for Lane {
    fn drop(&mut self) { self.task.abort(); }
}

pub(super) struct ForwardRuntime {
    pub instance: Uuid,
    pub allowed: Arc<std::sync::RwLock<std::collections::HashSet<u16>>>,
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

    pub fn suspend(&self) {
        // A failed retry may not extend the original grace period.
        self.suspended.send_if_modified(|deadline| {
            if deadline.is_some() { return false; }
            *deadline = Some(Clock::now() + CONTROL_GRACE);
            true
        });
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
        mirror: Option<String>, policy: crate::tunnel_mux::ForwardPolicy, link: LinkTiming) -> bool {
        self.lanes.retain(|_, lane| !lane.task.is_finished());
        if self.epoch != Some(epoch) || self.suspended.borrow().is_some()
            || self.lanes.contains_key(&id) || self.lanes.len() >= 8 {
            return false;
        }
        let (a, rx_a) = mpsc::channel(1);
        let (b, rx_b) = mpsc::channel(1);
        let mut lease = self.suspended.subscribe();
        let run = crate::tunnel_mux::run_lane(url, agent, ticket, mirror, true, policy,
            self.admission.clone(), self.bandwidth.clone(), link, Some(([rx_a, rx_b], lease.clone())));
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
                        if deadline.is_some() => break,
                }
            }
        });
        self.lanes.insert(id, Lane { slots: [a,b], task });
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
        runtime.lanes.insert(id,Lane { slots: [a,b],task: tokio::spawn(std::future::pending()) });
        assert_eq!(runtime.repair(Uuid::new_v4(),id,0,"wrong".into()),Err("lane_gone"));
        assert_eq!(runtime.repair(epoch,id,2,"invalid".into()),Err("lane_gone"));
        runtime.repair(epoch,id,0,"first".into()).unwrap();
        assert_eq!(runtime.repair(epoch,id,0,"full".into()),Err("busy"));
        assert_eq!(rx.recv().await.unwrap(),"first");
        runtime.suspend();
        assert_eq!(runtime.repair(epoch,id,0,"suspended".into()),Err("busy"));
        tokio::time::advance(CONTROL_GRACE - Duration::from_secs(1)).await;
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
    }
}

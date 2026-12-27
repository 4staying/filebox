//! Agent-local routing. Only control messages and counters cross the Hub.
//! There is deliberately no host, bind address, or tunnel ticket on this wire.
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SwitchboardUpdate {
    pub revision: u64,
    pub action: SwitchboardAction,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum SwitchboardAction {
    Reserve { port: Option<u16>, target: Option<u16> },
    Rebind { port: u16, new_port: u16 },
    Connect { port: u16, target: u16 },
    Disconnect { port: u16 },
    Release { port: u16 },
    Check { port: u16 },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SwitchboardState {
    pub revision: u64,
    pub outlets: Vec<OutletStatus>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OutletStatus {
    pub port: u16,
    pub target: Option<u16>,
    pub listen_error: Option<String>,
    pub reachable: Option<bool>,
    pub active: u64,
    pub previous: u64,
    pub total: u64,
    pub failed: u64,
    pub bytes_up: u64,
    pub bytes_down: u64,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_ports_only_and_rejects_extra_routing_fields() {
        for json in [
            r#"{"kind":"connect","port":12480,"target":"example.org:80"}"#,
            r#"{"kind":"connect","port":12480,"target":80,"host":"example.org"}"#,
            r#"{"kind":"reserve","port":12480,"bind":"0.0.0.0"}"#,
            r#"{"kind":"reserve","port":65536}"#,
            r#"{"kind":"check","port":123,"target":456}"#,
        ] {
            assert!(serde_json::from_str::<SwitchboardAction>(json).is_err(), "{json}");
        }
        let wire = r#"{"kind":"reserve"}"#;
        assert!(matches!(serde_json::from_str(wire), Ok(SwitchboardAction::Reserve { port: None, target: None })));
    }
}

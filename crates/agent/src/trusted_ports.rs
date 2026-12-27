#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TrustedPorts {
    #[cfg(test)]
    All,
    Ranges(Vec<(u16, u16)>),
}

impl Default for TrustedPorts {
    fn default() -> Self { Self::Ranges(Vec::new()) }
}

impl TrustedPorts {
    pub fn parse(value: &str) -> Result<Self, String> {
        let value = value.trim();
        if value.is_empty() { return Ok(Self::default()); }
        const FULL_ACCESS: &str = "Allowing every Web port is forbidden. List only the ports you need or leave the list empty.";
        if value.eq_ignore_ascii_case("all") { return Err(FULL_ACCESS.into()); }
        let port = |text: &str| -> Result<u16, String> {
            let text = text.trim();
            if text.is_empty() || !text.bytes().all(|byte| byte.is_ascii_digit()) {
                return Err("expected ports 1-65535 or inclusive ranges such as 9000-9010".into());
            }
            text.parse::<u16>().ok().filter(|port| *port != 0)
                .ok_or_else(|| "ports must be between 1 and 65535".into())
        };
        let mut ranges = Vec::new();
        for item in value.split(',') {
            let (lo, hi) = match item.split_once('-') {
                Some((lo, hi)) => (port(lo)?, port(hi)?),
                None => { let value = port(item)?; (value, value) }
            };
            if lo > hi { return Err("range start must not exceed range end".into()); }
            ranges.push((lo, hi));
        }
        // Reject unions covering every port, including unordered or overlapping ranges.
        let mut ordered = ranges.clone();
        ordered.sort_unstable();
        let mut end = 0u16;
        for (lo, hi) in ordered {
            if lo > end.saturating_add(1) { break; }
            end = end.max(hi);
        }
        if end == u16::MAX { return Err(FULL_ACCESS.into()); }
        Ok(Self::Ranges(ranges))
    }

    pub fn allows(&self, port: u16) -> bool {
        port != 0 && match self {
            #[cfg(test)]
            Self::All => true,
            Self::Ranges(ranges) => ranges.iter().any(|(lo, hi)| (*lo..=*hi).contains(&port)),
        }
    }

    pub fn rejection(port: u16) -> String {
        format!("Port {port} is not trusted by this agent; add it to the agent's trusted_ports (agent.toml / FILEBOX_AGENT_TRUSTED_PORTS).")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_lists_ranges_and_empty_without_accepting_invalid_ports() {
        let policy = TrustedPorts::parse("3080, 8888, 9000 - 9010,1,65535").unwrap();
        assert_eq!(policy, TrustedPorts::Ranges(vec![
            (3080, 3080), (8888, 8888), (9000, 9010), (1, 1), (65535, 65535),
        ]));
        for port in [1, 3080, 8888, 9000, 9005, 9010, 65535] { assert!(policy.allows(port)); }
        for port in [0, 3079, 8999, 9011] { assert!(!policy.allows(port)); }
        for value in ["", "  "] { assert_eq!(TrustedPorts::parse(value).unwrap(), TrustedPorts::default()); }
        assert!(!TrustedPorts::default().allows(3080));
        for value in ["0", "65536", "-1", "+80", "1.5", "80,", ",80", "80,,81", "all,80", "abc", "80-79", "1-2-3", "1-", "1 2"] {
            assert!(TrustedPorts::parse(value).is_err(), "{value}");
        }
    }

    #[test]
    fn rejects_every_spelling_of_full_coverage_but_preserves_gaps() {
        for value in [
            "all", " ALL ", "All", "1-65535", "00001 - 065535",
            "2-65534,1,65535", "32000-65535,1-32100,65535",
            "65535,1-5,7-65534,6", "1-65535,1-65535",
        ] {
            assert!(TrustedPorts::parse(value).unwrap_err().contains("forbidden"), "{value}");
        }
        for gap in [1u16, 1024, 32768, 65535] {
            let ranges = match gap {
                1 => "2-65535".to_string(),
                65535 => "1-65534".to_string(),
                _ => format!("{}-65535,1-{},65535,1", gap + 1, gap - 1),
            };
            let policy = TrustedPorts::parse(&ranges).unwrap();
            for port in 0..=u16::MAX {
                assert_eq!(policy.allows(port), port != 0 && port != gap, "port {port}, gap {gap}");
            }
        }
    }
}

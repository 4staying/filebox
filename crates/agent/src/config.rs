use std::path::PathBuf;

use filebox_protocol::link::DEFAULT_SSH_TUNNEL_PORT;
use filebox_updater::{
    ensure_output_available, prompt_line, prompt_nonempty_secret, prompt_yes_no, write_private_file,
};

const DEFAULT_CONFIG_PATH: &str = "agent.toml";

/// Accepts `false`, `true` (uses `DEFAULT_SSH_TUNNEL_PORT`), or an explicit
/// remote loopback port (`1..=65535`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum SshTunnelSetting {
    Disabled,
    EnabledDefault,
    Port(u16),
}

impl SshTunnelSetting {
    fn enabled_port(self) -> Option<u16> {
        match self {
            Self::Disabled => None,
            Self::EnabledDefault => Some(DEFAULT_SSH_TUNNEL_PORT),
            Self::Port(port) => Some(port),
        }
    }
}

impl serde::Serialize for SshTunnelSetting {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        match self {
            Self::Disabled => serializer.serialize_bool(false),
            Self::EnabledDefault => serializer.serialize_bool(true),
            Self::Port(port) => serializer.serialize_u16(*port),
        }
    }
}

impl<'de> serde::Deserialize<'de> for SshTunnelSetting {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        struct Visitor;
        impl<'de> serde::de::Visitor<'de> for Visitor {
            type Value = SshTunnelSetting;

            fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.write_str("a boolean (true/false) or a port integer in 1..=65535")
            }

            fn visit_bool<E: serde::de::Error>(self, value: bool) -> Result<Self::Value, E> {
                Ok(if value {
                    SshTunnelSetting::EnabledDefault
                } else {
                    SshTunnelSetting::Disabled
                })
            }

            fn visit_u64<E: serde::de::Error>(self, value: u64) -> Result<Self::Value, E> {
                let port = u16::try_from(value)
                    .ok()
                    .filter(|&p| p > 0)
                    .ok_or_else(|| E::custom(format!("ssh_tunnel port must be in 1..=65535, got {value}")))?;
                Ok(SshTunnelSetting::Port(port))
            }

            fn visit_i64<E: serde::de::Error>(self, value: i64) -> Result<Self::Value, E> {
                let port = u16::try_from(value)
                    .ok()
                    .filter(|&p| p > 0)
                    .ok_or_else(|| E::custom(format!("ssh_tunnel port must be in 1..=65535, got {value}")))?;
                Ok(SshTunnelSetting::Port(port))
            }
        }
        deserializer.deserialize_any(Visitor)
    }
}

#[derive(Debug, serde::Deserialize, serde::Serialize)]
struct TomlConfig {
    port_forward: Option<bool>,
    trusted_ports: Option<String>,
    hub: Option<String>,
    /// Connect via Hub's SSH reverse tunnel without writing `ws://` or
    /// `127.0.0.1`: `true` uses `DEFAULT_SSH_TUNNEL_PORT` (18983), or specify
    /// a custom port integer when overriding the default.
    ssh_tunnel: Option<SshTunnelSetting>,
    /// Legacy alias for `ssh_tunnel = <port>`.
    ssh_tunnel_port: Option<u16>,
    token: Option<String>,
    name: Option<String>,
    data_dir: Option<String>,
    /// Base directory for the temp-upload folder (defaults to
    /// `<data_dir>/temp`). Env `FILEBOX_AGENT_TEMP_DIR` wins over this value.
    temp_dir: Option<String>,
    /// Name of the upload folder inside `temp_dir`
    /// (default `agent-temp-copied-file`). Env `FILEBOX_AGENT_TEMP_UPLOAD_NAME`
    /// wins over this value.
    temp_upload_name: Option<String>,
}

pub struct AgentConfig {
    pub port_forward: bool,
    pub trusted_ports: crate::trusted_ports::TrustedPorts,
    pub hub_url: String,
    pub token: String,
    pub agent_name: String,
    pub data_dir: PathBuf,
    pub temp_dir: Option<String>,
    pub temp_upload_name: Option<String>,
}

impl AgentConfig {
    pub fn load() -> Self {
        let config_path = std::env::var("FILEBOX_AGENT_CONFIG")
            .unwrap_or_else(|_| "./agent.toml".to_string());

        let path = PathBuf::from(&config_path);
        protect_config(&path);
        let toml_config = if path.exists() {
            let contents = std::fs::read_to_string(&path)
                .unwrap_or_else(|e| panic!("Failed to read agent config '{}': {}", config_path, e));
            toml::from_str::<TomlConfig>(&contents)
                .unwrap_or_else(|e| panic!("Failed to parse agent config '{}': {}", config_path, e))
        } else {
            tracing::warn!(
                "Agent config file not found at '{}'. Run `agent --init-config` to create it.",
                config_path
            );
            TomlConfig {
                port_forward: None,
                trusted_ports: None,
                hub: None,
                ssh_tunnel: None,
                ssh_tunnel_port: None,
                token: None,
                name: None,
                data_dir: None,
                temp_dir: None,
                temp_upload_name: None,
            }
        };

        // TOML values can be overridden by env vars.
        // FILEBOX_AGENT_HUB is the documented name; FILEBOX_HUB_URL kept as a legacy alias.
        let env_ssh_tunnel = std::env::var("FILEBOX_AGENT_SSH_TUNNEL")
            .ok()
            .filter(|v| !v.trim().is_empty())
            .and_then(|v| {
                parse_ssh_tunnel_env(&v)
                    .unwrap_or_else(|error| {
                        eprintln!("[agent] FATAL: invalid FILEBOX_AGENT_SSH_TUNNEL: {error}");
                        std::process::exit(1);
                    })
                    .enabled_port()
            });
        let env_ssh_port = env_ssh_tunnel.or_else(|| {
            std::env::var("FILEBOX_AGENT_SSH_TUNNEL_PORT")
                .ok()
                .filter(|v| !v.trim().is_empty())
                .map(|v| {
                    parse_ssh_tunnel_port(&v).unwrap_or_else(|error| {
                        eprintln!("[agent] FATAL: invalid FILEBOX_AGENT_SSH_TUNNEL_PORT: {error}");
                        std::process::exit(1);
                    })
                })
        });
        let env_hub = std::env::var("FILEBOX_AGENT_HUB")
            .ok()
            .or_else(|| std::env::var("FILEBOX_HUB_URL").ok());
        let toml_ssh_port = toml_config
            .ssh_tunnel
            .and_then(SshTunnelSetting::enabled_port)
            .or_else(|| {
                toml_config.ssh_tunnel_port.map(|port| {
                    if port == 0 {
                        eprintln!("[agent] FATAL: invalid ssh_tunnel_port in agent.toml: port must be 1..=65535");
                        std::process::exit(1);
                    }
                    port
                })
            });

        let (hub_url, ssh_tunnel_port) =
            resolve_hub_url(env_ssh_port, env_hub, toml_ssh_port, toml_config.hub)
                .unwrap_or_else(|| {
                    eprintln!("[agent] FATAL: no hub URL or ssh_tunnel configured.");
                    eprintln!("[agent] Set 'hub = \"https://...\"' or 'ssh_tunnel = true' in agent.toml.");
                    std::process::exit(1);
                });
        if let Some(port) = ssh_tunnel_port {
            eprintln!("[agent] connecting via Hub SSH reverse tunnel (port {port})");
        }

        let token = std::env::var("FILEBOX_AGENT_TOKEN")
            .ok()
            .or(toml_config.token)
            .unwrap_or_else(|| {
                eprintln!("[agent] FATAL: no agent token configured.");
                eprintln!("[agent] Set 'token' in agent.toml or FILEBOX_AGENT_TOKEN env var.");
                std::process::exit(1);
            });

        let agent_name = std::env::var("FILEBOX_AGENT_NAME")
            .ok()
            .or(toml_config.name)
            .unwrap_or_else(|| "default-agent".to_string());

        let data_dir = std::env::var("FILEBOX_AGENT_DATA_DIR")
            .ok()
            .or(toml_config.data_dir)
            .map(PathBuf::from)
            .unwrap_or_else(|| {
                dirs::data_local_dir()
                    .unwrap_or_else(|| PathBuf::from("."))
                    .join("filebox")
            });

        enforce_secure_hub_url(&hub_url);

        let trusted_ports = trusted_ports_from_options(std::env::var("FILEBOX_AGENT_TRUSTED_PORTS").ok().as_deref(), toml_config.trusted_ports.as_deref())
            .unwrap_or_else(|error| panic!("Invalid trusted_ports / FILEBOX_AGENT_TRUSTED_PORTS: {error}"));

        Self {
            trusted_ports,
            port_forward: std::env::var("FILEBOX_AGENT_PORT_FORWARD")
                .map(|value| !matches!(value.to_ascii_lowercase().as_str(), "off" | "false" | "0"))
                .unwrap_or(toml_config.port_forward.unwrap_or(true)),
            hub_url,
            token,
            agent_name,
            data_dir,
            temp_dir: toml_config.temp_dir,
            temp_upload_name: toml_config.temp_upload_name,
        }
    }
}

fn parse_ssh_tunnel_env(raw: &str) -> Result<SshTunnelSetting, String> {
    let value = raw.trim();
    if value.eq_ignore_ascii_case("true")
        || value.eq_ignore_ascii_case("on")
    {
        return Ok(SshTunnelSetting::EnabledDefault);
    }
    if value.eq_ignore_ascii_case("false")
        || value.eq_ignore_ascii_case("off")
        || value == "0"
    {
        return Ok(SshTunnelSetting::Disabled);
    }
    if value == "1" {
        return Ok(SshTunnelSetting::EnabledDefault);
    }
    parse_ssh_tunnel_port(value).map(SshTunnelSetting::Port)
}

fn parse_ssh_tunnel_port(raw: &str) -> Result<u16, String> {
    let port = raw
        .trim()
        .parse::<u16>()
        .map_err(|_| format!("expected a port in 1..=65535, got '{raw}'"))?;
    if port == 0 {
        return Err("port must be in 1..=65535".to_string());
    }
    Ok(port)
}

fn resolve_hub_url(
    env_ssh_port: Option<u16>,
    env_hub: Option<String>,
    toml_ssh_port: Option<u16>,
    toml_hub: Option<String>,
) -> Option<(String, Option<u16>)> {
    if let Some(port) = env_ssh_port {
        return Some((format!("ws://127.0.0.1:{port}"), Some(port)));
    }
    if let Some(url) = env_hub {
        return Some((url, None));
    }
    if let Some(port) = toml_ssh_port {
        return Some((format!("ws://127.0.0.1:{port}"), Some(port)));
    }
    toml_hub.map(|url| (url, None))
}

fn trusted_ports_from_options(env: Option<&str>, file: Option<&str>) -> Result<crate::trusted_ports::TrustedPorts, String> {
    crate::trusted_ports::TrustedPorts::parse(env.or(file).unwrap_or_default())
}

pub fn init_interactive(request: filebox_updater::ConfigInitRequest) -> Result<(), String> {
    let output = request
        .output
        .unwrap_or_else(|| PathBuf::from(DEFAULT_CONFIG_PATH));
    ensure_output_available(&output, request.force)?;

    eprintln!("Filebox Agent configuration");
    eprintln!();

    let mode = loop {
        let value = prompt_line("Connection mode (direct/ssh)", Some("direct"))?;
        match value.trim().to_ascii_lowercase().as_str() {
            "direct" => break false,
            "ssh" => break true,
            _ => eprintln!("Enter 'direct' or 'ssh'."),
        }
    };

    let (hub_url, ssh_tunnel, insecure) = if mode {
        let default_port = DEFAULT_SSH_TUNNEL_PORT.to_string();
        let port = loop {
            let value = prompt_line("SSH tunnel port", Some(&default_port))?;
            match parse_ssh_tunnel_port(&value) {
                Ok(port) => break port,
                Err(error) => eprintln!("{error}"),
            }
        };
        let setting = if port == DEFAULT_SSH_TUNNEL_PORT {
            SshTunnelSetting::EnabledDefault
        } else {
            SshTunnelSetting::Port(port)
        };
        (None, Some(setting), false)
    } else {
        let (url, insecure) = loop {
            let value = prompt_line("Hub URL", Some("https://hub.example.com"))?;
            if is_secure_hub_url(&value) || is_loopback_hub_url(&value) {
                break (value.trim_end_matches('/').to_string(), false);
            }
            let lower = value.trim_start().to_ascii_lowercase();
            if lower.starts_with("http://") || lower.starts_with("ws://") {
                if prompt_yes_no("Use plaintext for local development", false)? {
                    break (value.trim_end_matches('/').to_string(), true);
                }
            } else {
                eprintln!("URL must start with https:// or wss://.");
            }
        };
        (Some(url), None, insecure)
    };

    let token = prompt_nonempty_secret("Agent token")?;
    let default_name = std::env::var("HOSTNAME")
        .ok()
        .filter(|value| !value.trim().is_empty())
        .or_else(|| std::env::var("COMPUTERNAME").ok())
        .unwrap_or_else(|| "default-agent".to_string());
    let name = prompt_line("Agent name", Some(&default_name))?;
    let default_data_dir = dirs::data_local_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("filebox");
    let data_dir_input = prompt_line(
        "Data directory",
        Some(default_data_dir.to_string_lossy().as_ref()),
    )?;
    let data_dir = expand_home(&data_dir_input);

    let config = TomlConfig {
        port_forward: None,
        trusted_ports: None,
        hub: hub_url,
        ssh_tunnel,
        ssh_tunnel_port: None,
        token: Some(token),
        name: Some(name),
        data_dir: Some(data_dir.to_string_lossy().into_owned()),
        temp_dir: None,
        temp_upload_name: None,
    };
    let mut contents = toml::to_string_pretty(&config)
        .map_err(|error| format!("failed to serialize agent config: {error}"))?;
    if insecure {
        contents = format!(
            "# WARNING: start with FILEBOX_ALLOW_INSECURE_HUB=1 for this plaintext URL.\n{contents}"
        );
    }
    write_private_file(&output, contents.as_bytes(), request.force)?;

    eprintln!();
    eprintln!("Created {}", output.display());
    if insecure {
        eprintln!("Plaintext URL selected; start with FILEBOX_ALLOW_INSECURE_HUB=1.");
    }
    Ok(())
}

fn expand_home(value: &str) -> PathBuf {
    if value == "~" {
        return dirs::home_dir().unwrap_or_else(|| PathBuf::from(value));
    }
    if let Some(rest) = value.strip_prefix("~/") {
        if let Some(home) = dirs::home_dir() {
            return home.join(rest);
        }
    }
    PathBuf::from(value)
}

fn enforce_secure_hub_url(hub_url: &str) {
    if is_secure_hub_url(hub_url) || is_loopback_hub_url(hub_url) {
        return;
    }

    if allow_insecure_hub() {
        eprintln!(
            "[agent] WARNING: connecting to hub over plaintext (FILEBOX_ALLOW_INSECURE_HUB=1)"
        );
        return;
    }

    eprintln!(
        "[agent] FATAL: hub URL must use https:// or wss:// (or loopback ws://127.0.0.1 / ws://[::1]). Got: {}",
        hub_url
    );
    eprintln!("[agent] Set FILEBOX_ALLOW_INSECURE_HUB=1 to override for non-loopback development only.");
    std::process::exit(1);
}

fn is_secure_hub_url(hub_url: &str) -> bool {
    let url = hub_url.trim_start().to_ascii_lowercase();
    url.starts_with("https://") || url.starts_with("wss://")
}

/// Returns true only for plaintext `http://` or `ws://` URLs targeting literal
/// loopback IPs (`127.0.0.1` or `[::1]`). Literal loopback traffic never leaves
/// the host, so it is safe for SSH reverse tunnels and local dev without
/// `FILEBOX_ALLOW_INSECURE_HUB=1`.
fn is_loopback_hub_url(hub_url: &str) -> bool {
    let trimmed = hub_url.trim();
    let lower = trimmed.to_ascii_lowercase();
    let rest = if let Some(after) = lower.strip_prefix("ws://") {
        after
    } else if let Some(after) = lower.strip_prefix("http://") {
        after
    } else {
        return false;
    };
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    if authority.is_empty() || authority.contains('@') {
        return false;
    }
    let port_part = if let Some(after_host) = authority.strip_prefix("[::1]") {
        if after_host.is_empty() {
            return true;
        }
        after_host.strip_prefix(':')
    } else if let Some(after_host) = authority.strip_prefix("127.0.0.1") {
        if after_host.is_empty() {
            return true;
        }
        after_host.strip_prefix(':')
    } else {
        return false;
    };
    port_part.is_some_and(|port| parse_ssh_tunnel_port(port).is_ok())
}

fn allow_insecure_hub() -> bool {
    std::env::var("FILEBOX_ALLOW_INSECURE_HUB")
        .map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
        .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::{
        is_loopback_hub_url, is_secure_hub_url, parse_ssh_tunnel_env, parse_ssh_tunnel_port,
        resolve_hub_url, SshTunnelSetting, TomlConfig, DEFAULT_SSH_TUNNEL_PORT,
    };

    #[test]
    fn trusted_ports_toml_and_environment_precedence() {
        for value in ["3080,8888", "9000-9010", "", " "] {
            let config: TomlConfig = toml::from_str(&format!("trusted_ports = {value:?}")).unwrap();
            assert_eq!(super::trusted_ports_from_options(None, config.trusted_ports.as_deref()).unwrap(), crate::trusted_ports::TrustedPorts::parse(value).unwrap());
        }
        assert_eq!(super::trusted_ports_from_options(None, None).unwrap(), Default::default());
        for value in [" ALL ", "1-65535", "100-65535,1-99"] {
            let config: TomlConfig = toml::from_str(&format!("trusted_ports = {value:?}")).unwrap();
            assert!(super::trusted_ports_from_options(None, config.trusted_ports.as_deref()).is_err());
            assert!(super::trusted_ports_from_options(Some(value), Some("3080")).is_err());
        }
        assert_eq!(super::trusted_ports_from_options(Some(""), Some("all")).unwrap(), Default::default());
        let policy = super::trusted_ports_from_options(Some("3080"), Some("8888")).unwrap();
        assert!(policy.allows(3080));
        assert!(!policy.allows(8888));
        assert!(super::trusted_ports_from_options(Some("bad"), Some("all")).is_err());
        assert!(super::trusted_ports_from_options(None, Some("9010-9000")).unwrap_err().contains("range start"));
        assert!(super::trusted_ports_from_options(Some("3080"), Some("bad")).unwrap().allows(3080));
        assert!(toml::from_str::<TomlConfig>("trusted_ports = 3080").is_err());
    }

    #[test]
    fn legacy_terminal_setting_is_ignored_and_not_serialized() {
        let config: TomlConfig = toml::from_str(r#"
            hub = "https://hub.example.com"
            token = "test-token"
            name = "existing-agent"
            data_dir = "/var/lib/filebox"
            terminal_totp_secret = "obsolete-value"
        "#).unwrap();
        assert_eq!(config.name.as_deref(), Some("existing-agent"));
        assert_eq!(config.data_dir.as_deref(), Some("/var/lib/filebox"));
        assert!(!toml::to_string(&config).unwrap().contains("terminal"));
    }

    #[test]
    fn secure_hub_url_accepts_https_and_wss() {
        assert!(is_secure_hub_url("https://hub.example.com"));
        assert!(is_secure_hub_url("wss://hub.example.com/ws/agent"));
        assert!(is_secure_hub_url(" HTTPS://hub.example.com"));
    }

    #[test]
    fn secure_hub_url_rejects_plaintext_and_missing_scheme() {
        assert!(!is_secure_hub_url("http://hub.example.com"));
        assert!(!is_secure_hub_url("ws://hub.example.com"));
        assert!(!is_secure_hub_url("hub.example.com:3000"));
    }

    #[test]
    fn generated_toml_round_trips_all_fields() {
        let config = TomlConfig {
            port_forward: None,
            trusted_ports: None,
            hub: Some("https://hub.example.com".to_string()),
            ssh_tunnel: Some(SshTunnelSetting::EnabledDefault),
            ssh_tunnel_port: None,
            token: Some("secret-token".to_string()),
            name: Some("Lab Server".to_string()),
            data_dir: Some("/var/lib/filebox".to_string()),
            temp_dir: Some("/var/tmp/filebox".to_string()),
            temp_upload_name: Some("dropbox".to_string()),

        };
        let contents = toml::to_string_pretty(&config).unwrap();
        assert!(contents.contains("ssh_tunnel = true"));
        let reparsed: TomlConfig = toml::from_str(&contents).unwrap();
        assert_eq!(reparsed.hub.as_deref(), Some("https://hub.example.com"));
        assert_eq!(reparsed.ssh_tunnel, Some(SshTunnelSetting::EnabledDefault));
        assert_eq!(reparsed.token.as_deref(), Some("secret-token"));
        assert_eq!(reparsed.name.as_deref(), Some("Lab Server"));
        assert_eq!(reparsed.data_dir.as_deref(), Some("/var/lib/filebox"));
        assert_eq!(reparsed.temp_dir.as_deref(), Some("/var/tmp/filebox"));
        assert_eq!(reparsed.temp_upload_name.as_deref(), Some("dropbox"));
    }

    #[test]
    fn ssh_tunnel_setting_supports_bool_and_custom_port() {
        let enabled: TomlConfig = toml::from_str("ssh_tunnel = true").unwrap();
        assert_eq!(
            enabled.ssh_tunnel.and_then(SshTunnelSetting::enabled_port),
            Some(DEFAULT_SSH_TUNNEL_PORT)
        );
        let disabled: TomlConfig = toml::from_str("ssh_tunnel = false").unwrap();
        assert_eq!(
            disabled.ssh_tunnel.and_then(SshTunnelSetting::enabled_port),
            None
        );
        let custom: TomlConfig = toml::from_str("ssh_tunnel = 28983").unwrap();
        assert_eq!(
            custom.ssh_tunnel.and_then(SshTunnelSetting::enabled_port),
            Some(28983)
        );
        assert!(toml::from_str::<TomlConfig>("ssh_tunnel = 0").is_err());
        assert!(toml::from_str::<TomlConfig>("ssh_tunnel = 70000").is_err());
        assert!(toml::from_str::<TomlConfig>("ssh_tunnel = \"yes\"").is_err());

        assert_eq!(
            parse_ssh_tunnel_env("true").unwrap().enabled_port(),
            Some(DEFAULT_SSH_TUNNEL_PORT)
        );
        assert_eq!(parse_ssh_tunnel_env("on").unwrap().enabled_port(), Some(DEFAULT_SSH_TUNNEL_PORT));
        assert_eq!(parse_ssh_tunnel_env("off").unwrap().enabled_port(), None);
        assert_eq!(parse_ssh_tunnel_env("28983").unwrap().enabled_port(), Some(28983));
        assert!(parse_ssh_tunnel_env("70000").is_err());
    }

    #[test]
    fn loopback_hub_url_accepts_only_literal_loopback_hosts() {
        for ok in [
            "ws://127.0.0.1:8983",
            "http://127.0.0.1:8983/ws/agent",
            "WS://127.0.0.1",
            "ws://[::1]:8983",
            "http://[::1]:3000?a=1",
            "http://[::1]",
        ] {
            assert!(is_loopback_hub_url(ok), "expected loopback URL '{ok}' to be accepted");
        }
        for bad in [
            "ws://hub.example.com",
            "http://10.0.0.1:8983",
            "ws://127.0.0.2:8983",
            "ws://127.0.0.1.evil.com:8983",
            "ws://127.0.0.1@evil.com:8983",
            "ws://localhost:8983",
            "ws://127.0.0.1:0",
            "ws://127.0.0.1:",
            "ws://127.0.0.1:abc",
            "wss://127.0.0.1:8983",
            "127.0.0.1:8983",
        ] {
            assert!(!is_loopback_hub_url(bad), "expected '{bad}' to be rejected");
        }
    }

    #[test]
    fn resolve_hub_url_prefers_ssh_tunnel_port_over_same_source_hub() {
        assert_eq!(
            resolve_hub_url(
                Some(9000),
                Some("https://env.example.com".into()),
                Some(8983),
                Some("https://toml.example.com".into()),
            ),
            Some(("ws://127.0.0.1:9000".into(), Some(9000)))
        );
        assert_eq!(
            resolve_hub_url(
                None,
                Some("https://env.example.com".into()),
                Some(8983),
                Some("https://toml.example.com".into()),
            ),
            Some(("https://env.example.com".into(), None))
        );
        assert_eq!(
            resolve_hub_url(
                None,
                None,
                Some(8983),
                Some("https://toml.example.com".into()),
            ),
            Some(("ws://127.0.0.1:8983".into(), Some(8983)))
        );
        assert_eq!(
            resolve_hub_url(None, None, None, Some("https://toml.example.com".into())),
            Some(("https://toml.example.com".into(), None))
        );
        assert_eq!(resolve_hub_url(None, None, None, None), None);
    }

    #[test]
    fn parse_ssh_tunnel_port_rejects_zero_and_invalid_values() {
        assert_eq!(parse_ssh_tunnel_port("8983").unwrap(), 8983);
        assert_eq!(parse_ssh_tunnel_port(" 443 ").unwrap(), 443);
        assert!(parse_ssh_tunnel_port("0").is_err());
        assert!(parse_ssh_tunnel_port("70000").is_err());
        assert!(parse_ssh_tunnel_port("abc").is_err());
    }
}


struct PrivateConfig {
    path: PathBuf,
    #[cfg(unix)]
    file: Option<std::fs::File>,
}
static PRIVATE_CONFIG: std::sync::OnceLock<PrivateConfig> = std::sync::OnceLock::new();
fn protect_config(path: &std::path::Path) {
    let path = path.canonicalize().unwrap_or_else(|_| std::env::current_dir().unwrap_or_default().join(path));
    #[cfg(unix)]
    // Pin the inode for the lifetime of its protection. Remembering just its
    // number would deny unrelated files after unlink + inode reuse on Linux.
    let file = std::fs::File::open(&path).ok();
    let _ = PRIVATE_CONFIG.set(PrivateConfig { path, #[cfg(unix)] file });
}
pub fn is_private_config(path: &std::path::Path) -> bool {
    private_config_matches(path, std::fs::metadata(path).ok().as_ref())
}
pub fn private_config_matches(path: &std::path::Path, metadata: Option<&std::fs::Metadata>) -> bool {
    let Some(config) = PRIVATE_CONFIG.get() else { return false; };
    if path.canonicalize().unwrap_or_else(|_| path.to_path_buf()) == config.path { return true; }
    #[cfg(unix)]
    if let Some(m) = metadata {
        use std::os::unix::fs::MetadataExt;
        if let Some(original) = config.file.as_ref().and_then(|file| file.metadata().ok()) {
            if (original.dev(), original.ino()) == (m.dev(), m.ino()) { return true; }
        }
    }
    false
}


#[cfg(all(test, unix))]
mod private_config_tests {
    use super::*;
    #[test]
    fn custom_config_and_hardlink_are_not_readable() {
        let dir = tempfile::tempdir().unwrap();
        let config = dir.path().join("custom-settings.toml");
        let alias = dir.path().join("innocent.txt");
        std::fs::write(&config, "synthetic secret").unwrap();
        std::fs::hard_link(&config, &alias).unwrap();
        protect_config(&config);
        assert!(is_private_config(&config));
        assert!(is_private_config(&alias));
        let root = dir.path().canonicalize().unwrap();
        assert!(crate::fs::open_resolved_leaf(&root, std::path::Path::new("innocent.txt"), &alias).is_err());
        assert!(!is_private_config(&dir.path().join("unrelated.txt")));
        std::fs::remove_file(&config).unwrap();
        assert!(is_private_config(&alias));
        std::fs::remove_file(&alias).unwrap();
        // Even with no links left, the protected inode must stay allocated.
        use std::os::unix::fs::MetadataExt;
        let pinned = PRIVATE_CONFIG.get().unwrap().file.as_ref().unwrap().metadata().unwrap();
        assert_eq!(pinned.nlink(), 0);
        let unrelated = dir.path().join("unrelated.txt");
        std::fs::write(&unrelated, "public").unwrap();
        let fresh = std::fs::metadata(&unrelated).unwrap();
        assert_ne!((pinned.dev(), pinned.ino()), (fresh.dev(), fresh.ino()));
        assert!(!is_private_config(&unrelated));
    }
}

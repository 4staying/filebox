use std::path::PathBuf;

use filebox_updater::{
    ensure_output_available, prompt_line, prompt_nonempty_secret, prompt_yes_no, write_private_file,
};

const DEFAULT_CONFIG_PATH: &str = "agent.toml";

#[derive(Debug, serde::Deserialize, serde::Serialize)]
struct TomlConfig {
    port_forward: Option<bool>,
    trusted_ports: Option<String>,
    hub: Option<String>,
    /// Explicit remote loopback port forwarded by the Hub's SSH reverse tunnel.
    /// Mutually exclusive with `ssh_tunnel_socket`.
    ssh_tunnel_port: Option<u16>,
    /// Private Unix domain socket path forwarded by the Hub's SSH reverse tunnel.
    /// Mutually exclusive with `ssh_tunnel_port`. No `ws://`, no `127.0.0.1`,
    /// no TCP port collision, and no `FILEBOX_ALLOW_INSECURE_HUB=1` required.
    ssh_tunnel_socket: Option<String>,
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
                ssh_tunnel_port: None,
                ssh_tunnel_socket: None,
                token: None,
                name: None,
                data_dir: None,
                temp_dir: None,
                temp_upload_name: None,
            }
        };

        // TOML values can be overridden by env vars.
        // FILEBOX_AGENT_HUB is the documented name; FILEBOX_HUB_URL kept as a legacy alias.
        let env_ssh_port = std::env::var("FILEBOX_AGENT_SSH_TUNNEL_PORT")
            .ok()
            .filter(|v| !v.trim().is_empty())
            .map(|v| {
                parse_ssh_tunnel_port(&v).unwrap_or_else(|error| {
                    eprintln!("[agent] FATAL: invalid FILEBOX_AGENT_SSH_TUNNEL_PORT: {error}");
                    std::process::exit(1);
                })
            });
        let env_ssh_socket = std::env::var("FILEBOX_AGENT_SSH_TUNNEL_SOCKET")
            .ok()
            .filter(|v| !v.trim().is_empty())
            .map(|v| {
                validate_ssh_tunnel_socket(&v).unwrap_or_else(|error| {
                    eprintln!("[agent] FATAL: invalid FILEBOX_AGENT_SSH_TUNNEL_SOCKET: {error}");
                    std::process::exit(1);
                })
            });
        if env_ssh_port.is_some() && env_ssh_socket.is_some() {
            eprintln!("[agent] FATAL: FILEBOX_AGENT_SSH_TUNNEL_PORT and FILEBOX_AGENT_SSH_TUNNEL_SOCKET are mutually exclusive.");
            std::process::exit(1);
        }
        let env_hub = std::env::var("FILEBOX_AGENT_HUB")
            .ok()
            .filter(|v| !v.trim().is_empty())
            .or_else(|| {
                std::env::var("FILEBOX_HUB_URL")
                    .ok()
                    .filter(|v| !v.trim().is_empty())
            });
        let toml_ssh_socket = toml_config
            .ssh_tunnel_socket
            .filter(|v| !v.trim().is_empty())
            .map(|v| {
                validate_ssh_tunnel_socket(&v).unwrap_or_else(|error| {
                    eprintln!("[agent] FATAL: invalid ssh_tunnel_socket in agent.toml: {error}");
                    std::process::exit(1);
                })
            });
        let toml_ssh_port = toml_config.ssh_tunnel_port.map(|port| {
            if port == 0 {
                eprintln!("[agent] FATAL: invalid ssh_tunnel_port in agent.toml: port must be 1..=65535");
                std::process::exit(1);
            }
            port
        });
        if toml_ssh_port.is_some() && toml_ssh_socket.is_some() {
            eprintln!("[agent] FATAL: ssh_tunnel_port and ssh_tunnel_socket in agent.toml are mutually exclusive.");
            std::process::exit(1);
        }

        let toml_hub = toml_config.hub.filter(|v| !v.trim().is_empty());
        let toml_has_hub = toml_hub.is_some();
        let (hub_url, ssh_override) = resolve_hub_url(
            env_ssh_socket.clone(),
            env_ssh_port,
            env_hub,
            toml_ssh_socket,
            toml_ssh_port,
            toml_hub,
        )
        .unwrap_or_else(|| {
            eprintln!("[agent] FATAL: no hub URL, ssh_tunnel_socket, or ssh_tunnel_port configured.");
            eprintln!("[agent] Set 'hub = \"https://...\"', 'ssh_tunnel_socket = \"/abs/path.sock\"', or 'ssh_tunnel_port = <port>' in agent.toml.");
            std::process::exit(1);
        });
        match &ssh_override {
            SshOverride::Socket(path) => {
                eprintln!("[agent] connecting via Hub SSH Unix socket ({path})");
                if toml_has_hub && env_ssh_socket.is_none() {
                    eprintln!("[agent] note: 'hub' in agent.toml is ignored while 'ssh_tunnel_socket' is set.");
                }
            }
            SshOverride::Port(port) => {
                eprintln!("[agent] connecting via Hub SSH reverse tunnel (port {port})");
                if toml_has_hub && env_ssh_port.is_none() {
                    eprintln!("[agent] note: 'hub' in agent.toml is ignored while 'ssh_tunnel_port' is set.");
                }
            }
            SshOverride::None => {}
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

const MAX_UNIX_SOCKET_PATH_BYTES: usize = 103;

#[derive(Clone, Debug, PartialEq, Eq)]
enum SshOverride {
    None,
    Port(u16),
    Socket(String),
}

fn validate_ssh_tunnel_socket(raw: &str) -> Result<String, String> {
    let path = raw.trim();
    if path.is_empty() {
        return Err("ssh_tunnel_socket cannot be empty".to_string());
    }
    if !path.starts_with('/') {
        return Err(format!(
            "expected an absolute path (starting with '/'), got '{path}'"
        ));
    }
    if path.ends_with('/') {
        return Err(format!(
            "expected a socket file path, not a directory: '{path}'"
        ));
    }
    if path.len() > MAX_UNIX_SOCKET_PATH_BYTES {
        return Err(format!(
            "path length {} exceeds {MAX_UNIX_SOCKET_PATH_BYTES}-byte Unix socket limit",
            path.len()
        ));
    }
    if path.chars().any(|c| c.is_control() || c == ':') {
        return Err("path cannot contain control characters or ':'".to_string());
    }
    if std::path::Path::new(path)
        .components()
        .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return Err("path cannot contain '..'".to_string());
    }
    Ok(path.to_string())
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
    env_ssh_socket: Option<String>,
    env_ssh_port: Option<u16>,
    env_hub: Option<String>,
    toml_ssh_socket: Option<String>,
    toml_ssh_port: Option<u16>,
    toml_hub: Option<String>,
) -> Option<(String, SshOverride)> {
    if let Some(socket) = env_ssh_socket {
        return Some((format!("unix://{socket}"), SshOverride::Socket(socket)));
    }
    if let Some(port) = env_ssh_port {
        return Some((format!("ws://127.0.0.1:{port}"), SshOverride::Port(port)));
    }
    if let Some(url) = env_hub {
        return Some((url, SshOverride::None));
    }
    if let Some(socket) = toml_ssh_socket {
        return Some((format!("unix://{socket}"), SshOverride::Socket(socket)));
    }
    if let Some(port) = toml_ssh_port {
        return Some((format!("ws://127.0.0.1:{port}"), SshOverride::Port(port)));
    }
    toml_hub.map(|url| (url, SshOverride::None))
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

    let (hub_url, ssh_tunnel_port, ssh_tunnel_socket, insecure) = if mode {
        let (port, socket) = loop {
            let value = prompt_line(
                "SSH tunnel (/abs/path.sock matching Hub remote_socket, or port matching remote_port)",
                None,
            )?;
            let trimmed = value.trim();
            if trimmed.starts_with('/') {
                match validate_ssh_tunnel_socket(trimmed) {
                    Ok(sock) => break (None, Some(sock)),
                    Err(error) => eprintln!("{error}"),
                }
            } else {
                match parse_ssh_tunnel_port(trimmed) {
                    Ok(port) => break (Some(port), None),
                    Err(error) => eprintln!("{error}"),
                }
            }
        };
        (None, port, socket, false)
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
        (Some(url), None, None, insecure)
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
        ssh_tunnel_port,
        ssh_tunnel_socket,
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
    if let Some(socket_path) = hub_url.strip_prefix("unix://") {
        if let Err(error) = validate_ssh_tunnel_socket(socket_path) {
            eprintln!("[agent] FATAL: invalid Unix socket hub URL '{}': {error}", hub_url);
            std::process::exit(1);
        }
        return;
    }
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
        is_loopback_hub_url, is_secure_hub_url, parse_ssh_tunnel_port, resolve_hub_url,
        validate_ssh_tunnel_socket, SshOverride, TomlConfig,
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
            ssh_tunnel_port: Some(28983),
            ssh_tunnel_socket: Some("/home/me/.local/share/filebox/hub.sock".to_string()),
            token: Some("secret-token".to_string()),
            name: Some("Lab Server".to_string()),
            data_dir: Some("/var/lib/filebox".to_string()),
            temp_dir: Some("/var/tmp/filebox".to_string()),
            temp_upload_name: Some("dropbox".to_string()),

        };
        let contents = toml::to_string_pretty(&config).unwrap();
        let reparsed: TomlConfig = toml::from_str(&contents).unwrap();
        assert_eq!(reparsed.hub.as_deref(), Some("https://hub.example.com"));
        assert_eq!(reparsed.ssh_tunnel_port, Some(28983));
        assert_eq!(
            reparsed.ssh_tunnel_socket.as_deref(),
            Some("/home/me/.local/share/filebox/hub.sock")
        );
        assert_eq!(reparsed.token.as_deref(), Some("secret-token"));
        assert_eq!(reparsed.name.as_deref(), Some("Lab Server"));
        assert_eq!(reparsed.data_dir.as_deref(), Some("/var/lib/filebox"));
        assert_eq!(reparsed.temp_dir.as_deref(), Some("/var/tmp/filebox"));
        assert_eq!(reparsed.temp_upload_name.as_deref(), Some("dropbox"));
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
    fn resolve_hub_url_handles_socket_port_and_env_precedence() {
        assert_eq!(
            resolve_hub_url(
                Some("/tmp/fb/hub.sock".into()),
                None,
                Some("https://env.example.com".into()),
                None,
                Some(8983),
                Some("https://toml.example.com".into()),
            ),
            Some((
                "unix:///tmp/fb/hub.sock".into(),
                SshOverride::Socket("/tmp/fb/hub.sock".into()),
            ))
        );
        assert_eq!(
            resolve_hub_url(
                None,
                Some(9000),
                Some("https://env.example.com".into()),
                None,
                Some(8983),
                Some("https://toml.example.com".into()),
            ),
            Some(("ws://127.0.0.1:9000".into(), SshOverride::Port(9000)))
        );
        assert_eq!(
            resolve_hub_url(
                None,
                None,
                Some("https://env.example.com".into()),
                Some("/tmp/fb/hub.sock".into()),
                None,
                Some("https://toml.example.com".into()),
            ),
            Some(("https://env.example.com".into(), SshOverride::None))
        );
        assert_eq!(
            resolve_hub_url(
                None,
                None,
                None,
                Some("/tmp/fb/hub.sock".into()),
                None,
                Some("https://toml.example.com".into()),
            ),
            Some((
                "unix:///tmp/fb/hub.sock".into(),
                SshOverride::Socket("/tmp/fb/hub.sock".into()),
            ))
        );
        assert_eq!(
            resolve_hub_url(
                None,
                None,
                None,
                None,
                Some(8983),
                Some("https://toml.example.com".into()),
            ),
            Some(("ws://127.0.0.1:8983".into(), SshOverride::Port(8983)))
        );
        assert_eq!(
            resolve_hub_url(
                None,
                None,
                None,
                None,
                None,
                Some("https://toml.example.com".into())
            ),
            Some(("https://toml.example.com".into(), SshOverride::None))
        );
        assert_eq!(resolve_hub_url(None, None, None, None, None, None), None);
    }

    #[test]
    fn validate_ssh_tunnel_socket_checks_absolute_safety_and_length() {
        assert_eq!(
            validate_ssh_tunnel_socket(" /home/me/.local/share/filebox/hub.sock ").unwrap(),
            "/home/me/.local/share/filebox/hub.sock"
        );
        for bad in [
            "",
            "relative.sock",
            "~/.local/share/filebox/hub.sock",
            "/home/me/dir/",
            "/home/me/../other/hub.sock",
            "/home/me/bad:name.sock",
            "/home/me/bad\nname.sock",
        ] {
            assert!(validate_ssh_tunnel_socket(bad).is_err(), "expected '{bad}' to be rejected");
        }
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

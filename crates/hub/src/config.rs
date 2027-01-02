use std::net::SocketAddr;
use std::path::PathBuf;

use base64::Engine;
use filebox_updater::{
    ensure_output_available, prompt_confirmed_secret, prompt_line, prompt_nonempty_secret,
    prompt_yes_no, write_private_file,
};
use rand::RngCore;

const DEFAULT_CONFIG_PATH: &str = "config/hub.json";
const BCRYPT_COST: u32 = 12;

#[derive(Clone, Debug, serde::Deserialize, serde::Serialize)]
pub struct UserConfig {
    pub username: String,
    pub password_hash: String,
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
#[serde(untagged)]
pub enum SshHostEntry {
    /// Host alias from ~/.ssh/config whose `RemoteForward` entry defines the
    /// remote-to-local tunnel mapping.
    Name(String),
    /// Host alias with an explicit remote loopback TCP port OR private Unix
    /// socket path (mutually exclusive), completely decoupled from the Hub's
    /// local `listen_addr`.
    WithTarget {
        host: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        remote_port: Option<u16>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        remote_socket: Option<String>,
    },
}

impl SshHostEntry {
    pub fn host(&self) -> &str {
        match self {
            Self::Name(name) => name,
            Self::WithTarget { host, .. } => host,
        }
    }

    pub fn remote_port(&self) -> Option<u16> {
        match self {
            Self::Name(_) => None,
            Self::WithTarget { remote_port, .. } => *remote_port,
        }
    }

    pub fn remote_socket(&self) -> Option<&str> {
        match self {
            Self::Name(_) => None,
            Self::WithTarget { remote_socket, .. } => remote_socket.as_deref(),
        }
    }

    pub fn display_label(&self) -> String {
        match (self.remote_port(), self.remote_socket()) {
            (Some(port), None) => format!("{}:{port}", self.host().trim()),
            (None, Some(sock)) => format!("{}:{}", self.host().trim(), sock.trim()),
            _ => self.host().trim().to_string(),
        }
    }
}

#[derive(Clone, Debug, serde::Deserialize, serde::Serialize)]
pub struct HubConfig {
    #[serde(default = "default_listen_addr")]
    pub listen_addr: SocketAddr,
    pub agent_token_hash: String,
    pub users: Vec<UserConfig>,
    /// Optional Host aliases from ~/.ssh/config for Hub-initiated SSH reverse
    /// tunnels. Direct outbound Agent connections stay active simultaneously.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub ssh_hosts: Vec<SshHostEntry>,
}

fn default_listen_addr() -> SocketAddr {
    "0.0.0.0:3000".parse().unwrap()
}

/// Resolve the hub config path with the same precedence `load` uses. Exposed
/// so other hub subsystems (e.g. the login audit log) can anchor sidecar
/// files next to the config without reimplementing the lookup chain.
pub fn resolve_config_path() -> PathBuf {
    std::env::var("FILEBOX_CONFIG_PATH")
        .ok()
        .filter(|p| !p.is_empty())
        .map(PathBuf::from)
        .or_else(|| {
            PathBuf::from(DEFAULT_CONFIG_PATH)
                .is_file()
                .then(|| PathBuf::from(DEFAULT_CONFIG_PATH))
        })
        .or_else(|| HubConfig::find_default_config().map(PathBuf::from))
        .or_else(|| {
            PathBuf::from("./hub.json")
                .is_file()
                .then(|| PathBuf::from("./hub.json"))
        })
        .unwrap_or_else(|| PathBuf::from(DEFAULT_CONFIG_PATH))
}

impl HubConfig {
    /// Try to find config/hub.json relative to the binary location.
    /// Walks up from the binary directory, looking for config/hub.json.
    fn find_default_config() -> Option<String> {
        let mut dir = std::env::current_exe().ok()?.parent()?.to_path_buf();
        for _ in 0..5 {
            let candidate = dir.join("config/hub.json");
            if candidate.exists() {
                return Some(candidate.to_string_lossy().into_owned());
            }
            if !dir.pop() {
                break;
            }
        }
        None
    }

    pub fn load() -> Self {
        let path = resolve_config_path();
        if !path.exists() {
            let dev_mode = std::env::var("FILEBOX_DEV_MODE")
                .map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
                .unwrap_or(false);

            if !dev_mode {
                eprintln!("[hub] FATAL: config not found: {}", path.display());
                eprintln!("[hub] Run `hub --init-config` or set FILEBOX_CONFIG_PATH.");
                eprintln!("[hub] For local development only, set FILEBOX_DEV_MODE=1 to use insecure defaults bound to 127.0.0.1.");
                std::process::exit(1);
            }

            eprintln!("[hub] WARNING: FILEBOX_DEV_MODE=1 — using insecure dev defaults");
            eprintln!("[hub] WARNING: binding to 127.0.0.1 only — NOT for production");
            eprintln!("[hub] WARNING: dev credentials: admin / dev-password, agent token: dev-token");

            return Self {
                listen_addr: std::env::var("FILEBOX_LISTEN_ADDR")
                    .unwrap_or_else(|_| "127.0.0.1:3000".to_string())
                    .parse()
                    .expect("invalid FILEBOX_LISTEN_ADDR"),
                agent_token_hash: bcrypt::hash("dev-token", 10).unwrap(),
                users: vec![UserConfig {
                    username: "admin".to_string(),
                    password_hash: bcrypt::hash("dev-password", 10).unwrap(),
                }],
                ssh_hosts: Vec::new(),
            };
        }

        let contents = std::fs::read_to_string(&path)
            .unwrap_or_else(|e| panic!("Failed to read config file '{}': {}", path.display(), e));

        let value: serde_json::Value = serde_json::from_str(&contents)
            .unwrap_or_else(|e| panic!("Failed to parse config file '{}': invalid JSON at line {}, column {}", path.display(), e.line(), e.column()));
        let mut config: HubConfig = serde_json::from_value(value)
            .unwrap_or_else(|_| panic!("Failed to parse config file '{}': invalid Hub configuration fields", path.display()));

        // Allow env override for listen address
        if let Ok(addr) = std::env::var("FILEBOX_LISTEN_ADDR") {
            config.listen_addr = addr.parse().expect("invalid FILEBOX_LISTEN_ADDR");
        }

        eprintln!("[hub] config: {}", path.display());
        eprintln!("[hub] users: {}", config.users.iter().map(|u| u.username.as_str()).collect::<Vec<_>>().join(", "));
        if !config.ssh_hosts.is_empty() {
            let labels: Vec<String> = config.ssh_hosts.iter().map(SshHostEntry::display_label).collect();
            eprintln!("[hub] ssh_hosts: {} (alongside direct connections)", labels.join(", "));
        }

        if config.users.is_empty() {
            eprintln!("[hub] WARNING: no users configured — nobody will be able to log in.");
        }

        config
    }
}

pub fn init_interactive(request: filebox_updater::ConfigInitRequest) -> Result<(), String> {
    let output = request
        .output
        .unwrap_or_else(|| PathBuf::from(DEFAULT_CONFIG_PATH));
    ensure_output_available(&output, request.force)?;

    eprintln!("Filebox Hub configuration");
    eprintln!();

    let listen_addr = loop {
        let value = prompt_line("Listen address", Some("0.0.0.0:3000"))?;
        match value.parse::<SocketAddr>() {
            Ok(addr) => break addr,
            Err(_) => eprintln!("Enter an address such as 0.0.0.0:3000."),
        }
    };

    let username = loop {
        let value = prompt_line("Admin username", Some("admin"))?;
        if value.trim().is_empty() {
            eprintln!("Username cannot be empty.");
        } else {
            break value;
        }
    };

    let password = prompt_confirmed_secret("Admin password", "Confirm admin password")?;
    let auto_token = prompt_yes_no("Generate a random agent token", true)?;
    let agent_token = if auto_token {
        random_agent_token()
    } else {
        prompt_nonempty_secret("Agent token")?
    };

    let ssh_hosts = loop {
        let value = prompt_line(
            "SSH host alias(es) from ~/.ssh/config (optional, comma-separated)",
            Some(""),
        )?;
        let hosts: Vec<String> = value
            .split(',')
            .map(|part| part.trim().to_string())
            .filter(|part| !part.is_empty())
            .collect();
        if hosts.is_empty() {
            break Vec::new();
        }
        match crate::ssh_tunnel::validate_ssh_host_names(&hosts) {
            Ok(validated) => {
                let mut entries = Vec::with_capacity(validated.len());
                for alias in validated {
                    let entry = loop {
                        let target_str = prompt_line(
                            &format!(
                                "Remote tunnel for '{alias}' (/abs/path.sock, port 1-65535, or blank for RemoteForward in ~/.ssh/config)"
                            ),
                            Some(""),
                        )?;
                        let trimmed = target_str.trim();
                        if trimmed.is_empty() {
                            match crate::ssh_tunnel::host_has_remote_forward_sync(&alias) {
                                Ok(true) => break SshHostEntry::Name(alias.clone()),
                                Ok(false) => {
                                    eprintln!(
                                        "No RemoteForward found for '{alias}' in ~/.ssh/config. Enter a socket path or remote port, or add RemoteForward there later."
                                    );
                                    if prompt_yes_no("Keep blank and configure RemoteForward later", false)? {
                                        break SshHostEntry::Name(alias.clone());
                                    }
                                    continue;
                                }
                                Err(error) => {
                                    eprintln!("WARNING: could not verify RemoteForward for '{alias}': {error}");
                                    break SshHostEntry::Name(alias.clone());
                                }
                            }
                        }
                        if trimmed.starts_with('/') {
                            match crate::ssh_tunnel::validate_remote_socket_path(trimmed) {
                                Ok(socket) => {
                                    break SshHostEntry::WithTarget {
                                        host: alias.clone(),
                                        remote_port: None,
                                        remote_socket: Some(socket),
                                    };
                                }
                                Err(error) => {
                                    eprintln!("{error}");
                                    continue;
                                }
                            }
                        }
                        match trimmed.parse::<u16>().ok().filter(|&p| p > 0) {
                            Some(port) => {
                                break SshHostEntry::WithTarget {
                                    host: alias.clone(),
                                    remote_port: Some(port),
                                    remote_socket: None,
                                };
                            }
                            None => eprintln!(
                                "Enter an absolute Unix socket path (/.../hub.sock), a port between 1 and 65535, or leave blank."
                            ),
                        }
                    };
                    entries.push(entry);
                }
                break entries;
            }
            Err(error) => eprintln!("{error}"),
        }
    };

    eprintln!("Generating bcrypt hashes...");
    let mut config = build_generated_config(
        listen_addr,
        username.clone(),
        &password,
        &agent_token,
        BCRYPT_COST,
    )?;
    config.ssh_hosts = ssh_hosts;
    let mut json = serde_json::to_string_pretty(&config)
        .map_err(|error| format!("failed to serialize hub config: {error}"))?;
    json.push('\n');
    write_private_file(&output, json.as_bytes(), request.force)?;

    eprintln!();
    eprintln!("Created {}", output.display());
    eprintln!("Admin username: {username}");
    eprintln!("Agent token (save this; it is shown only now): {agent_token}");
    eprintln!("Use the same token when running `agent --init-config`.");
    Ok(())
}

fn build_generated_config(
    listen_addr: SocketAddr,
    username: String,
    password: &str,
    agent_token: &str,
    bcrypt_cost: u32,
) -> Result<HubConfig, String> {
    let password_hash = bcrypt::hash(password, bcrypt_cost)
        .map_err(|error| format!("failed to hash admin password: {error}"))?;
    let agent_token_hash = bcrypt::hash(agent_token, bcrypt_cost)
        .map_err(|error| format!("failed to hash agent token: {error}"))?;
    Ok(HubConfig {
        listen_addr,
        agent_token_hash,
        users: vec![UserConfig {
            username,
            password_hash,
        }],
        ssh_hosts: Vec::new(),
    })
}

fn random_agent_token() -> String {
    let mut bytes = [0u8; 32];
    rand::rng().fill_bytes(&mut bytes);
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_listen_addr_binds_to_all_interfaces_port_3000() {
        let addr = default_listen_addr();
        assert_eq!(addr.ip().to_string(), "0.0.0.0");
        assert_eq!(addr.port(), 3000);
    }

    #[test]
    fn hub_config_parses_full_json() {
        let json = r#"{
            "listen_addr": "127.0.0.1:8080",
            "agent_token_hash": "$2b$12$abc",
            "users": [
                {"username": "admin", "password_hash": "$2b$12$xyz"},
                {"username": "alice", "password_hash": "$2b$12$qqq"}
            ]
        }"#;
        let config: HubConfig = serde_json::from_str(json).unwrap();
        assert_eq!(config.listen_addr.port(), 8080);
        assert_eq!(config.agent_token_hash, "$2b$12$abc");
        assert_eq!(config.users.len(), 2);
        assert_eq!(config.users[0].username, "admin");
        assert_eq!(config.users[1].username, "alice");
    }

    #[test]
    fn hub_config_uses_default_listen_addr_when_missing() {
        let json = r#"{
            "agent_token_hash": "$2b$12$abc",
            "users": []
        }"#;
        let config: HubConfig = serde_json::from_str(json).unwrap();
        assert_eq!(config.listen_addr.port(), 3000);
    }

    #[test]
    fn hub_config_accepts_empty_users_list() {
        let json = r#"{
            "agent_token_hash": "$2b$12$abc",
            "users": []
        }"#;
        let config: HubConfig = serde_json::from_str(json).unwrap();
        assert!(config.users.is_empty());
    }

    #[test]
    fn hub_config_rejects_missing_agent_token_hash() {
        let json = r#"{
            "users": []
        }"#;
        let result: Result<HubConfig, _> = serde_json::from_str(json);
        assert!(result.is_err());
    }

    #[test]
    fn hub_config_rejects_missing_users_field() {
        let json = r#"{
            "agent_token_hash": "$2b$12$abc"
        }"#;
        let result: Result<HubConfig, _> = serde_json::from_str(json);
        assert!(result.is_err());
    }

    #[test]
    fn hub_config_supports_ipv6_listen_addr() {
        let json = r#"{
            "listen_addr": "[::1]:3000",
            "agent_token_hash": "x",
            "users": []
        }"#;
        let config: HubConfig = serde_json::from_str(json).unwrap();
        assert!(config.listen_addr.is_ipv6());
    }

    #[test]
    fn user_config_parses_from_json() {
        let json = r#"{"username": "admin", "password_hash": "$2b$12$abc"}"#;
        let user: UserConfig = serde_json::from_str(json).unwrap();
        assert_eq!(user.username, "admin");
        assert_eq!(user.password_hash, "$2b$12$abc");
    }

    #[test]
    fn generated_config_hashes_password_and_agent_token() {
        let config = build_generated_config(
            "127.0.0.1:3000".parse().unwrap(),
            "admin".to_string(),
            "secret-password",
            "secret-token",
            4,
        )
        .unwrap();
        assert!(bcrypt::verify("secret-password", &config.users[0].password_hash).unwrap());
        assert!(bcrypt::verify("secret-token", &config.agent_token_hash).unwrap());
        assert!(!config.users[0].password_hash.contains("secret-password"));

        let json = serde_json::to_string(&config).unwrap();
        let reparsed: HubConfig = serde_json::from_str(&json).unwrap();
        assert_eq!(reparsed.users[0].username, "admin");
    }

    #[test]
    fn generated_agent_tokens_are_random_and_url_safe() {
        let first = random_agent_token();
        let second = random_agent_token();
        assert_ne!(first, second);
        assert!(first.len() >= 40);
        assert!(first
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || ch == '-' || ch == '_'));
    }

    #[test]
    fn hub_config_defaults_to_empty_ssh_hosts() {
        let json = r#"{
            "agent_token_hash": "$2b$12$abc",
            "users": []
        }"#;
        let config: HubConfig = serde_json::from_str(json).unwrap();
        assert!(config.ssh_hosts.is_empty());
        let serialized = serde_json::to_string(&config).unwrap();
        assert!(!serialized.contains("ssh_hosts"));
    }

    #[test]
    fn hub_config_parses_optional_ssh_hosts() {
        let json = r#"{
            "agent_token_hash": "$2b$12$abc",
            "users": [],
            "ssh_hosts": [
                "cluster-a",
                {"host": "cluster-b", "remote_port": 28983},
                {"host": "cluster-c", "remote_socket": "/home/me/.local/share/filebox/hub.sock"},
                {"host": "cluster-d"}
            ]
        }"#;
        let config: HubConfig = serde_json::from_str(json).unwrap();
        assert_eq!(
            config.ssh_hosts,
            vec![
                SshHostEntry::Name("cluster-a".into()),
                SshHostEntry::WithTarget {
                    host: "cluster-b".into(),
                    remote_port: Some(28983),
                    remote_socket: None,
                },
                SshHostEntry::WithTarget {
                    host: "cluster-c".into(),
                    remote_port: None,
                    remote_socket: Some("/home/me/.local/share/filebox/hub.sock".into()),
                },
                SshHostEntry::WithTarget {
                    host: "cluster-d".into(),
                    remote_port: None,
                    remote_socket: None,
                },
            ]
        );
    }
}

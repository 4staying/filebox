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

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ConnectionMode {
    #[default]
    Direct,
    Ssh,
}

#[derive(Clone, Debug, serde::Deserialize, serde::Serialize)]
pub struct HubConfig {
    #[serde(default = "default_listen_addr")]
    pub listen_addr: SocketAddr,
    pub agent_token_hash: String,
    pub users: Vec<UserConfig>,
    /// How Agents reach this Hub: "direct" (default) or "ssh" (Hub wraps SSH
    /// reverse tunnels to host aliases defined in ~/.ssh/config).
    #[serde(default)]
    pub connection_mode: ConnectionMode,
    /// Host aliases from ~/.ssh/config used when `connection_mode` is "ssh".
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub ssh_hosts: Vec<String>,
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
                connection_mode: ConnectionMode::Direct,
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
        match config.connection_mode {
            ConnectionMode::Direct => {
                if !config.ssh_hosts.is_empty() {
                    eprintln!("[hub] WARNING: ssh_hosts is ignored while connection_mode is \"direct\".");
                }
            }
            ConnectionMode::Ssh => {
                eprintln!(
                    "[hub] connection_mode: ssh (hosts: {})",
                    if config.ssh_hosts.is_empty() {
                        "<none>".to_string()
                    } else {
                        config.ssh_hosts.join(", ")
                    }
                );
            }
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

    let connection_mode = loop {
        let value = prompt_line("Connection mode (direct/ssh)", Some("direct"))?;
        match value.trim().to_ascii_lowercase().as_str() {
            "direct" => break ConnectionMode::Direct,
            "ssh" => break ConnectionMode::Ssh,
            _ => eprintln!("Enter 'direct' or 'ssh'."),
        }
    };
    let ssh_hosts = if connection_mode == ConnectionMode::Ssh {
        loop {
            let value = prompt_line(
                "SSH host alias(es) from ~/.ssh/config (comma-separated)",
                None,
            )?;
            let hosts: Vec<String> = value
                .split(',')
                .map(|part| part.trim().to_string())
                .filter(|part| !part.is_empty())
                .collect();
            match crate::ssh_tunnel::validate_ssh_hosts(&hosts) {
                Ok(validated) => break validated,
                Err(error) => eprintln!("{error}"),
            }
        }
    } else {
        Vec::new()
    };

    eprintln!("Generating bcrypt hashes...");
    let mut config = build_generated_config(
        listen_addr,
        username.clone(),
        &password,
        &agent_token,
        BCRYPT_COST,
    )?;
    config.connection_mode = connection_mode;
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
        connection_mode: ConnectionMode::Direct,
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
    fn hub_config_defaults_to_direct_connection_mode() {
        let json = r#"{
            "agent_token_hash": "$2b$12$abc",
            "users": []
        }"#;
        let config: HubConfig = serde_json::from_str(json).unwrap();
        assert_eq!(config.connection_mode, ConnectionMode::Direct);
        assert!(config.ssh_hosts.is_empty());
        let serialized = serde_json::to_string(&config).unwrap();
        assert!(!serialized.contains("ssh_hosts"));
    }

    #[test]
    fn hub_config_parses_ssh_connection_mode_and_hosts() {
        let json = r#"{
            "agent_token_hash": "$2b$12$abc",
            "users": [],
            "connection_mode": "ssh",
            "ssh_hosts": ["cluster-a", "cluster-b"]
        }"#;
        let config: HubConfig = serde_json::from_str(json).unwrap();
        assert_eq!(config.connection_mode, ConnectionMode::Ssh);
        assert_eq!(config.ssh_hosts, vec!["cluster-a", "cluster-b"]);
    }

    #[test]
    fn hub_config_rejects_unknown_connection_mode() {
        let json = r#"{
            "agent_token_hash": "$2b$12$abc",
            "users": [],
            "connection_mode": "telnet"
        }"#;
        assert!(serde_json::from_str::<HubConfig>(json).is_err());
    }
}

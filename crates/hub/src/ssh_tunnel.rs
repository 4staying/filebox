//! Hub-initiated SSH reverse-tunnel supervisor.
//!
//! When an Agent runs on a cluster where outbound connections to the Hub suffer
//! high latency (or are blocked) while Hub -> cluster SSH (port 22) is fast,
//! listing host aliases from `~/.ssh/config` in `ssh_hosts` lets the Hub spawn
//! and supervise `ssh -N` reverse tunnels back to its own `listen_addr` while
//! continuing to accept direct outbound Agents normally.
//!
//! Fault isolation: every host alias runs in its own independent task. A
//! missing `~/.ssh/config`, invalid/missing alias, absent `ssh` binary, or
//! unreachable machine only logs warnings and retries/skips that single host;
//! it never prevents the Hub, other SSH hosts, or direct Agents from running.
//!
//! All existing WebSocket auth, registration, streaming, and forwarding logic
//! stays completely unchanged and rides directly over the SSH connection.

use std::collections::HashSet;
use std::net::SocketAddr;
use std::path::{Component, Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, Instant};

use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;
use tokio::sync::watch;
use tokio::task::JoinHandle;

use crate::config::SshHostEntry;

const STABLE_CONNECTION_THRESHOLD: Duration = Duration::from_secs(30);
const INITIAL_BACKOFF_SECS: u64 = 10;
const MAX_BACKOFF_SECS: u64 = 60;
const CONNECT_TIMEOUT_SECS: u64 = 15;
const SERVER_ALIVE_INTERVAL_SECS: u64 = 15;
const SERVER_ALIVE_COUNT_MAX: u64 = 3;
const SSH_PROBE_TIMEOUT: Duration = Duration::from_secs(5);
const CLEANUP_TIMEOUT: Duration = Duration::from_secs(20);
const SHUTDOWN_WAIT_TIMEOUT: Duration = Duration::from_secs(3);
const MAX_INCLUDE_DEPTH: usize = 8;
const MAX_CONFIG_FILES_VISITED: usize = 64;
const MAX_CONFIG_FILE_BYTES: u64 = 1024 * 1024;
const MAX_STDERR_LINE_BYTES: usize = 4096;

/// Running SSH reverse-tunnel supervisors owned by the Hub process.
pub struct SshSupervisor {
    shutdown: watch::Sender<bool>,
    tasks: Vec<JoinHandle<()>>,
}

struct AbortOnDrop<T = ()>(JoinHandle<T>);

impl<T> Drop for AbortOnDrop<T> {
    fn drop(&mut self) {
        self.0.abort();
    }
}

const MAX_UNIX_SOCKET_PATH_BYTES: usize = 103;

#[derive(Clone, Debug, PartialEq, Eq)]
enum RemoteForwardTarget {
    Port(u16),
    Socket(String),
    FromSshConfig,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct ResolvedSshHost {
    alias: String,
    remote_port: Option<u16>,
    remote_socket: Option<String>,
}

impl SshSupervisor {
    /// Start isolated reverse-tunnel supervisors for every syntactically valid
    /// host entry in `hosts`.
    ///
    /// `~/.ssh/config` presence and `Host` matching are checked asynchronously
    /// inside each per-host task (with a timeout on the blocking pool) so a
    /// stalled NFS `$HOME` never blocks Hub startup and missing configs recover
    /// automatically without restarting the Hub.
    pub fn start(hosts: &[SshHostEntry], listen_addr: SocketAddr) -> Option<Self> {
        let valid_hosts = filter_valid_ssh_host_entries(hosts);
        if valid_hosts.is_empty() {
            return None;
        }

        let (shutdown, shutdown_rx) = watch::channel(false);
        let mut tasks = Vec::with_capacity(valid_hosts.len());
        for entry in valid_hosts {
            let rx = shutdown_rx.clone();
            tasks.push(tokio::spawn(supervise_host(entry, listen_addr, rx)));
        }

        Some(Self { shutdown, tasks })
    }

    /// Stop all supervised SSH processes and wait briefly for clean teardown.
    /// Any task that misses the shared shutdown deadline is explicitly aborted
    /// so neither tasks nor `kill_on_drop` SSH children can leak past exit.
    pub async fn shutdown(mut self) {
        let _ = self.shutdown.send(true);
        let tasks = std::mem::take(&mut self.tasks);
        let deadline = tokio::time::Instant::now() + SHUTDOWN_WAIT_TIMEOUT;
        let mut timed_out = false;
        for mut task in tasks {
            if tokio::time::timeout_at(deadline, &mut task).await.is_err() {
                timed_out = true;
                task.abort();
            }
        }
        if timed_out {
            tracing::warn!("Timed out waiting for SSH tunnel tasks to exit; aborted remaining tasks");
        }
    }
}

impl Drop for SshSupervisor {
    fn drop(&mut self) {
        let _ = self.shutdown.send(true);
        for task in &self.tasks {
            task.abort();
        }
    }
}

/// Validate that every alias in `hosts` is syntactically safe and matches an
/// explicit (non-catch-all) `Host` entry in `~/.ssh/config` (following
/// `Include` directives). Used by interactive `--init-config` setup.
pub fn validate_ssh_host_names(hosts: &[String]) -> Result<Vec<String>, String> {
    if hosts.is_empty() {
        return Ok(Vec::new());
    }
    let home = user_home_dir().ok_or_else(|| {
        "Cannot determine home directory to locate ~/.ssh/config".to_string()
    })?;
    let ssh_dir = home.join(".ssh");
    let config_path = ssh_dir.join("config");
    validate_ssh_hosts_in(hosts, &config_path, &ssh_dir, Some(&home))
}

/// Validate an explicit remote Unix domain socket path for `ssh -R`.
/// OpenSSH does not expand `~` or `$HOME` in `-R` paths and splits on `:`,
/// and POSIX `sun_path` caps length at 104 bytes on macOS / 108 on Linux.
pub fn validate_remote_socket_path(raw: &str) -> Result<String, String> {
    let path = raw.trim();
    if path.is_empty() {
        return Err("remote_socket cannot be empty".to_string());
    }
    if !path.starts_with('/') {
        return Err(format!(
            "Invalid remote_socket '{path}': must be an absolute path (OpenSSH -R does not expand '~')"
        ));
    }
    if path.ends_with('/') {
        return Err(format!(
            "Invalid remote_socket '{path}': must point to a socket file, not a directory"
        ));
    }
    if path.len() > MAX_UNIX_SOCKET_PATH_BYTES {
        return Err(format!(
            "Invalid remote_socket '{path}': length {} exceeds {MAX_UNIX_SOCKET_PATH_BYTES}-byte Unix socket path limit",
            path.len()
        ));
    }
    if path.chars().any(|c| c.is_control() || c == ':') {
        return Err(format!(
            "Invalid remote_socket '{path}': cannot contain control characters or ':'"
        ));
    }
    let parsed = Path::new(path);
    if parsed.components().any(|c| matches!(c, Component::ParentDir)) {
        return Err(format!(
            "Invalid remote_socket '{path}': cannot contain '..'"
        ));
    }
    let Some(parent) = parsed.parent() else {
        return Err(format!(
            "Invalid remote_socket '{path}': missing parent directory"
        ));
    };
    if parent.as_os_str().is_empty() {
        return Err(format!(
            "Invalid remote_socket '{path}': missing parent directory"
        ));
    }
    Ok(path.to_string())
}

/// Pure in-memory startup filter: validates alias syntax, rejects `remote_port: 0`,
/// rejects invalid `remote_socket`, enforces mutual exclusion between
/// `remote_port` and `remote_socket`, and deduplicates hosts without touching
/// disk. Actual `~/.ssh/config` lookup runs inside each host's async task.
fn filter_valid_ssh_host_entries(hosts: &[SshHostEntry]) -> Vec<ResolvedSshHost> {
    let mut seen = HashSet::new();
    let mut accepted = Vec::new();
    for entry in hosts {
        let alias = entry.host().trim();
        if alias.is_empty() {
            tracing::warn!("Ignoring empty entry in ssh_hosts");
            continue;
        }
        if let Err(error) = validate_alias_syntax(alias) {
            tracing::warn!(host = %alias, "{error}; skipping this SSH host");
            continue;
        }
        let remote_port = entry.remote_port();
        let raw_socket = entry.remote_socket();
        if remote_port.is_some() && raw_socket.is_some() {
            tracing::warn!(
                host = %alias,
                "ssh_hosts entry sets both remote_port and remote_socket (mutually exclusive); skipping this SSH host while others and direct connections remain active"
            );
            continue;
        }
        if remote_port == Some(0) {
            tracing::warn!(
                host = %alias,
                "Invalid remote_port 0 in ssh_hosts; skipping this SSH host while others and direct connections remain active"
            );
            continue;
        }
        let remote_socket = match raw_socket {
            Some(raw) => match validate_remote_socket_path(raw) {
                Ok(validated) => Some(validated),
                Err(error) => {
                    tracing::warn!(
                        host = %alias,
                        "{error}; skipping this SSH host while others and direct connections remain active"
                    );
                    continue;
                }
            },
            None => None,
        };
        if !seen.insert(alias.to_ascii_lowercase()) {
            tracing::warn!(host = %alias, "Ignoring duplicate entry in ssh_hosts");
            continue;
        }
        accepted.push(ResolvedSshHost {
            alias: alias.to_string(),
            remote_port,
            remote_socket,
        });
    }
    accepted
}

fn validate_ssh_hosts_in(
    hosts: &[String],
    config_path: &Path,
    ssh_dir: &Path,
    home: Option<&Path>,
) -> Result<Vec<String>, String> {
    let mut cleaned = Vec::with_capacity(hosts.len());
    for raw in hosts {
        let alias = raw.trim();
        validate_alias_syntax(alias)?;
        cleaned.push(alias.to_string());
    }
    let deduped = dedupe_hosts(&cleaned);
    if deduped.is_empty() {
        return Ok(Vec::new());
    }
    if !config_path.is_file() {
        return Err(format!(
            "SSH config file not found at '{}'; add your remote Host entry there first",
            config_path.display()
        ));
    }

    for alias in &deduped {
        let mut visited = HashSet::new();
        let found = ssh_config_defines_host_in(config_path, ssh_dir, home, alias, 0, &mut visited)?;
        if !found {
            return Err(format!(
                "SSH host alias '{alias}' was not found in '{}' (or its Include files); define an explicit 'Host {alias}' entry in your SSH config first",
                config_path.display()
            ));
        }
    }
    Ok(deduped)
}

fn user_home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .or_else(|| {
            std::env::var_os("USERPROFILE")
                .filter(|v| !v.is_empty())
                .map(PathBuf::from)
        })
}

fn validate_alias_syntax(alias: &str) -> Result<(), String> {
    if alias.is_empty() {
        return Err("ssh_hosts entries cannot be empty".to_string());
    }
    if alias.starts_with('-') {
        return Err(format!(
            "Invalid SSH host alias '{alias}': aliases cannot start with '-'"
        ));
    }
    if alias.chars().any(|c| {
        c.is_whitespace()
            || c.is_control()
            || matches!(c, '/' | '\\' | '*' | '?' | '[' | ']')
    }) {
        return Err(format!(
            "Invalid SSH host alias '{alias}': use a plain Host name from ~/.ssh/config"
        ));
    }
    Ok(())
}

fn dedupe_hosts(hosts: &[String]) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::with_capacity(hosts.len());
    for host in hosts {
        if seen.insert(host.to_ascii_lowercase()) {
            out.push(host.clone());
        } else {
            tracing::warn!(host = %host, "Ignoring duplicate entry in ssh_hosts");
        }
    }
    out
}

fn ssh_config_defines_host_in(
    config_path: &Path,
    ssh_dir: &Path,
    home: Option<&Path>,
    alias: &str,
    depth: usize,
    visited: &mut HashSet<PathBuf>,
) -> Result<bool, String> {
    if depth > MAX_INCLUDE_DEPTH || visited.len() >= MAX_CONFIG_FILES_VISITED || !config_path.is_file() {
        return Ok(false);
    }
    let canonical = config_path
        .canonicalize()
        .unwrap_or_else(|_| config_path.to_path_buf());
    if !visited.insert(canonical) {
        return Ok(false);
    }
    let file_len = std::fs::metadata(config_path)
        .map_err(|error| {
            format!(
                "Failed to stat SSH config '{}': {error}",
                config_path.display()
            )
        })?
        .len();
    if file_len > MAX_CONFIG_FILE_BYTES {
        return Err(format!(
            "SSH config '{}' exceeds {} bytes limit",
            config_path.display(),
            MAX_CONFIG_FILE_BYTES
        ));
    }

    let content = std::fs::read_to_string(config_path).map_err(|error| {
        format!(
            "Failed to read SSH config '{}': {error}",
            config_path.display()
        )
    })?;

    for line in content.lines() {
        let trimmed = line.trim_start();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let Some((keyword, rest)) = split_config_directive(trimmed) else {
            continue;
        };
        if keyword.eq_ignore_ascii_case("host") {
            let tokens = split_ssh_tokens(rest);
            if host_line_explicitly_matches(&tokens, alias) {
                return Ok(true);
            }
        } else if keyword.eq_ignore_ascii_case("include") {
            for pattern in split_ssh_tokens(rest) {
                for included in expand_include_pattern(&pattern, ssh_dir, home) {
                    if ssh_config_defines_host_in(&included, ssh_dir, home, alias, depth + 1, visited)? {
                        return Ok(true);
                    }
                }
            }
        }
    }
    Ok(false)
}

fn split_config_directive(line: &str) -> Option<(&str, &str)> {
    let mut chars = line.char_indices();
    let split_idx = loop {
        match chars.next() {
            Some((idx, ch)) if ch.is_whitespace() || ch == '=' => break idx,
            Some(_) => {}
            None => return None,
        }
    };
    let keyword = &line[..split_idx];
    let rest = line[split_idx..].trim_start_matches(|c: char| c.is_whitespace() || c == '=');
    if keyword.is_empty() || rest.is_empty() {
        return None;
    }
    Some((keyword, rest))
}

fn split_ssh_tokens(input: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut current = String::new();
    let mut in_quotes = false;
    let mut chars = input.chars().peekable();
    while let Some(ch) = chars.next() {
        match ch {
            '"' => in_quotes = !in_quotes,
            '#' if !in_quotes => break,
            c if c.is_whitespace() && !in_quotes => {
                if !current.is_empty() {
                    tokens.push(std::mem::take(&mut current));
                }
            }
            c => current.push(c),
        }
    }
    if !current.is_empty() {
        tokens.push(current);
    }
    tokens
}

/// Returns true if a `Host` directive contains at least one non-catch-all
/// positive pattern matching `alias` and no negated pattern matching `alias`.
fn host_line_explicitly_matches(tokens: &[String], alias: &str) -> bool {
    let mut matched = false;
    for token in tokens {
        if let Some(neg) = token.strip_prefix('!') {
            if ssh_pattern_matches(neg, alias) {
                return false;
            }
        } else if !is_catch_all_pattern(token) && ssh_pattern_matches(token, alias) {
            matched = true;
        }
    }
    matched
}

fn is_catch_all_pattern(pattern: &str) -> bool {
    !pattern.is_empty() && pattern.chars().all(|c| c == '*' || c == '?')
}

/// OpenSSH-style case-insensitive wildcard match supporting `*` and `?`.
fn ssh_pattern_matches(pattern: &str, text: &str) -> bool {
    let p: Vec<char> = pattern.chars().map(|c| c.to_ascii_lowercase()).collect();
    let t: Vec<char> = text.chars().map(|c| c.to_ascii_lowercase()).collect();
    let (mut pi, mut ti) = (0usize, 0usize);
    let mut star_idx: Option<usize> = None;
    let mut match_idx = 0usize;

    while ti < t.len() {
        if pi < p.len() && (p[pi] == '?' || p[pi] == t[ti]) {
            pi += 1;
            ti += 1;
        } else if pi < p.len() && p[pi] == '*' {
            star_idx = Some(pi);
            match_idx = ti;
            pi += 1;
        } else if let Some(star) = star_idx {
            pi = star + 1;
            match_idx += 1;
            ti = match_idx;
        } else {
            return false;
        }
    }
    while pi < p.len() && p[pi] == '*' {
        pi += 1;
    }
    pi == p.len()
}

fn expand_include_pattern(pattern: &str, ssh_dir: &Path, home: Option<&Path>) -> Vec<PathBuf> {
    let expanded = if let Some(rest) = pattern.strip_prefix("~/") {
        let Some(home) = home else {
            return Vec::new();
        };
        home.join(rest)
    } else {
        let path = Path::new(pattern);
        if path.is_absolute() {
            path.to_path_buf()
        } else {
            ssh_dir.join(path)
        }
    };

    if !pattern.contains('*') && !pattern.contains('?') {
        return expanded.is_file().then_some(expanded).into_iter().collect();
    }

    let components: Vec<Component<'_>> = expanded.components().collect();
    let mut current = vec![PathBuf::new()];
    for comp in components {
        match comp {
            Component::Normal(seg) => {
                let seg_str = seg.to_string_lossy();
                let has_glob = seg_str.contains('*') || seg_str.contains('?');
                let mut next = Vec::new();
                for base in &current {
                    if !has_glob {
                        let candidate = base.join(seg);
                        if candidate.exists() {
                            next.push(candidate);
                        }
                        continue;
                    }
                    let Ok(entries) = std::fs::read_dir(base) else {
                        continue;
                    };
                    let allow_hidden = seg_str.starts_with('.');
                    let mut children = Vec::new();
                    for entry in entries.flatten() {
                        if next.len() >= MAX_CONFIG_FILES_VISITED {
                            break;
                        }
                        let name = entry.file_name();
                        let name_str = name.to_string_lossy();
                        if name_str.starts_with('.') && !allow_hidden {
                            continue;
                        }
                        if ssh_pattern_matches(&seg_str, &name_str) {
                            children.push(entry.path());
                        }
                    }
                    children.sort();
                    next.extend(children);
                    next.truncate(MAX_CONFIG_FILES_VISITED);
                }
                current = next;
            }
            other => {
                for base in &mut current {
                    base.push(other.as_os_str());
                }
            }
        }
    }
    current.into_iter().filter(|p| p.is_file()).collect()
}

fn host_still_defined_in_ssh_config(alias: &str) -> Result<bool, String> {
    let Some(home) = user_home_dir() else {
        return Err("Cannot determine home directory to locate ~/.ssh/config".to_string());
    };
    let ssh_dir = home.join(".ssh");
    let config_path = ssh_dir.join("config");
    let mut visited = HashSet::new();
    ssh_config_defines_host_in(&config_path, &ssh_dir, Some(&home), alias, 0, &mut visited)
}

async fn ssh_config_has_remote_forward(alias: &str) -> Result<bool, String> {
    let output = tokio::time::timeout(
        SSH_PROBE_TIMEOUT,
        Command::new("ssh")
            .args(["-G", "--", alias])
            .stdin(Stdio::null())
            .kill_on_drop(true)
            .output(),
    )
    .await
    .map_err(|_| format!("Timed out running `ssh -G -- {alias}`"))?
    .map_err(|error| format!("Failed to run `ssh` (is OpenSSH installed?): {error}"))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!(
            "`ssh -G -- {alias}` failed ({}): {}",
            output.status,
            stderr.trim()
        ));
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    Ok(has_remote_forward_in_ssh_g(&stdout))
}

/// Synchronous `ssh -G` check used only by interactive `--init-config`.
pub fn host_has_remote_forward_sync(alias: &str) -> Result<bool, String> {
    let output = std::process::Command::new("ssh")
        .args(["-G", "--", alias])
        .stdin(Stdio::null())
        .output()
        .map_err(|error| format!("Failed to run `ssh`: {error}"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!(
            "`ssh -G -- {alias}` failed ({}): {}",
            output.status,
            stderr.trim()
        ));
    }
    Ok(has_remote_forward_in_ssh_g(&String::from_utf8_lossy(&output.stdout)))
}

fn has_remote_forward_in_ssh_g(output: &str) -> bool {
    output.lines().any(|line| {
        line.split_whitespace()
            .next()
            .is_some_and(|keyword| keyword.eq_ignore_ascii_case("remoteforward"))
    })
}

fn local_forward_target(listen_addr: SocketAddr) -> String {
    let port = listen_addr.port();
    if listen_addr.ip().is_unspecified() {
        if listen_addr.is_ipv6() {
            format!("[::1]:{port}")
        } else {
            format!("127.0.0.1:{port}")
        }
    } else if listen_addr.is_ipv6() {
        format!("[{}]:{port}", listen_addr.ip())
    } else {
        format!("{}:{port}", listen_addr.ip())
    }
}

fn remote_forward_spec(target: &RemoteForwardTarget, listen_addr: SocketAddr) -> String {
    let local = local_forward_target(listen_addr);
    match target {
        RemoteForwardTarget::Port(port) => format!("127.0.0.1:{port}:{local}"),
        RemoteForwardTarget::Socket(socket) => format!("{socket}:{local}"),
        RemoteForwardTarget::FromSshConfig => String::new(),
    }
}

/// Resolve whether to pass `-R` on the CLI or reuse `RemoteForward` from
/// `~/.ssh/config`. There is intentionally no hidden default port and no
/// coupling to the Hub's local `listen_addr`.
fn effective_remote_forward_target(
    configured_remote_port: Option<u16>,
    configured_remote_socket: Option<&str>,
    ssh_config_has_remote_forward: bool,
) -> Result<RemoteForwardTarget, &'static str> {
    if let Some(socket) = configured_remote_socket {
        return Ok(RemoteForwardTarget::Socket(socket.to_string()));
    }
    if let Some(port) = configured_remote_port {
        return Ok(RemoteForwardTarget::Port(port));
    }
    if ssh_config_has_remote_forward {
        Ok(RemoteForwardTarget::FromSshConfig)
    } else {
        Err("no remote_socket/remote_port in hub.json and no RemoteForward in ~/.ssh/config")
    }
}

fn shell_single_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

/// Build a safe one-shot POSIX shell command that ensures the socket's parent
/// directory exists (with mode 0700 via `umask 077`) and unlinks `<socket_path>`
/// ONLY if it is a real socket file (never a symlink, regular file, or dir).
fn build_stale_socket_cleanup_cmd(socket_path: &str) -> Option<String> {
    let parent = Path::new(socket_path).parent()?;
    let parent_str = parent.to_str()?;
    if parent_str.is_empty() {
        return None;
    }
    let qp = shell_single_quote(parent_str);
    let qs = shell_single_quote(socket_path);
    Some(format!(
        "umask 077 && mkdir -p -- {qp} && {{ {{ test ! -e {qs} && test ! -L {qs}; }} || {{ test ! -L {qs} && test -S {qs} && rm -f -- {qs}; }}; }}"
    ))
}

fn build_ssh_base_options() -> Vec<String> {
    vec![
        "-T".to_string(),
        "-o".to_string(),
        "BatchMode=yes".to_string(),
        "-o".to_string(),
        format!("ConnectTimeout={CONNECT_TIMEOUT_SECS}"),
        "-o".to_string(),
        "ConnectionAttempts=1".to_string(),
        "-o".to_string(),
        format!("ServerAliveInterval={SERVER_ALIVE_INTERVAL_SECS}"),
        "-o".to_string(),
        format!("ServerAliveCountMax={SERVER_ALIVE_COUNT_MAX}"),
        // Rely on encrypted SSH keepalives (~45s detection) instead of
        // spoofable/aggressive OS TCP keepalives that can drop healthy links.
        "-o".to_string(),
        "TCPKeepAlive=no".to_string(),
        // Filebox already compresses chunks and mux frames with zstd/adaptive
        // compression; disabling SSH compression avoids double-compression lag.
        "-o".to_string(),
        "Compression=no".to_string(),
        "-o".to_string(),
        "ForwardAgent=no".to_string(),
        "-o".to_string(),
        "PermitLocalCommand=no".to_string(),
        "-o".to_string(),
        "ControlMaster=no".to_string(),
        "-o".to_string(),
        "ControlPath=none".to_string(),
        "-o".to_string(),
        "ControlPersist=no".to_string(),
    ]
}

fn build_ssh_args(alias: &str, listen_addr: SocketAddr, target: &RemoteForwardTarget) -> Vec<String> {
    let mut args = Vec::with_capacity(28);
    args.push("-N".to_string());
    args.extend(build_ssh_base_options());
    args.push("-o".to_string());
    args.push("ExitOnForwardFailure=yes".to_string());
    if !matches!(target, RemoteForwardTarget::FromSshConfig) {
        args.push("-R".to_string());
        args.push(remote_forward_spec(target, listen_addr));
    }
    args.push("--".to_string());
    args.push(alias.to_string());
    args
}

fn build_ssh_cleanup_args(alias: &str, cleanup_cmd: &str) -> Vec<String> {
    let mut args = build_ssh_base_options();
    args.push("-o".to_string());
    args.push("ClearAllForwardings=yes".to_string());
    args.push("--".to_string());
    args.push(alias.to_string());
    args.push(cleanup_cmd.to_string());
    args
}

async fn cleanup_stale_remote_socket(alias: &str, socket_path: &str) {
    let Some(cmd) = build_stale_socket_cleanup_cmd(socket_path) else {
        tracing::warn!(host = %alias, socket = %socket_path, "Cannot build stale socket cleanup command");
        return;
    };
    let args = build_ssh_cleanup_args(alias, &cmd);
    let mut child = match Command::new("ssh")
        .args(&args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
    {
        Ok(child) => child,
        Err(error) => {
            tracing::warn!(host = %alias, socket = %socket_path, %error, "Failed to spawn SSH socket cleanup");
            return;
        }
    };
    let stderr_task = child.stderr.take().map(|mut stderr| {
        AbortOnDrop(tokio::spawn(async move {
            use tokio::io::AsyncReadExt;
            let mut buf = Vec::with_capacity(512);
            let _ = (&mut stderr)
                .take(MAX_STDERR_LINE_BYTES as u64)
                .read_to_end(&mut buf)
                .await;
            // Drain any remaining stderr so the remote process never blocks on SIGPIPE/EPIPE
            // while keeping Hub memory strictly bounded.
            let _ = tokio::io::copy(&mut stderr, &mut tokio::io::sink()).await;
            buf
        }))
    });
    let wait_res = tokio::time::timeout(CLEANUP_TIMEOUT, child.wait()).await;
    let status = match wait_res {
        Ok(Ok(status)) => status,
        Ok(Err(error)) => {
            tracing::warn!(host = %alias, socket = %socket_path, %error, "Failed waiting for SSH socket cleanup");
            return;
        }
        Err(_) => {
            let _ = child.kill().await;
            let _ = child.wait().await;
            tracing::warn!(host = %alias, socket = %socket_path, timeout_secs = CLEANUP_TIMEOUT.as_secs(), "Timed out cleaning up stale remote SSH Unix socket");
            return;
        }
    };
    let stderr_bytes = if let Some(mut task) = stderr_task {
        tokio::time::timeout(Duration::from_millis(200), &mut task.0)
            .await
            .ok()
            .and_then(|r| r.ok())
            .unwrap_or_default()
    } else {
        Vec::new()
    };
    if status.success() {
        tracing::info!(
            host = %alias,
            socket = %socket_path,
            "Verified remote socket directory and cleared stale socket if present"
        );
    } else {
        let stderr = String::from_utf8_lossy(&stderr_bytes);
        tracing::warn!(
            host = %alias,
            socket = %socket_path,
            %status,
            stderr = %truncate_utf8(stderr.trim(), MAX_STDERR_LINE_BYTES),
            "Remote Unix socket cleanup failed (refusing to delete non-socket or symlink)"
        );
    }
}

fn is_unix_forward_bind_failure(stderr_line: &str) -> bool {
    let lower = stderr_line.to_ascii_lowercase();
    lower.contains("remote port forwarding failed for listen path")
}

fn next_backoff(uptime: Duration, current_backoff: u64) -> (u64, u64) {
    if uptime >= STABLE_CONNECTION_THRESHOLD {
        (INITIAL_BACKOFF_SECS, INITIAL_BACKOFF_SECS)
    } else {
        (
            current_backoff,
            (current_backoff * 2).min(MAX_BACKOFF_SECS),
        )
    }
}

/// Picks a randomized retry delay inside `[max(10, base/2), clamp(base, 10, 60)]`.
/// Progression: 10s -> 10-20s -> 20-40s -> 30-60s (forever, capped at 60s),
/// avoiding rapid `ssh` hammering and thundering-herd retries.
fn retry_delay_secs(base_secs: u64) -> u64 {
    let max = base_secs.clamp(INITIAL_BACKOFF_SECS, MAX_BACKOFF_SECS);
    let min = (max / 2).max(INITIAL_BACKOFF_SECS);
    let span = max - min + 1;
    min + (rand::random::<u64>() % span)
}

fn truncate_utf8(input: &str, max_bytes: usize) -> &str {
    if input.len() <= max_bytes {
        return input;
    }
    let mut end = max_bytes;
    while end > 0 && !input.is_char_boundary(end) {
        end -= 1;
    }
    &input[..end]
}

/// Read at most `max_bytes` of the next line, discarding any overflow bytes
/// up to the newline so a misbehaving child cannot exhaust Hub memory.
async fn read_bounded_line<R>(reader: &mut R, buf: &mut Vec<u8>, max_bytes: usize) -> std::io::Result<usize>
where
    R: tokio::io::AsyncBufRead + Unpin,
{
    buf.clear();
    let mut total = 0usize;
    loop {
        let chunk = reader.fill_buf().await?;
        if chunk.is_empty() {
            return Ok(total);
        }
        let (consumed, done) = match chunk.iter().position(|&b| b == b'\n') {
            Some(pos) => (pos + 1, true),
            None => (chunk.len(), false),
        };
        let room = max_bytes.saturating_sub(buf.len());
        if room > 0 {
            let take = consumed.min(room);
            buf.extend_from_slice(&chunk[..take]);
        }
        reader.consume(consumed);
        total = total.saturating_add(consumed);
        if done {
            return Ok(total);
        }
    }
}

async fn supervise_host(
    entry: ResolvedSshHost,
    listen_addr: SocketAddr,
    mut shutdown_rx: watch::Receiver<bool>,
) {
    let alias = entry.alias;
    let configured_remote_port = entry.remote_port;
    let configured_remote_socket = entry.remote_socket;
    let mut backoff_secs = INITIAL_BACKOFF_SECS;
    let mut logged_mode: Option<RemoteForwardTarget> = None;

    loop {
        if *shutdown_rx.borrow() {
            break;
        }

        // Re-verify the alias is still explicitly declared in ~/.ssh/config so
        // removing a host stops further SSH attempts, and temporary unmounts or
        // edits recover automatically without restarting the Hub. Run on the
        // blocking pool with a timeout so a stalled NFS $HOME never blocks Hub.
        let check_alias = alias.clone();
        let defined_check = tokio::time::timeout(
            SSH_PROBE_TIMEOUT,
            tokio::task::spawn_blocking(move || host_still_defined_in_ssh_config(&check_alias)),
        )
        .await;
        let defined = match defined_check {
            Ok(Ok(result)) => result,
            Ok(Err(join_error)) => Err(format!("SSH config check task failed: {join_error}")),
            Err(_) => Err("Timed out reading ~/.ssh/config".to_string()),
        };
        match defined {
            Ok(true) => {}
            Ok(false) => {
                let delay = retry_delay_secs(backoff_secs);
                tracing::warn!(
                    host = %alias,
                    retry_in_secs = delay,
                    base_secs = backoff_secs,
                    "SSH host alias is no longer defined in ~/.ssh/config; waiting before recheck"
                );
                if wait_for_retry(&mut shutdown_rx, delay).await {
                    break;
                }
                backoff_secs = (backoff_secs * 2).min(MAX_BACKOFF_SECS);
                continue;
            }
            Err(error) => {
                let delay = retry_delay_secs(backoff_secs);
                tracing::warn!(
                    host = %alias,
                    %error,
                    retry_in_secs = delay,
                    base_secs = backoff_secs,
                    "Failed to read ~/.ssh/config for host; retrying"
                );
                if wait_for_retry(&mut shutdown_rx, delay).await {
                    break;
                }
                backoff_secs = (backoff_secs * 2).min(MAX_BACKOFF_SECS);
                continue;
            }
        }

        // Re-check effective RemoteForward inside this host's own loop so a
        // missing ssh binary or per-host config error never blocks startup or
        // other hosts, and edits to ~/.ssh/config take effect on reconnect.
        let has_remote_forward = match ssh_config_has_remote_forward(&alias).await {
            Ok(value) => value,
            Err(error) => {
                let delay = retry_delay_secs(backoff_secs);
                tracing::warn!(
                    host = %alias,
                    %error,
                    retry_in_secs = delay,
                    base_secs = backoff_secs,
                    "Failed to inspect SSH config for host; retrying"
                );
                if wait_for_retry(&mut shutdown_rx, delay).await {
                    break;
                }
                backoff_secs = (backoff_secs * 2).min(MAX_BACKOFF_SECS);
                continue;
            }
        };
        let target = match effective_remote_forward_target(
            configured_remote_port,
            configured_remote_socket.as_deref(),
            has_remote_forward,
        ) {
            Ok(value) => value,
            Err(reason) => {
                let delay = retry_delay_secs(backoff_secs);
                tracing::warn!(
                    host = %alias,
                    retry_in_secs = delay,
                    base_secs = backoff_secs,
                    "{reason}; skipping attempt until a remote socket or port is configured"
                );
                if wait_for_retry(&mut shutdown_rx, delay).await {
                    break;
                }
                backoff_secs = (backoff_secs * 2).min(MAX_BACKOFF_SECS);
                continue;
            }
        };
        if (configured_remote_port.is_some() || configured_remote_socket.is_some())
            && has_remote_forward
        {
            tracing::warn!(
                host = %alias,
                "~/.ssh/config also defines RemoteForward; adding explicit hub.json forward alongside it"
            );
        }
        if logged_mode.as_ref() != Some(&target) {
            match &target {
                RemoteForwardTarget::Port(_) | RemoteForwardTarget::Socket(_) => {
                    tracing::info!(
                        host = %alias,
                        forward = %remote_forward_spec(&target, listen_addr),
                        "Starting SSH reverse tunnel"
                    );
                }
                RemoteForwardTarget::FromSshConfig => {
                    tracing::info!(
                        host = %alias,
                        "Starting SSH tunnel using RemoteForward from ~/.ssh/config"
                    );
                }
            }
            logged_mode = Some(target.clone());
        }

        let args = build_ssh_args(&alias, listen_addr, &target);
        let started = Instant::now();
        let mut child = match Command::new("ssh")
            .args(&args)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
        {
            Ok(child) => child,
            Err(error) => {
                let delay = retry_delay_secs(backoff_secs);
                tracing::warn!(
                    host = %alias,
                    %error,
                    retry_in_secs = delay,
                    base_secs = backoff_secs,
                    "Failed to spawn ssh tunnel"
                );
                if wait_for_retry(&mut shutdown_rx, delay).await {
                    break;
                }
                backoff_secs = (backoff_secs * 2).min(MAX_BACKOFF_SECS);
                continue;
            }
        };

        let forward_bind_failed = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let stderr_task = child.stderr.take().map(|stderr| {
            let log_alias = alias.clone();
            let flag = forward_bind_failed.clone();
            AbortOnDrop(tokio::spawn(async move {
                let mut reader = BufReader::new(stderr);
                let mut buf = Vec::with_capacity(512);
                loop {
                    match read_bounded_line(&mut reader, &mut buf, MAX_STDERR_LINE_BYTES).await {
                        Ok(0) | Err(_) => break,
                        Ok(_) => {
                            let line = String::from_utf8_lossy(&buf);
                            let trimmed = line.trim_end_matches(['\r', '\n']);
                            if !trimmed.is_empty() {
                                if is_unix_forward_bind_failure(trimmed) {
                                    flag.store(true, std::sync::atomic::Ordering::Release);
                                }
                                tracing::warn!(
                                    host = %log_alias,
                                    "ssh: {}",
                                    truncate_utf8(trimmed, MAX_STDERR_LINE_BYTES)
                                );
                            }
                        }
                    }
                }
            }))
        });

        let exited_normally = tokio::select! {
            status = child.wait() => {
                let uptime = started.elapsed();
                match status {
                    Ok(exit) => {
                        tracing::warn!(
                            host = %alias,
                            status = %exit,
                            uptime_secs = uptime.as_secs(),
                            "SSH tunnel exited"
                        );
                    }
                    Err(error) => {
                        tracing::warn!(
                            host = %alias,
                            %error,
                            uptime_secs = uptime.as_secs(),
                            "SSH tunnel wait failed"
                        );
                    }
                }
                Some(uptime)
            }
            _ = wait_for_shutdown(&mut shutdown_rx) => {
                let _ = child.kill().await;
                let _ = child.wait().await;
                tracing::info!(host = %alias, "Stopped SSH tunnel");
                None
            }
        };

        if let Some(mut task) = stderr_task {
            let handle = &mut task.0;
            let _ = tokio::time::timeout(Duration::from_millis(200), handle).await;
            // AbortOnDrop guarantees the stderr reader never leaks if a child
            // process inherited the pipe and keeps it open past exit/shutdown.
        }

        let Some(uptime) = exited_normally else {
            break;
        };
        if *shutdown_rx.borrow() {
            break;
        }

        // Only clean up a stale Unix socket (and ensure its parent dir exists
        // with mode 0700) after an actual forwarding bind failure rather than
        // blindly before every connect. Note: `test -S` cannot distinguish a
        // stale socket from a live listener, so each remote_socket path must
        // only be used by a single Hub instance.
        if forward_bind_failed.load(std::sync::atomic::Ordering::Acquire) {
            if let RemoteForwardTarget::Socket(socket_path) = &target {
                let stopped = tokio::select! {
                    biased;
                    _ = wait_for_shutdown(&mut shutdown_rx) => true,
                    _ = cleanup_stale_remote_socket(&alias, socket_path) => false,
                };
                if stopped || *shutdown_rx.borrow() {
                    break;
                }
            }
        }

        let (base, next) = next_backoff(uptime, backoff_secs);
        let delay = retry_delay_secs(base);
        backoff_secs = next;
        tracing::info!(
            host = %alias,
            retry_in_secs = delay,
            base_secs = base,
            uptime_secs = uptime.as_secs(),
            stable = uptime >= STABLE_CONNECTION_THRESHOLD,
            "Reconnecting SSH tunnel"
        );
        if wait_for_retry(&mut shutdown_rx, delay).await {
            break;
        }
    }
}

async fn wait_for_shutdown(shutdown_rx: &mut watch::Receiver<bool>) {
    let _ = shutdown_rx.wait_for(|&stopped| stopped).await;
}

async fn wait_for_retry(shutdown_rx: &mut watch::Receiver<bool>, delay_secs: u64) -> bool {
    if *shutdown_rx.borrow() {
        return true;
    }
    let sleep = tokio::time::sleep(Duration::from_secs(delay_secs));
    tokio::select! {
        biased;
        _ = wait_for_shutdown(shutdown_rx) => true,
        _ = sleep => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn alias_syntax_accepts_plain_ssh_config_names() {
        assert!(validate_alias_syntax("cluster-a").is_ok());
        assert!(validate_alias_syntax("gpu_01.internal").is_ok());
        assert!(validate_alias_syntax("lab").is_ok());
    }

    #[test]
    fn alias_syntax_rejects_flags_empty_and_metacharacters() {
        for bad in ["", " ", "-oProxyCommand=id", "host name", "a/b", "gpu-*", "a\nb", "a[0]"] {
            assert!(validate_alias_syntax(bad).is_err(), "expected '{bad}' to be rejected");
        }
    }

    #[test]
    fn host_matching_ignores_catch_all_and_respects_negation() {
        assert!(!host_line_explicitly_matches(&["*".into()], "cluster-a"));
        assert!(!host_line_explicitly_matches(&["**".into()], "cluster-a"));
        assert!(host_line_explicitly_matches(&["cluster-a".into(), "cluster-b".into()], "cluster-b"));
        assert!(host_line_explicitly_matches(&["cluster-*".into()], "cluster-gpu"));
        assert!(!host_line_explicitly_matches(
            &["cluster-*".into(), "!cluster-bastion".into()],
            "cluster-bastion"
        ));
    }

    #[test]
    fn validate_ssh_hosts_reads_config_and_includes_and_rejects_missing() {
        let dir = tempfile::tempdir().unwrap();
        let ssh_dir = dir.path().join(".ssh");
        let conf_d = ssh_dir.join("config.d");
        std::fs::create_dir_all(&conf_d).unwrap();
        let config_path = ssh_dir.join("config");
        std::fs::write(
            &config_path,
            "Host *\n  ServerAliveInterval 60\n\nInclude config.d/*.conf\n\nHost=cluster-a backup-a\n  HostName 10.0.0.1\n",
        )
        .unwrap();
        std::fs::write(
            conf_d.join("work.conf"),
            "Host cluster-b\n  HostName 10.0.0.2\n",
        )
        .unwrap();

        let ok = validate_ssh_hosts_in(
            &["cluster-a".into(), "cluster-b".into(), "cluster-a".into()],
            &config_path,
            &ssh_dir,
            Some(dir.path()),
        )
        .unwrap();
        assert_eq!(ok, vec!["cluster-a", "cluster-b"]);

        let missing = validate_ssh_hosts_in(
            &["not-configured".into()],
            &config_path,
            &ssh_dir,
            Some(dir.path()),
        )
        .unwrap_err();
        assert!(missing.contains("not-configured"));

        let empty = validate_ssh_hosts_in(&[], &config_path, &ssh_dir, Some(dir.path())).unwrap();
        assert!(empty.is_empty());
    }

    #[test]
    fn filter_valid_ssh_host_entries_skips_invalid_zero_port_conflicts_and_duplicates() {
        let filtered = filter_valid_ssh_host_entries(&[
            SshHostEntry::Name("".into()),
            SshHostEntry::Name("-bad-flag".into()),
            SshHostEntry::WithTarget {
                host: "good-a".into(),
                remote_port: Some(0),
                remote_socket: None,
            },
            SshHostEntry::WithTarget {
                host: "both-set".into(),
                remote_port: Some(28983),
                remote_socket: Some("/home/me/.local/share/filebox/hub.sock".into()),
            },
            SshHostEntry::WithTarget {
                host: "bad-sock".into(),
                remote_port: None,
                remote_socket: Some("~/.local/share/filebox/hub.sock".into()),
            },
            SshHostEntry::Name("good-a".into()),
            SshHostEntry::WithTarget {
                host: "Good-A".into(),
                remote_port: Some(28983),
                remote_socket: None,
            },
            SshHostEntry::WithTarget {
                host: "good-b".into(),
                remote_port: Some(28983),
                remote_socket: None,
            },
            SshHostEntry::WithTarget {
                host: "good-sock".into(),
                remote_port: None,
                remote_socket: Some("/home/me/.local/share/filebox/hub.sock".into()),
            },
        ]);
        assert_eq!(
            filtered,
            vec![
                ResolvedSshHost {
                    alias: "good-a".into(),
                    remote_port: None,
                    remote_socket: None,
                },
                ResolvedSshHost {
                    alias: "good-b".into(),
                    remote_port: Some(28983),
                    remote_socket: None,
                },
                ResolvedSshHost {
                    alias: "good-sock".into(),
                    remote_port: None,
                    remote_socket: Some("/home/me/.local/share/filebox/hub.sock".into()),
                },
            ]
        );
    }

    #[test]
    fn validate_remote_socket_path_enforces_safety_and_length() {
        assert_eq!(
            validate_remote_socket_path(" /home/me/.local/share/filebox/hub.sock ").unwrap(),
            "/home/me/.local/share/filebox/hub.sock"
        );
        for bad in [
            "",
            "relative/hub.sock",
            "~/.local/share/filebox/hub.sock",
            "/home/me/dir/",
            "/home/me/../other/hub.sock",
            "/home/me/bad:name.sock",
            "/home/me/bad\nname.sock",
        ] {
            assert!(
                validate_remote_socket_path(bad).is_err(),
                "expected '{bad}' to be rejected"
            );
        }
        let too_long = format!("/{}", "a".repeat(MAX_UNIX_SOCKET_PATH_BYTES));
        assert!(validate_remote_socket_path(&too_long).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn stale_socket_cleanup_creates_private_dir_and_only_removes_real_sockets() {
        use std::os::unix::fs::PermissionsExt;
        use std::os::unix::net::UnixListener;

        let dir = tempfile::tempdir().unwrap();
        let nested = dir.path().join("private").join("filebox");
        let sock = nested.join("hub.sock");
        let cmd = build_stale_socket_cleanup_cmd(sock.to_str().unwrap()).unwrap();

        // Missing parent dir gets created with mode 0700.
        let status = std::process::Command::new("sh")
            .args(["-c", &cmd])
            .status()
            .unwrap();
        assert!(status.success());
        let mode = std::fs::metadata(&nested).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o700);

        // Real stale socket gets removed.
        {
            let listener = UnixListener::bind(&sock).unwrap();
            drop(listener);
        }
        assert!(sock.exists());
        let status = std::process::Command::new("sh")
            .args(["-c", &cmd])
            .status()
            .unwrap();
        assert!(status.success());
        assert!(!sock.exists());

        // Regular file is NOT touched and returns failure.
        std::fs::write(&sock, b"keep-me").unwrap();
        let status = std::process::Command::new("sh")
            .args(["-c", &cmd])
            .status()
            .unwrap();
        assert!(!status.success());
        assert_eq!(std::fs::read(&sock).unwrap(), b"keep-me");
        std::fs::remove_file(&sock).unwrap();

        // Symlink to a real socket is NOT touched and returns failure.
        let real_other = dir.path().join("other.sock");
        let _listener = UnixListener::bind(&real_other).unwrap();
        std::os::unix::fs::symlink(&real_other, &sock).unwrap();
        let status = std::process::Command::new("sh")
            .args(["-c", &cmd])
            .status()
            .unwrap();
        assert!(!status.success());
        assert!(std::fs::symlink_metadata(&sock).unwrap().file_type().is_symlink());
        assert!(real_other.exists());
        std::fs::remove_file(&sock).unwrap();

        // Dangling symlink is NOT touched and returns failure.
        std::os::unix::fs::symlink(dir.path().join("missing"), &sock).unwrap();
        let status = std::process::Command::new("sh")
            .args(["-c", &cmd])
            .status()
            .unwrap();
        assert!(!status.success());
        assert!(std::fs::symlink_metadata(&sock).unwrap().file_type().is_symlink());
    }

    #[test]
    fn ssh_g_remote_forward_detection_matches_configured_entries() {
        assert!(!has_remote_forward_in_ssh_g("hostname example.com\nport 22\n"));
        assert!(has_remote_forward_in_ssh_g(
            "hostname example.com\nremoteforward [127.0.0.1]:28983 [127.0.0.1]:3000\n"
        ));
        assert!(has_remote_forward_in_ssh_g(
            "hostname example.com\nRemoteForward\t28983 localhost:3000\n"
        ));
    }

    #[tokio::test]
    async fn read_bounded_line_caps_memory_and_advances_to_newline() {
        let input = b"abcdefghij\nnext\n";
        let mut reader = BufReader::new(&input[..]);
        let mut buf = Vec::new();

        let n1 = read_bounded_line(&mut reader, &mut buf, 4).await.unwrap();
        assert_eq!(n1, 11);
        assert_eq!(&buf, b"abcd");

        let n2 = read_bounded_line(&mut reader, &mut buf, 4).await.unwrap();
        assert_eq!(n2, 5);
        assert_eq!(&buf, b"next");

        let n3 = read_bounded_line(&mut reader, &mut buf, 4).await.unwrap();
        assert_eq!(n3, 0);
    }

    #[test]
    fn oversized_ssh_config_is_rejected_without_reading_unbounded_file() {
        let dir = tempfile::tempdir().unwrap();
        let ssh_dir = dir.path().join(".ssh");
        std::fs::create_dir_all(&ssh_dir).unwrap();
        let config_path = ssh_dir.join("config");
        let file = std::fs::File::create(&config_path).unwrap();
        file.set_len(MAX_CONFIG_FILE_BYTES + 1).unwrap();

        let mut visited = HashSet::new();
        let err = ssh_config_defines_host_in(
            &config_path,
            &ssh_dir,
            Some(dir.path()),
            "cluster-a",
            0,
            &mut visited,
        )
        .unwrap_err();
        assert!(err.contains("exceeds"));
    }

    #[test]
    fn effective_remote_forward_target_requires_explicit_socket_port_or_remote_forward() {
        assert!(effective_remote_forward_target(None, None, false).is_err());
        assert_eq!(
            effective_remote_forward_target(None, None, true),
            Ok(RemoteForwardTarget::FromSshConfig)
        );
        assert_eq!(
            effective_remote_forward_target(Some(28983), None, false),
            Ok(RemoteForwardTarget::Port(28983))
        );
        assert_eq!(
            effective_remote_forward_target(None, Some("/home/me/hub.sock"), false),
            Ok(RemoteForwardTarget::Socket("/home/me/hub.sock".into()))
        );
    }

    #[test]
    fn build_ssh_args_handles_port_socket_and_ssh_config_forward() {
        let addr: SocketAddr = "0.0.0.0:3000".parse().unwrap();
        let with_custom_r =
            build_ssh_args("cluster-a", addr, &RemoteForwardTarget::Port(28983));
        for expected in [
            "-N",
            "-T",
            "BatchMode=yes",
            "ExitOnForwardFailure=yes",
            "ConnectTimeout=15",
            "ConnectionAttempts=1",
            "ServerAliveInterval=15",
            "ServerAliveCountMax=3",
            "TCPKeepAlive=no",
            "Compression=no",
            "ForwardAgent=no",
            "PermitLocalCommand=no",
            "ControlMaster=no",
            "ControlPath=none",
            "ControlPersist=no",
        ] {
            assert!(
                with_custom_r.iter().any(|a| a == expected),
                "missing expected ssh arg '{expected}' in {with_custom_r:?}"
            );
        }
        let r_idx = with_custom_r.iter().position(|a| a == "-R").unwrap();
        assert_eq!(with_custom_r[r_idx + 1], "127.0.0.1:28983:127.0.0.1:3000");
        assert_eq!(&with_custom_r[with_custom_r.len() - 2..], &["--", "cluster-a"]);

        let with_sock = build_ssh_args(
            "cluster-a",
            addr,
            &RemoteForwardTarget::Socket("/home/me/hub.sock".into()),
        );
        let r_idx = with_sock.iter().position(|a| a == "-R").unwrap();
        assert_eq!(with_sock[r_idx + 1], "/home/me/hub.sock:127.0.0.1:3000");

        let cleanup_args = build_ssh_cleanup_args("cluster-a", "true");
        assert!(cleanup_args.iter().any(|a| a == "ClearAllForwardings=yes"));
        assert!(!cleanup_args.iter().any(|a| a == "-R"));
        assert_eq!(&cleanup_args[cleanup_args.len() - 3..], &["--", "cluster-a", "true"]);

        let without_r = build_ssh_args("cluster-a", addr, &RemoteForwardTarget::FromSshConfig);
        assert!(!without_r.iter().any(|a| a == "-R"));
        assert_eq!(&without_r[without_r.len() - 2..], &["--", "cluster-a"]);
        assert!(is_unix_forward_bind_failure(
            "Error: remote port forwarding failed for listen path /home/me/hub.sock"
        ));
        assert!(is_unix_forward_bind_failure(
            "Warning: remote port forwarding failed for listen path /home/me/hub.sock"
        ));
        assert!(!is_unix_forward_bind_failure(
            "Error: remote port forwarding failed for listen port 28983"
        ));
        assert!(!is_unix_forward_bind_failure("Permission denied (publickey)."));
        assert_eq!(shell_single_quote("/home/o'neil/hub.sock"), "'/home/o'\\''neil/hub.sock'");
        assert!(CLEANUP_TIMEOUT > Duration::from_secs(CONNECT_TIMEOUT_SECS));
    }

    #[test]
    fn retry_delay_is_bounded_between_10s_and_60s() {
        for _ in 0..32 {
            assert_eq!(retry_delay_secs(10), 10);
            let d20 = retry_delay_secs(20);
            assert!((10..=20).contains(&d20), "unexpected delay {d20}");
            let d40 = retry_delay_secs(40);
            assert!((20..=40).contains(&d40), "unexpected delay {d40}");
            let d60 = retry_delay_secs(60);
            assert!((30..=60).contains(&d60), "unexpected delay {d60}");
            let d120 = retry_delay_secs(120);
            assert!((30..=60).contains(&d120), "unexpected delay {d120}");
        }
    }

    #[tokio::test]
    async fn wait_for_retry_exits_immediately_when_shutdown_already_set() {
        let (tx, mut rx) = watch::channel(false);
        tx.send(true).unwrap();
        assert!(wait_for_retry(&mut rx, 60).await);
    }

    #[tokio::test]
    async fn shutdown_aborts_tasks_that_ignore_signal_past_deadline() {
        let (tx, _rx) = watch::channel(false);
        let (dropped_tx, dropped_rx) = tokio::sync::oneshot::channel::<()>();
        let task = tokio::spawn(async move {
            struct NotifyOnDrop(Option<tokio::sync::oneshot::Sender<()>>);
            impl Drop for NotifyOnDrop {
                fn drop(&mut self) {
                    if let Some(tx) = self.0.take() {
                        let _ = tx.send(());
                    }
                }
            }
            let _guard = NotifyOnDrop(Some(dropped_tx));
            std::future::pending::<()>().await;
        });
        let supervisor = SshSupervisor {
            shutdown: tx,
            tasks: vec![task],
        };
        supervisor.shutdown().await;
        tokio::time::timeout(Duration::from_secs(1), dropped_rx)
            .await
            .expect("shutdown must abort hung tasks so drop guards run")
            .unwrap();
    }

    #[test]
    fn local_forward_target_handles_unspecified_and_ipv6() {
        assert_eq!(local_forward_target("0.0.0.0:8983".parse().unwrap()), "127.0.0.1:8983");
        assert_eq!(local_forward_target("192.168.1.5:8983".parse().unwrap()), "192.168.1.5:8983");
        assert_eq!(local_forward_target("[::]:8983".parse().unwrap()), "[::1]:8983");
        assert_eq!(local_forward_target("[::1]:8983".parse().unwrap()), "[::1]:8983");
    }

    #[test]
    fn next_backoff_resets_after_stable_connection_and_caps() {
        assert_eq!(next_backoff(Duration::from_secs(30), 40), (10, 10));
        assert_eq!(next_backoff(Duration::from_secs(5), 10), (10, 20));
        assert_eq!(next_backoff(Duration::from_secs(5), 40), (40, 60));
        assert_eq!(next_backoff(Duration::from_secs(5), 60), (60, 60));
    }

    #[test]
    fn split_config_directive_supports_whitespace_and_equals() {
        assert_eq!(split_config_directive("Host foo bar"), Some(("Host", "foo bar")));
        assert_eq!(split_config_directive("Host=foo"), Some(("Host", "foo")));
        assert_eq!(split_config_directive("Host = foo"), Some(("Host", "foo")));
        assert_eq!(split_config_directive("OnlyKeyword"), None);
    }
}

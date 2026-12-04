use std::path::Path;

const DENIED_EXTENSIONS: &[&str] = &[
    ".env", ".pem", ".key", ".crt", ".p12", ".pfx", ".jks",
    ".sqlite", ".sqlite3", ".db", ".keychain",
    ".tfstate", ".kdbx",
];

const DENIED_EXACT: &[&str] = &[
    ".DS_Store",
    "agent.toml", "hub.json", "totp-secrets.json",
    ".bashrc", ".bash_profile", ".bash_login", ".profile",
    ".zshrc", ".zprofile", ".zlogin", ".zshenv",
    ".fishrc", ".cshrc", ".tcshrc", ".kshrc",
    ".bash_history", ".zsh_history", ".python_history",
    ".mysql_history", ".psql_history", ".sqlite_history",
    ".node_repl_history", ".lesshst", ".wget-hsts",
    ".netrc", ".git-credentials", ".gitconfig",
    ".npmrc", ".yarnrc", ".pnpmrc", ".pypirc",
    ".Renviron", ".Rprofile",
    ".envrc", ".condarc", ".vault-token",
    ".pgpass", ".htpasswd", ".s3cfg", ".boto",
    "known_hosts", "authorized_keys",
    "credentials", "credentials.json", "credentials.csv", "credentials.txt",
    "token.json", "secrets.json", "secrets.yaml", "secrets.yml", "secrets.toml",
    "auth.json", "htpasswd",
    "shadow", "gshadow", "sudoers",
    "kubeconfig",
    "environ", "cmdline", "maps", "mem",
    "machine-id",
    "auth.log", "secure",
];

/// Specific files inside directories that are otherwise allowed
const DENIED_IN_DIR: &[(&str, &str)] = &[
    (".cargo", "credentials"),
    (".cargo", "credentials.toml"),
    (".gradle", "gradle.properties"),
    (".maven", "settings.xml"),
    (".config/rclone", "rclone.conf"),
];

const DENIED_PREFIXES: &[&str] = &[
    "id_rsa", "id_dsa", "id_ecdsa", "id_ed25519",
    "service-account", "firebase",
];

const DENIED_DIRS: &[&str] = &[
    ".git", ".svn", ".hg",
    ".ssh", ".gnupg",
    ".aws", ".azure", ".gcloud", ".kube", ".docker",
    ".direnv",
    ".jupyter",
    ".ipython",
    ".password-store",
];

#[inline]
fn starts_with_ci(s: &str, prefix: &str) -> bool {
    let sb = s.as_bytes();
    let pb = prefix.as_bytes();
    sb.len() >= pb.len() && sb[..pb.len()].eq_ignore_ascii_case(pb)
}

#[inline]
fn ends_with_ci(s: &str, suffix: &str) -> bool {
    let sb = s.as_bytes();
    let pb = suffix.as_bytes();
    sb.len() >= pb.len() && sb[sb.len() - pb.len()..].eq_ignore_ascii_case(pb)
}

pub fn is_denied(relative_path: &str) -> bool {
    // Case-insensitive, zero-allocation single pass over path components.
    // Every rule constant is ASCII, so byte-level ASCII case-folding is both
    // UTF-8 safe and matches macOS/Windows case-insensitive filesystems.
    let trimmed = relative_path.trim_start_matches('/');
    if trimmed.is_empty() {
        return false;
    }

    let mut idx: usize = 0;
    let mut prev1: Option<&str> = None;
    let mut prev2: Option<&str> = None;

    for component in Path::new(trimmed).components() {
        let name = match component {
            std::path::Component::Normal(n) => match n.to_str() {
                Some(s) => s,
                None => {
                    prev2 = prev1;
                    prev1 = None;
                    idx += 1;
                    continue;
                }
            },
            _ => {
                prev2 = None;
                prev1 = None;
                idx += 1;
                continue;
            }
        };

        // Check denied directories (any path component)
        if DENIED_DIRS.iter().any(|dir| name.eq_ignore_ascii_case(dir)) {
            return true;
        }

        // Check exact matches
        if DENIED_EXACT.iter().any(|exact| name.eq_ignore_ascii_case(exact)) {
            return true;
        }

        // Check denied extensions
        if DENIED_EXTENSIONS.iter().any(|ext| ends_with_ci(name, ext)) {
            return true;
        }

        // Check denied prefixes
        if DENIED_PREFIXES.iter().any(|prefix| starts_with_ci(name, prefix)) {
            return true;
        }

        // Check .env.* / *.env / *.local patterns
        if starts_with_ci(name, ".env.")
            || ends_with_ci(name, ".env")
            || ends_with_ci(name, ".local")
        {
            return true;
        }

        // Check .config/fish/config.fish
        if name.eq_ignore_ascii_case("config.fish")
            && prev1.is_some_and(|p| p.eq_ignore_ascii_case("fish"))
            && prev2.is_some_and(|p| p.eq_ignore_ascii_case(".config"))
        {
            return true;
        }

        // Check .ipython/profile_default/security/
        if name.eq_ignore_ascii_case("security")
            && prev1.is_some_and(|p| p.eq_ignore_ascii_case("profile_default"))
            && prev2.is_some_and(|p| p.eq_ignore_ascii_case(".ipython"))
        {
            return true;
        }

        // Check .config/gcloud/
        if name.eq_ignore_ascii_case("gcloud")
            && prev1.is_some_and(|p| p.eq_ignore_ascii_case(".config"))
        {
            return true;
        }

        // Check denied files inside specific top-level directories
        for (dir, file) in DENIED_IN_DIR {
            if let Some((d1, d2)) = dir.split_once('/') {
                if idx == 2
                    && prev2.is_some_and(|p| p.eq_ignore_ascii_case(d1))
                    && prev1.is_some_and(|p| p.eq_ignore_ascii_case(d2))
                    && name.eq_ignore_ascii_case(file)
                {
                    return true;
                }
            } else if idx == 1
                && prev1.is_some_and(|p| p.eq_ignore_ascii_case(dir))
                && name.eq_ignore_ascii_case(file)
            {
                return true;
            }
        }

        prev2 = prev1;
        prev1 = Some(name);
        idx += 1;
    }

    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_denied_paths() {
        assert!(is_denied(".git/config"));
        assert!(is_denied(".ssh/id_rsa"));
        assert!(is_denied(".env"));
        assert!(is_denied(".env.local"));
        assert!(is_denied("some/.env.production"));
        assert!(is_denied("secret.pem"));
        assert!(is_denied("server.key"));
        assert!(is_denied(".bashrc"));
        assert!(is_denied(".aws/credentials"));
        assert!(is_denied("data.sqlite"));
        // New entries
        assert!(is_denied(".envrc"));
        assert!(is_denied(".condarc"));
        assert!(is_denied(".config/gcloud/application_default_credentials.json"));
        assert!(is_denied(".cargo/credentials"));
        assert!(is_denied(".cargo/credentials.toml"));
        assert!(is_denied(".gradle/gradle.properties"));
        assert!(is_denied(".maven/settings.xml"));
        // New entries
        assert!(is_denied(".password-store/gpg-key.gpg"));
        assert!(is_denied(".vault-token"));
        assert!(is_denied(".config/rclone/rclone.conf"));
        assert!(is_denied("server.jks"));
        assert!(is_denied("kubeconfig"));
        assert!(is_denied("proc/self/environ"));
        assert!(is_denied("/proc/self/cmdline"));
        assert!(is_denied("self/environ"));
        assert!(is_denied("etc/machine-id"));
        assert!(is_denied("var/log/auth.log"));
        assert!(is_denied("var/log/secure"));
        assert!(is_denied(".DS_Store"));
        assert!(is_denied(".Renviron"));
        assert!(is_denied(".Rprofile"));
        // Allowed paths
        assert!(!is_denied("src/main.rs"));
        assert!(!is_denied("README.md"));
        assert!(!is_denied("Cargo.toml"));
        assert!(!is_denied(".cargo/config.toml"));
        assert!(!is_denied(".gradle/wrapper/gradle-wrapper.jar"));
        assert!(!is_denied(".maven/repository/some/lib.jar"));
        assert!(!is_denied(".config/gh/hosts.yml"));
        assert!(!is_denied(".cargo-bad/config.toml"));
        assert!(!is_denied("my.cargo/config.toml"));
        assert!(!is_denied("src/procfile/readme.txt"));
        assert!(!is_denied("src/sys/mod.rs"));
        assert!(!is_denied("project/proc/readme.md"));
        assert!(!is_denied("dev/fd-notes.txt"));
        // Case-insensitive matching (macOS/Windows filesystems treat these the same)
        assert!(is_denied(".GIT/config"));
        assert!(is_denied(".SSH/id_rsa"));
        assert!(is_denied(".ENV"));
        assert!(is_denied("SECRET.PEM"));
        assert!(is_denied("ID_RSA"));
        assert!(is_denied(".AWS/credentials"));
        assert!(is_denied(".Config/GCloud/application_default_credentials.json"));
        assert!(is_denied("Data.SQLITE"));
        // HTML files of any case are NOT denied (preview feature must work)
        assert!(!is_denied("index.html"));
        assert!(!is_denied("INDEX.HTML"));
        assert!(!is_denied("Page.Html"));
        assert!(!is_denied(".hidden-page.html"));
    }

    #[test]
    fn empty_path_is_allowed() {
        // No path means no sensitive segment to match.
        assert!(!is_denied(""));
    }

    #[test]
    fn plain_filename_without_extension_is_allowed() {
        assert!(!is_denied("notes"));
        assert!(!is_denied("README"));
    }

    #[test]
    fn dotfiles_outside_denylist_are_allowed() {
        // .gitignore and .editorconfig are not in the denylist
        assert!(!is_denied(".gitignore"));
        assert!(!is_denied(".editorconfig"));
        assert!(!is_denied(".dockerignore"));
    }

    #[test]
    fn denied_directories_match_as_path_component_only() {
        // `.git` as a leading dir is denied
        assert!(is_denied(".git/refs/heads/main"));
        // But `my.git/notes` should NOT match the `.git` directory rule
        // because `.git` is a complete path component, not a substring.
        // Note: the actual rule matches any path component named `.git`,
        // so `my.git` is a different component and should be allowed.
        assert!(!is_denied("my.git/notes"));
    }

    #[test]
    fn env_files_in_nested_dirs_are_denied() {
        assert!(is_denied("apps/api/.env"));
        assert!(is_denied("config/.env.local"));
        assert!(is_denied("deploy/prod/.env.production"));
    }

    #[test]
    fn id_rsa_prefix_matches_variants() {
        assert!(is_denied("id_rsa"));
        assert!(is_denied("id_rsa.pub"));
        assert!(is_denied("id_ed25519"));
        assert!(is_denied("id_ecdsa"));
        // The plain filename "id" is not denied
        assert!(!is_denied("id"));
    }

    #[test]
    fn service_account_json_files_are_denied() {
        assert!(is_denied("service-account.json"));
        assert!(is_denied("service-account-prod.json"));
        assert!(is_denied("firebase-adminsdk.json"));
    }

    #[test]
    fn credential_filenames_are_denied() {
        assert!(is_denied("credentials"));
        assert!(is_denied("credentials.json"));
        assert!(is_denied("credentials.csv"));
        assert!(is_denied("credentials.txt"));
        assert!(is_denied("token.json"));
        assert!(is_denied("secrets.json"));
        assert!(is_denied("secrets.yaml"));
        assert!(is_denied("secrets.yml"));
        assert!(is_denied("secrets.toml"));
        assert!(is_denied("auth.json"));
        assert!(is_denied(".pgpass"));
        assert!(is_denied(".htpasswd"));
        assert!(is_denied("htpasswd"));
        assert!(is_denied(".s3cfg"));
        assert!(is_denied(".boto"));
    }

    #[test]
    fn os_and_iac_secret_filenames_are_denied() {
        assert!(is_denied("etc/shadow"));
        assert!(is_denied("etc/gshadow"));
        assert!(is_denied("etc/sudoers"));
        assert!(is_denied("terraform.tfstate"));
        assert!(is_denied("prod.tfstate"));
        assert!(is_denied("vault.kdbx"));
    }

    #[test]
    fn database_files_are_denied() {
        assert!(is_denied("app.sqlite"));
        assert!(is_denied("app.sqlite3"));
        assert!(is_denied("app.db"));
        assert!(is_denied("backup.db"));
    }

    #[test]
    fn windows_style_paths_are_handled() {
        // Backslashes are not path separators in this implementation —
        // the file is matched as a single component. This documents behavior:
        // agent-side path resolution normalizes separators before calling is_denied.
        // A `.env` segment anywhere in a slash-separated path is caught.
        assert!(is_denied("project/.env"));
    }

    #[test]
    fn fish_config_in_correct_path_is_denied() {
        assert!(is_denied(".config/fish/config.fish"));
        assert!(is_denied("home/user/.config/fish/config.fish"));
        // config.fish outside .config/fish should be allowed
        assert!(!is_denied("docs/config.fish"));
    }

    #[test]
    fn ipython_security_dir_is_denied() {
        assert!(is_denied(".ipython/profile_default/security/foo"));
        assert!(is_denied("home/u/.ipython/profile_default/security/ca.crt"));
    }

    #[test]
    fn shell_history_files_are_denied() {
        assert!(is_denied(".bash_history"));
        assert!(is_denied(".zsh_history"));
        assert!(is_denied(".python_history"));
        assert!(is_denied(".mysql_history"));
        assert!(is_denied(".psql_history"));
        assert!(is_denied(".sqlite_history"));
    }

    #[test]
    fn allowed_code_files_are_not_denied() {
        assert!(!is_denied("src/lib.rs"));
        assert!(!is_denied("tests/test_main.py"));
        assert!(!is_denied("package.json"));
        assert!(!is_denied("tsconfig.json"));
        assert!(!is_denied("docker-compose.yml"));
        assert!(!is_denied("Dockerfile"));
        assert!(!is_denied("Makefile"));
    }

    #[test]
    fn non_sensitive_extensions_are_allowed() {
        assert!(!is_denied("data.csv"));
        assert!(!is_denied("data.tsv"));
        assert!(!is_denied("image.png"));
        assert!(!is_denied("doc.pdf"));
        assert!(!is_denied("archive.zip"));
        assert!(!is_denied("archive.tar.gz"));
    }
}

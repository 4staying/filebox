// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); Filebox filesystem/storage probe.
// Filebox custom module; replacements/deletions are enclosed in <FILEBOX_SPECIFIC_CODE> ... </FILEBOX_SPECIFIC_CODE>.
// <FILEBOX_SPECIFIC_CODE>
//! Filesystem capability probing for SQLite cache placement. Detects network filesystems
//! (NFS, Lustre, SMB/CIFS) where shared WAL locking is unsafe, and reports read-only or
//! low-space conditions so caches can degrade gracefully instead of failing core browsing.

use std::path::Path;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct FilesystemInfo {
    pub is_network: bool,
    pub is_read_only: bool,
    pub fs_name: String,
    pub free_bytes: Option<u64>,
}

#[cfg(unix)]
pub fn inspect_path(path: &Path) -> FilesystemInfo {
    #[cfg(not(target_os = "linux"))]
    use std::ffi::CStr;
    let Ok(c_path) = std::ffi::CString::new(path.as_os_str().as_encoded_bytes()) else {
        return FilesystemInfo::default();
    };
    unsafe {
        let mut sfs: libc::statfs = std::mem::zeroed();
        if libc::statfs(c_path.as_ptr(), &mut sfs) != 0 {
            return FilesystemInfo::default();
        }
        #[allow(unused_assignments)]
        let mut is_network = false;
        #[allow(unused_assignments)]
        let mut is_read_only = false;
        #[allow(unused_assignments)]
        let mut fs_name = String::from("local");

        #[cfg(target_os = "linux")]
        {
            let magic = (sfs.f_type as u64 & 0xffff_ffff) as u32;
            match magic {
                0x6969 => { is_network = true; fs_name = "nfs".into(); }
                0xFF53_4D42 | 0x517B | 0xFE53_4D42 => { is_network = true; fs_name = "smb".into(); }
                0x0BD0_0BD0 => { is_network = true; fs_name = "lustre".into(); }
                0x6E6A_6961 => { is_network = true; fs_name = "nfs".into(); }
                0x6573_7566 => { is_network = true; fs_name = "fuse".into(); }
                _ => { fs_name = format!("type_{magic:x}"); }
            }
        }
        #[cfg(not(target_os = "linux"))]
        {
            #[allow(unused_assignments)]
            {
                is_network = false;
                is_read_only = (sfs.f_flags as i32) & libc::MNT_RDONLY != 0;
            }
            let name_ptr = sfs.f_fstypename.as_ptr();
            let name = CStr::from_ptr(name_ptr).to_string_lossy().to_ascii_lowercase();
            if matches!(name.as_str(), "nfs" | "smbfs" | "cifs" | "afpfs" | "webdav" | "fusefs" | "osxfuse") || name.contains("fuse") {
                is_network = true;
            }
            fs_name = if name.is_empty() { "local".into() } else { name };
        }

        let mut vfs: libc::statvfs = std::mem::zeroed();
        let free_bytes = if libc::statvfs(c_path.as_ptr(), &mut vfs) == 0 {
            // Linux libc variants differ on statfs.f_flags. Both expose statvfs.f_flag.
            #[cfg(target_os = "linux")]
            {
                is_read_only = vfs.f_flag & libc::ST_RDONLY != 0;
            }
            Some((vfs.f_bavail as u64).saturating_mul(vfs.f_frsize as u64))
        } else {
            None
        };
        FilesystemInfo { is_network, is_read_only, fs_name, free_bytes }
    }
}

#[cfg(not(unix))]
pub fn inspect_path(_path: &Path) -> FilesystemInfo { FilesystemInfo::default() }

/// SQLite WAL relies on reliable POSIX advisory locks and shared memory; network
/// filesystems fall back to rollback journal mode to avoid corruption.
pub fn sqlite_journal_mode(path: &Path) -> &'static str {
    if inspect_path(path).is_network { "DELETE" } else { "WAL" }
}

#[cfg(unix)]
pub fn set_private_permissions(path: &Path, mode: u32) {
    use std::os::unix::fs::PermissionsExt;
    let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode));
}

pub fn create_private_dir(path: &Path) -> std::io::Result<()> {
    let already_existed = path.is_dir();
    let mut builder = std::fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(path)?;
    #[cfg(unix)]
    if !already_existed {
        set_private_permissions(path, 0o700);
    }
    Ok(())
}

#[cfg(not(unix))]
pub fn set_private_permissions(_path: &Path, _mode: u32) {}
// </FILEBOX_SPECIFIC_CODE>

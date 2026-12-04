//! The DDNet AI loader without its window: what the latest GitHub release is,
//! the resumable download of its zip, the SHA-256 check against the release's
//! SHA256SUMS.txt, the unzip that never writes outside the install folder, and
//! laying the files out over an older install without touching the player's
//! own files. The window (src-tauri) and its self-test only call into here.

pub mod apply;
pub mod config;
pub mod entry;
pub mod extract;
pub mod net;
pub mod pipeline;
pub mod release;
pub mod sums;
#[cfg(windows)]
pub mod win;

use serde::Serialize;

/// The public repository the releases come from.
pub const REPO: &str = "Wranked1/DDNet-AI";
/// The Windows archive of a release.
pub const ZIP_NAME: &str = "ddnet-ai.zip";
/// The release's checksum file, "<sha256>  <name>" per line.
pub const SUMS_NAME: &str = "SHA256SUMS.txt";
/// The one folder every entry of the zip sits in.
pub const TOP: &str = "ddnet-ai";
/// The launcher at the root of the bot folder; it opens app-win\DDNet AI.exe.
pub const EXE: &str = "DDNet AI.exe";
/// The commit the folder holds, written by the release and by the bot's own updater.
pub const STAMP: &str = ".version";

/// Two file names as the loader compares them: ignoring case with Rust's full
/// Unicode uppercase on both sides, so a little wider than Windows' own
/// comparison (its uppercase table) and never narrower: "ſettings.json" or
/// "APP-WIN" is taken for settings.json or app-win all the same.
pub fn same_name(a: &str, b: &str) -> bool {
    a == b || a.to_uppercase() == b.to_uppercase()
}

/// Why something did not work, as the window shows it: a short code it has a
/// sentence for, and the details for the log line under it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Failure {
    /// offline, rate_limited, http, bad, sums (the release's checksum file),
    /// checksum (the download against it), running, in_use (a file in the
    /// folder held open), blocked (a link or file where a folder belongs),
    /// disk, denied, unsafe, layout, cancelled, busy, launch, io.
    pub code: &'static str,
    pub detail: String,
    /// rate_limited: the unix time GitHub lifts the limit, when it says.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reset: Option<u64>,
}

impl Failure {
    pub fn new(code: &'static str, detail: impl Into<String>) -> Self {
        Failure { code, detail: detail.into(), reset: None }
    }
}

impl std::fmt::Display for Failure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        if self.detail.is_empty() {
            write!(f, "{}", self.code)
        } else {
            write!(f, "{}: {}", self.code, self.detail)
        }
    }
}

impl std::error::Error for Failure {}

impl From<std::io::Error> for Failure {
    fn from(e: std::io::Error) -> Self {
        let code = match e.raw_os_error() {
            // ERROR_SHARING_VIOLATION, ERROR_LOCK_VIOLATION: a file of the bot is open, it runs.
            #[cfg(windows)]
            Some(32) | Some(33) => "running",
            // ERROR_HANDLE_DISK_FULL, ERROR_DISK_FULL; ENOSPC elsewhere.
            #[cfg(windows)]
            Some(39) | Some(112) => "disk",
            #[cfg(not(windows))]
            Some(28) => "disk",
            _ if e.kind() == std::io::ErrorKind::PermissionDenied => "denied",
            _ => "io",
        };
        Failure::new(code, e.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::same_name;

    #[test]
    fn names_compare_ignoring_case_beyond_ascii() {
        assert!(same_name("Settings.JSON", "settings.json"));
        // the long s and the dotless i uppercase to S and I
        assert!(same_name("ſettings.json", "settings.json"));
        assert!(same_name("app-wın", "app-win"));
        assert!(same_name(".Loader-Backup", ".loader-backup"));
        assert!(!same_name("settings.json.bak", "settings.json"));
        assert!(!same_name("run", "runs"));
    }
}

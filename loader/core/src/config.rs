//! The loader's own small file, loader.json in its data folder
//! (%LOCALAPPDATA%\DDNet AI Loader): the chosen install folder, the desktop
//! shortcut choice, the last release answer with its ETag (GitHub does not
//! count a "not modified" answer against the hourly limit) and the release
//! the loader last laid out.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::net::Cache;
use crate::release::Laid;

pub const FILE: &str = "loader.json";

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Config {
    #[serde(default)]
    pub dir: Option<PathBuf>,
    #[serde(default)]
    pub desktop: Option<bool>,
    #[serde(default)]
    pub cache: Option<Cache>,
    #[serde(default)]
    pub laid: Option<Laid>,
}

impl Config {
    /// A missing or unreadable file is a fresh start, never an error.
    pub fn load(data_dir: &Path) -> Config {
        fs::read(data_dir.join(FILE)).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
    }

    /// Written to a side file and renamed over, so a crash never leaves half a file.
    pub fn save(&self, data_dir: &Path) -> io::Result<()> {
        fs::create_dir_all(data_dir)?;
        let tmp = data_dir.join(format!("{FILE}.tmp"));
        fs::write(&tmp, serde_json::to_vec_pretty(self).map_err(io::Error::other)?)?;
        fs::rename(&tmp, data_dir.join(FILE))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trip_and_garbage() {
        let d = std::env::temp_dir().join(format!("loader-cfg-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        assert!(Config::load(&d).dir.is_none());
        let laid = Laid { dir: PathBuf::from("C:\\Игры\\DDNet AI"), tag: "v1".into(), sha: "ab".repeat(20), published_at: "2026-11-21T22:12:51Z".into() };
        let c = Config { dir: Some(PathBuf::from("C:\\Игры\\DDNet AI")), desktop: Some(false), cache: Some(Cache { etag: "W/\"1\"".into(), body: "{}".into() }), laid: Some(laid.clone()) };
        c.save(&d).unwrap();
        let back = Config::load(&d);
        assert_eq!(back.dir, c.dir);
        assert_eq!(back.desktop, Some(false));
        assert_eq!(back.laid, Some(laid));
        // a loader.json from before it had the field still reads
        fs::write(d.join(FILE), b"{\"dir\":\"C:\\\\x\",\"desktop\":true}").unwrap();
        assert!(Config::load(&d).laid.is_none() && Config::load(&d).desktop == Some(true));
        assert_eq!(back.cache.unwrap().etag, "W/\"1\"");
        fs::write(d.join(FILE), b"{not json").unwrap();
        assert!(Config::load(&d).dir.is_none());
        let _ = fs::remove_dir_all(&d);
    }
}

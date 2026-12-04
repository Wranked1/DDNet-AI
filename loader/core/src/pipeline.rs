//! The whole install, for the window's button and the self-test alike:
//! the checksum from SHA256SUMS.txt (cross-checked with GitHub's own asset
//! digest), the resumable download, the SHA-256 check (a mismatch deletes the
//! file and installs nothing), the unzip into staging and the layout.

use std::collections::VecDeque;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use serde::Serialize;

use crate::apply::{self, BACKUP, STAGING};
use crate::extract::{self, Limits};
use crate::net::{self, Client, PartMeta};
use crate::release::{self, Release};
use crate::sums::{self, Sum};
use crate::{Failure, SUMS_NAME, TOP, ZIP_NAME};

/// What the window's progress bar shows, phase by phase.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "phase", rename_all = "snake_case")]
pub enum Progress {
    Sums,
    /// speed in bytes a second over the last few seconds; resumed: an
    /// earlier partial download is being continued.
    Download { done: u64, total: u64, speed: u64, resumed: bool },
    Verify { done: u64, total: u64 },
    Extract { done: u64, total: u64 },
    Apply,
    Shortcuts,
    Done { version: String },
}

pub type Emit = Arc<dyn Fn(Progress) + Send + Sync>;

/// Closing the window against a running install. Before the files are moved
/// a close stops the install (the download stays for the next time); once
/// they are being moved the close waits for the end, so the folder is never
/// left half laid out. One lock for both sides: a close and the step into
/// the layout cannot pass each other.
#[derive(Default)]
pub struct Gate {
    cancel: AtomicBool,
    state: Mutex<GateState>,
}

#[derive(Default)]
struct GateState {
    applying: bool,
    quit_pending: bool,
    /// When the first close waiting for the layout was asked.
    first_ask: Option<Instant>,
}

/// A close asked again this long after the first one, while the files are
/// still being moved, closes anyway: the way out of a layout that hangs.
pub const CLOSE_ESCAPE: Duration = Duration::from_secs(60);

/// What a close does now.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Quit {
    /// Close now (an install before the layout is cancelled).
    Now,
    /// The files are being moved: it closes when leave_layout says so.
    Deferred,
    /// Asked again CLOSE_ESCAPE after a deferred close: close anyway.
    Forced,
}

impl Gate {
    fn lock(&self) -> MutexGuard<'_, GateState> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// What the download polls.
    pub fn cancel_flag(&self) -> &AtomicBool {
        &self.cancel
    }

    /// A new install: nothing cancelled, no close waiting.
    pub fn reset(&self) {
        let mut s = self.lock();
        self.cancel.store(false, Ordering::SeqCst);
        *s = GateState::default();
    }

    /// The "cancel" link: stops the download; once the files are being moved it is too late.
    pub fn cancel(&self) {
        let _s = self.lock();
        self.cancel.store(true, Ordering::SeqCst);
    }

    /// The step into the layout. False when the install was cancelled before it.
    pub fn enter_layout(&self) -> bool {
        let mut s = self.lock();
        if self.cancel.load(Ordering::SeqCst) {
            return false;
        }
        s.applying = true;
        true
    }

    /// Out of the layout (and the shortcuts after it). True when a close was
    /// asked meanwhile: the window closes now.
    pub fn leave_layout(&self) -> bool {
        let mut s = self.lock();
        s.applying = false;
        s.first_ask = None;
        std::mem::take(&mut s.quit_pending)
    }

    /// The window asks to close.
    pub fn ask_quit(&self) -> Quit {
        self.ask_quit_at(Instant::now())
    }

    fn ask_quit_at(&self, now: Instant) -> Quit {
        let mut s = self.lock();
        self.cancel.store(true, Ordering::SeqCst);
        if !s.applying {
            return Quit::Now;
        }
        s.quit_pending = true;
        match s.first_ask {
            Some(first) if now.saturating_duration_since(first) >= CLOSE_ESCAPE => Quit::Forced,
            Some(_) => Quit::Deferred,
            None => {
                s.first_ask = Some(now);
                Quit::Deferred
            }
        }
    }

    pub fn applying(&self) -> bool {
        self.lock().applying
    }
}

/// The lock file of an install, in the loader's data folder.
pub const INSTALL_LOCK: &str = "install.lock";

/// One install at a time: two installer windows would sweep each other's
/// .loader-staging and .loader-backup, and the undo could not restore. The
/// file is held open without sharing (Windows) from the start of an install
/// until after its layout; another window holding it is "busy". Any other
/// trouble opening it is no reason not to install.
pub fn lock_install(data: &Path) -> Result<Option<fs::File>, Failure> {
    let mut o = fs::OpenOptions::new();
    o.read(true).write(true).create(true).truncate(false);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        o.share_mode(0);
    }
    match o.open(data.join(INSTALL_LOCK)) {
        Ok(f) => Ok(Some(f)),
        // ERROR_SHARING_VIOLATION: another window holds it
        Err(e) if cfg!(windows) && e.raw_os_error() == Some(32) => Err(Failure::new("busy", "another installer window is installing")),
        Err(_) => Ok(None),
    }
}

/// The partial (and, once complete, verified) download in the loader's folder.
pub fn part_path(work_dir: &Path) -> PathBuf {
    work_dir.join(format!("{ZIP_NAME}.part"))
}

/// The zip's SHA-256 as SHA256SUMS.txt gives it. When GitHub's API also
/// gives a digest for the zip, the two must agree.
pub async fn expected_sum(client: &Client, rel: &Release) -> Result<Sum, Failure> {
    let text = net::fetch_small(client, &rel.sums.url, 64 << 10).await?;
    let text = String::from_utf8_lossy(&text);
    // "sums": the release's checksum file itself is wrong; nothing was downloaded.
    let want = sums::sum_for(&text, ZIP_NAME).map_err(|d| Failure::new("sums", format!("{SUMS_NAME}: {d}")))?;
    if let Some(api) = rel.zip.digest.as_deref().and_then(sums::parse_digest) {
        if api != want {
            return Err(Failure::new(
                "sums",
                format!("{SUMS_NAME} says {}, GitHub's asset digest says {}", sums::to_hex(&want), sums::to_hex(&api)),
            ));
        }
    }
    Ok(want)
}

/// Bytes a second over the last 3 seconds, at most one report every 150 ms.
struct Meter {
    samples: VecDeque<(Instant, u64)>,
    last_emit: Option<Instant>,
}

impl Meter {
    fn new() -> Meter {
        Meter { samples: VecDeque::new(), last_emit: None }
    }

    /// Some(speed) when it is time to report.
    fn tick(&mut self, done: u64, total: u64) -> Option<u64> {
        let now = Instant::now();
        self.samples.push_back((now, done));
        while self.samples.len() > 2 && now.duration_since(self.samples[0].0) > Duration::from_secs(3) {
            self.samples.pop_front();
        }
        if done < total && self.last_emit.is_some_and(|t| now.duration_since(t) < Duration::from_millis(150)) {
            return None;
        }
        self.last_emit = Some(now);
        let (t0, d0) = self.samples[0];
        let secs = now.duration_since(t0).as_secs_f64();
        Some(if secs > 0.2 { ((done.saturating_sub(d0)) as f64 / secs) as u64 } else { 0 })
    }
}

/// Downloads the zip into `work_dir`, continuing a partial file of the same
/// asset, then checks its SHA-256. Returns the verified file.
pub async fn fetch_verified(client: &Client, rel: &Release, work_dir: &Path, want: &Sum, cancel: &AtomicBool, emit: &Emit) -> Result<PathBuf, Failure> {
    fs::create_dir_all(work_dir)?;
    let part = part_path(work_dir);
    let meta = PartMeta { asset_id: rel.zip.id, size: rel.zip.size, sha256: sums::to_hex(want) };
    let mut meter = Meter::new();
    let mut resumed: Option<bool> = None;
    let e = emit.clone();
    let mut on_bytes = move |done: u64, total: u64| {
        let r = *resumed.get_or_insert(done > 0);
        if let Some(speed) = meter.tick(done, total) {
            e(Progress::Download { done, total, speed, resumed: r });
        }
    };
    net::download(client, &rel.zip.url, &part, &meta, cancel, &mut on_bytes).await?;
    verify(&part, want, emit).await?;
    Ok(part)
}

/// Checks the file's SHA-256. On a mismatch the file is deleted (with its
/// meta), so the next try downloads it again, and nothing is installed.
pub async fn verify(file: &Path, want: &Sum, emit: &Emit) -> Result<(), Failure> {
    let total = fs::metadata(file)?.len();
    emit(Progress::Verify { done: 0, total });
    let p = file.to_path_buf();
    let e = emit.clone();
    let got = tokio::task::spawn_blocking(move || {
        let mut last = Instant::now();
        sums::sha256_file(&p, |done| {
            if last.elapsed() >= Duration::from_millis(120) {
                last = Instant::now();
                e(Progress::Verify { done, total });
            }
        })
    })
    .await
    .map_err(|e| Failure::new("io", e.to_string()))??;
    emit(Progress::Verify { done: total, total });
    if &got != want {
        let _ = fs::remove_file(file);
        let _ = fs::remove_file(net::meta_path(file));
        return Err(Failure::new(
            "checksum",
            format!("{SUMS_NAME} says {}, the downloaded file is {}", sums::to_hex(want), sums::to_hex(&got)),
        ));
    }
    Ok(())
}

/// Unzips a verified zip into `<install>\.loader-staging` and lays it out
/// in the install folder. Returns the version (the new .version).
pub async fn lay_out(zip: &Path, install_dir: &Path, emit: &Emit) -> Result<String, Failure> {
    let zip = zip.to_path_buf();
    let dir = install_dir.to_path_buf();
    let e = emit.clone();
    tokio::task::spawn_blocking(move || lay_out_blocking(&zip, &dir, &e)).await.map_err(|e| Failure::new("io", e.to_string()))?
}

pub fn lay_out_blocking(zip: &Path, dir: &Path, emit: &Emit) -> Result<String, Failure> {
    fs::create_dir_all(dir)?;
    apply::ensure_not_running(dir)?;
    let staging = dir.join(STAGING);
    if staging.exists() {
        fs::remove_dir_all(&staging)?;
    }
    fs::create_dir(&staging)?;
    let result = (|| {
        let mut last = Instant::now();
        extract::extract(zip, &staging, TOP, &[STAGING, BACKUP], &Limits::default(), |done, total| {
            if done == total || last.elapsed() >= Duration::from_millis(100) {
                last = Instant::now();
                emit(Progress::Extract { done, total });
            }
        })?;
        emit(Progress::Apply);
        // The bot may have been started while the files were unpacked:
        // checked again right before anything in the folder moves.
        apply::ensure_not_running(dir)?;
        apply::apply_staged(&staging, dir)
    })();
    let _ = fs::remove_dir_all(&staging);
    result?;
    Ok(release::installed(dir).version)
}

/// The whole install: checksum, download, verify, lay out. The downloaded
/// zip is deleted once it is laid out (the bot updates itself from then on).
/// The caller calls gate.leave_layout() when it is done, whatever the result.
pub async fn install(client: &Client, rel: &Release, install_dir: &Path, work_dir: &Path, gate: &Gate, emit: &Emit) -> Result<String, Failure> {
    emit(Progress::Sums);
    let want = expected_sum(client, rel).await?;
    let zip = fetch_verified(client, rel, work_dir, &want, gate.cancel_flag(), emit).await?;
    // The point after which a close waits instead of stopping the install.
    if !gate.enter_layout() {
        return Err(Failure::new("cancelled", ""));
    }
    let version = lay_out(&zip, install_dir, emit).await?;
    let _ = fs::remove_file(&zip);
    let _ = fs::remove_file(net::meta_path(&zip));
    Ok(version)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::extract::craft::{build, file};
    use std::sync::Mutex;

    #[test]
    fn a_close_stops_the_download_but_waits_for_the_layout() {
        let g = Gate::default();
        // before the layout: the close goes through and cancels
        assert_eq!(g.ask_quit(), Quit::Now);
        assert!(g.cancel_flag().load(Ordering::SeqCst));
        assert!(!g.enter_layout(), "a cancelled install never starts moving files");
        assert!(!g.leave_layout());
        // a new install, then a close while the files move: it waits for the end
        g.reset();
        assert!(g.enter_layout());
        assert!(g.applying());
        assert_eq!(g.ask_quit(), Quit::Deferred);
        assert!(g.leave_layout(), "the close asked meanwhile happens now");
        assert!(!g.applying());
        assert!(!g.leave_layout(), "and only once");
        // a layout that hangs: asked again within a minute it still waits, after it closes anyway
        g.reset();
        assert!(g.enter_layout());
        let t0 = Instant::now();
        assert_eq!(g.ask_quit_at(t0), Quit::Deferred);
        assert_eq!(g.ask_quit_at(t0 + Duration::from_secs(30)), Quit::Deferred);
        assert_eq!(g.ask_quit_at(t0 + CLOSE_ESCAPE), Quit::Forced);
        assert!(g.leave_layout());
        // the minute counts from the first close of this install only
        g.reset();
        assert!(g.enter_layout());
        assert_eq!(g.ask_quit_at(t0 + CLOSE_ESCAPE * 2), Quit::Deferred);
        assert!(g.leave_layout());
        // the cancel link during the layout changes nothing
        g.reset();
        assert!(g.enter_layout());
        g.cancel();
        assert!(!g.leave_layout());
    }

    #[test]
    fn one_install_at_a_time() {
        let d = std::env::temp_dir().join(format!("loader-lock-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        let first = lock_install(&d).unwrap();
        assert!(first.is_some(), "the lock file is made and held");
        #[cfg(windows)]
        {
            let e = lock_install(&d).unwrap_err();
            assert_eq!((e.code, e.detail.as_str()), ("busy", "another installer window is installing"));
        }
        drop(first);
        assert!(lock_install(&d).unwrap().is_some(), "free again once the first install let go");
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn meter_reports_and_throttles() {
        let mut m = Meter::new();
        assert!(m.tick(0, 100).is_some());
        assert!(m.tick(10, 100).is_none());
        assert!(m.tick(100, 100).is_some(), "the last byte always reports");
    }

    #[test]
    fn lays_out_a_release_and_keeps_the_staging_name_free() {
        let d = std::env::temp_dir().join(format!("loader-pipe-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        let zip = d.join("r.zip");
        fs::write(
            &zip,
            build(&[
                file("ddnet-ai/DDNet AI.exe", b"MZ"),
                file("ddnet-ai/.version", b"3db4d4b39f1ab6663d1ecf9482f19a135a00e952"),
                file("ddnet-ai/app-win/DDNet AI.exe", b"MZ"),
            ]),
        )
        .unwrap();
        let seen = Arc::new(Mutex::new(Vec::new()));
        let s2 = seen.clone();
        let emit: Emit = Arc::new(move |p| s2.lock().unwrap().push(p));
        let inst = d.join("Игры").join("DDNet AI");
        let v = lay_out_blocking(&zip, &inst, &emit).unwrap();
        assert_eq!(v, "3db4d4b39f1ab6663d1ecf9482f19a135a00e952");
        assert!(inst.join("app-win").join("DDNet AI.exe").is_file());
        assert!(!inst.join(STAGING).exists());
        {
            // the guard goes before the next lay_out: its progress takes the same lock
            let seen = seen.lock().unwrap();
            assert!(seen.contains(&Progress::Extract { done: 3, total: 3 }));
            assert!(seen.contains(&Progress::Apply));
        }

        // a zip without the window refuses, and leaves the install as it was
        let bad = d.join("bad.zip");
        fs::write(&bad, build(&[file("ddnet-ai/DDNet AI.exe", b"MZ"), file("ddnet-ai/.version", b"x")])).unwrap();
        assert_eq!(lay_out_blocking(&bad, &inst, &emit).unwrap_err().code, "layout");
        assert!(inst.join(".version").is_file());
        assert!(!inst.join(STAGING).exists());
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn a_layout_that_fails_half_way_leaves_the_old_install() {
        const V1: &str = "1111111111111111111111111111111111111111";
        const V2: &str = "2222222222222222222222222222222222222222";
        let d = std::env::temp_dir().join(format!("loader-pipe-half-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        let release = |v: &str, tag: &'static [u8]| {
            build(&[
                file("ddnet-ai/DDNet AI.exe", tag),
                file("ddnet-ai/.version", v.as_bytes()),
                file("ddnet-ai/app-win/DDNet AI.exe", tag),
                file("ddnet-ai/src/bot/bot.ts", tag),
                file("ddnet-ai/src/a.ts", tag),
            ])
        };
        let (z1, z2) = (d.join("v1.zip"), d.join("v2.zip"));
        fs::write(&z1, release(V1, b"one")).unwrap();
        fs::write(&z2, release(V2, b"two")).unwrap();
        let emit: Emit = Arc::new(|_| {});
        let inst = d.join("DDNet AI");
        assert_eq!(lay_out_blocking(&z1, &inst, &emit).unwrap(), V1);
        // src\bot turned into a link: v2 stops there, after the launcher, app-win and src\a.ts moved
        let outside = d.join("outside");
        fs::create_dir_all(&outside).unwrap();
        fs::remove_dir_all(inst.join("src/bot")).unwrap();
        crate::apply::tests::link_dir(&outside, &inst.join("src/bot"));
        let e = lay_out_blocking(&z2, &inst, &emit).unwrap_err();
        assert_eq!(e.code, "blocked", "{e}");
        assert!(e.detail.contains("undone"), "{e}");
        assert_eq!(release::installed(&inst).version, V1);
        for f in ["DDNet AI.exe", "app-win/DDNet AI.exe", "src/a.ts"] {
            assert_eq!(fs::read(inst.join(f)).unwrap(), b"one", "{f}");
        }
        assert!(!inst.join(STAGING).exists() && !inst.join(BACKUP).exists());
        assert_eq!(fs::read_dir(&outside).unwrap().count(), 0, "nothing written through the link");
        assert!(z2.is_file(), "the verified download stays for the next try");
        let _ = fs::remove_dir_all(&d);
    }
}

//! `DDNet-AI-Installer.exe --selftest <folder> <report.json>`: the loader's
//! install path end to end against the real latest release, without the
//! window, for CI on Windows. Nothing outside <folder> is touched (the
//! shortcut goes into <folder> too). Exit code 0 when every step passed.
//! <folder> is wiped first, so it must be missing, empty, or one an earlier
//! self-test made (it has the .loader-selftest marker): anything else is
//! refused and left alone.
//!
//! Steps: the release from the API, its checksum file, a download stopped
//! at 8 MB and resumed with a Range request, the SHA-256 check, a tampered
//! copy refused and deleted, a zip-slip archive refused with nothing written
//! outside, a fresh install into a folder with Cyrillic in its name, an
//! update over it that keeps the player's files and drops stale ones, an
//! update refused while the window's exe is held open (Windows), a shortcut
//! that points back at the install, and the window's own install call on the
//! already downloaded zip.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Instant;

use loader_core::extract::craft;
use loader_core::net::{self, PartMeta};
use loader_core::pipeline::{self, Emit, Gate};
use loader_core::release::{self, Relation, Release};
use loader_core::sums::{self, Sum};
use loader_core::{Failure, EXE, STAMP};
use serde::Serialize;

#[derive(Serialize)]
struct Step {
    step: &'static str,
    ok: bool,
    ms: u128,
    detail: String,
}

struct Report {
    steps: Vec<Step>,
    t: Instant,
}

impl Report {
    fn start(&mut self) {
        self.t = Instant::now();
    }

    fn put(&mut self, step: &'static str, r: Result<String, String>) -> bool {
        let ok = r.is_ok();
        let detail = r.unwrap_or_else(|e| e);
        self.steps.push(Step { step, ok, ms: self.t.elapsed().as_millis(), detail });
        self.t = Instant::now();
        ok
    }
}

fn f(e: Failure) -> String {
    e.to_string()
}

pub fn run(args: &[String]) -> i32 {
    let (Some(dir), Some(out)) = (args.first(), args.get(1)) else {
        eprintln!("usage: --selftest <folder> <report.json>");
        return 2;
    };
    let dir = PathBuf::from(dir);
    let mut rep = Report { steps: Vec::new(), t: Instant::now() };
    let done = tauri::async_runtime::block_on(steps(&dir, &mut rep));
    let all = done && rep.steps.iter().all(|s| s.ok);
    let json = serde_json::to_string_pretty(&rep.steps).unwrap_or_default();
    let _ = fs::write(out, format!("{{\"passed\": {all}, \"steps\": {json}}}\n"));
    if all {
        0
    } else {
        1
    }
}

fn count_files(dir: &Path) -> u64 {
    let mut n = 0;
    if let Ok(it) = fs::read_dir(dir) {
        for e in it.flatten() {
            let p = e.path();
            if p.is_dir() {
                n += count_files(&p);
            } else {
                n += 1;
            }
        }
    }
    n
}

/// The file that marks a folder as the self-test's own.
const MARKER: &str = ".loader-selftest";

/// The folder may be wiped: it is not there, empty, or marked as a self-test folder.
fn may_wipe(dir: &Path) -> Result<(), String> {
    match fs::read_dir(dir) {
        Ok(mut it) => {
            if it.next().is_none() || dir.join(MARKER).is_file() {
                Ok(())
            } else {
                Err(format!("{} is not empty and has no {MARKER}: not a self-test folder, left as it is", dir.display()))
            }
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("{}: {e}", dir.display())),
    }
}

/// Returns false when a step failed in a way the later ones cannot go on from.
async fn steps(dir: &Path, rep: &mut Report) -> bool {
    if let Err(e) = may_wipe(dir) {
        return rep.put("prepare", Err(e));
    }
    let _ = fs::remove_dir_all(dir);
    if let Err(e) = fs::create_dir_all(dir).and_then(|_| fs::write(dir.join(MARKER), b"made by the DDNet AI installer's --selftest; deleted with this folder\n")) {
        return rep.put("prepare", Err(e.to_string()));
    }
    // 0. a folder that is not the self-test's own is never wiped
    rep.start();
    let foreign = dir.join("foreign");
    let r = fs::create_dir_all(&foreign).and_then(|_| fs::write(foreign.join("mine.txt"), b"mine")).map_err(|e| e.to_string()).and_then(|_| match may_wipe(&foreign) {
        Err(e) if foreign.join("mine.txt").is_file() => Ok(e),
        Err(e) => Err(format!("refused, but the file is gone: {e}")),
        Ok(()) => Err("a folder with someone's file would be wiped".into()),
    });
    rep.put("foreign folder refused", r);

    let client = match net::client() {
        Ok(c) => c,
        Err(e) => return rep.put("client", Err(f(e))),
    };
    let events = Arc::new(AtomicU64::new(0));
    let ev = events.clone();
    let emit: Emit = Arc::new(move |_| {
        ev.fetch_add(1, Ordering::Relaxed);
    });

    // 1. the latest release
    rep.start();
    let rel: Release = match net::latest(&client, None).await {
        Ok((r, _)) => r,
        Err(e) => return rep.put("latest release", Err(f(e.into()))),
    };
    rep.put(
        "latest release",
        Ok(format!("{} commit {} zip {} bytes digest {}", rel.tag, rel.sha, rel.zip.size, rel.zip.digest.clone().unwrap_or_default())),
    );
    if !release::is_sha(&rel.sha) {
        return rep.put("release commit", Err(format!("no commit for {}", rel.tag)));
    }

    // 2. SHA256SUMS.txt, cross-checked with the API's digest
    rep.start();
    let want: Sum = match pipeline::expected_sum(&client, &rel).await {
        Ok(s) => s,
        Err(e) => return rep.put("checksum file", Err(f(e))),
    };
    rep.put("checksum file", Ok(format!("ddnet-ai.zip {}", sums::to_hex(&want))));

    // 3. a download stopped at 8 MB
    let work = dir.join("work");
    let _ = fs::create_dir_all(&work);
    let part = pipeline::part_path(&work);
    let meta = PartMeta { asset_id: rel.zip.id, size: rel.zip.size, sha256: sums::to_hex(&want) };
    rep.start();
    let stop = AtomicBool::new(false);
    let r = {
        let stop_ref = &stop;
        let mut on = move |done: u64, _total: u64| {
            if done >= 8 << 20 {
                stop_ref.store(true, Ordering::SeqCst);
            }
        };
        net::download(&client, &rel.zip.url, &part, &meta, &stop, &mut on).await
    };
    let have = fs::metadata(&part).map(|m| m.len()).unwrap_or(0);
    let stopped = matches!(r, Err(net::DownloadError::Cancelled)) && have >= 8 << 20 && have < rel.zip.size;
    rep.put("download stopped at 8 MB", if stopped { Ok(format!("{have} bytes kept")) } else { Err(format!("{r:?}, {have} bytes")) });

    // 4. resumed with a Range request
    rep.start();
    let go = AtomicBool::new(false);
    let mut last = 0u64;
    let mut on = |done: u64, _t: u64| last = done;
    let r = net::download(&client, &rel.zip.url, &part, &meta, &go, &mut on).await;
    let size = fs::metadata(&part).map(|m| m.len()).unwrap_or(0);
    let resumed = match &r {
        Ok(d) => d.ranged && d.resumed_from == have && size == rel.zip.size && last == size,
        Err(_) => false,
    };
    if !rep.put("download resumed (206)", if resumed { Ok(format!("{r:?}, {size} bytes")) } else { Err(format!("{r:?}, {size} bytes")) }) {
        return false;
    }

    // 5. SHA-256
    rep.start();
    let ok = pipeline::verify(&part, &want, &emit).await;
    if !rep.put("sha-256 matches SHA256SUMS.txt", ok.map(|_| sums::to_hex(&want)).map_err(f)) {
        return false;
    }

    // 6. a tampered copy is refused and deleted
    rep.start();
    let bad = work.join("tampered.zip.part");
    let r = (|| -> Result<String, String> {
        fs::copy(&part, &bad).map_err(|e| e.to_string())?;
        let mut bytes = fs::read(&bad).map_err(|e| e.to_string())?;
        let mid = bytes.len() / 2;
        bytes[mid] ^= 0x01;
        fs::write(&bad, bytes).map_err(|e| e.to_string())?;
        Ok(String::new())
    })();
    let r = match r {
        Ok(_) => match pipeline::verify(&bad, &want, &emit).await {
            Err(e) if e.code == "checksum" && !bad.exists() => Ok(format!("refused and deleted: {}", e.detail)),
            Err(e) => Err(format!("wrong refusal: {e}")),
            Ok(()) => Err("a tampered file passed".into()),
        },
        Err(e) => Err(e),
    };
    rep.put("tampered zip refused", r);

    // 7. zip-slip
    rep.start();
    let slip = dir.join("slip");
    let r = (|| -> Result<String, String> {
        fs::create_dir_all(&slip).map_err(|e| e.to_string())?;
        let evil = craft::build(&[
            craft::file("ddnet-ai/DDNet AI.exe", b"MZ"),
            craft::file("ddnet-ai/..\\..\\evil.txt", b"evil"),
            craft::file("ddnet-ai/.version", b"x"),
        ]);
        let z = slip.join("evil.zip");
        fs::write(&z, evil).map_err(|e| e.to_string())?;
        let inst = slip.join("inst");
        match pipeline::lay_out_blocking(&z, &inst, &emit) {
            Err(e) if e.code == "unsafe" => {
                let outside = slip.join("evil.txt").exists() || dir.join("evil.txt").exists();
                let inside = count_files(&inst);
                if outside || inside != 0 {
                    Err(format!("refused but wrote: outside {outside}, inside {inside} files"))
                } else {
                    Ok(format!("refused: {}", e.detail))
                }
            }
            Err(e) => Err(format!("wrong refusal: {e}")),
            Ok(v) => Err(format!("installed {v}")),
        }
    })();
    rep.put("zip-slip refused, nothing written", r);

    // 8. fresh install, Cyrillic in the path
    rep.start();
    let inst = dir.join("Тест Установка").join("DDNet AI");
    let r = pipeline::lay_out(&part, &inst, &emit).await;
    let r = match r {
        Ok(v) if v == rel.sha && inst.join(EXE).is_file() && inst.join("app-win").join(EXE).is_file() => {
            Ok(format!("{} files, version {v}", count_files(&inst)))
        }
        Ok(v) => Err(format!("version {v}, exe {}", inst.join(EXE).is_file())),
        Err(e) => Err(f(e)),
    };
    if !rep.put("fresh install", r) {
        return false;
    }
    rep.start();
    let rel_now = release::relation(&release::installed(&inst), &rel, None);
    rep.put("installed = latest", if rel_now == Relation::Same { Ok("same".into()) } else { Err(format!("{rel_now:?}")) });

    // 9. update over it keeps the player's files, drops stale ones
    rep.start();
    let r = (|| -> Result<(), String> {
        fs::write(inst.join("settings.json"), b"{\"nick\":\"tester\"}").map_err(|e| e.to_string())?;
        fs::create_dir_all(inst.join("runs")).map_err(|e| e.to_string())?;
        fs::write(inst.join("runs").join("clip.demo"), b"clip").map_err(|e| e.to_string())?;
        fs::write(inst.join("README.md"), b"edited").map_err(|e| e.to_string())?;
        fs::write(inst.join("app-win").join("stale.dll"), b"old").map_err(|e| e.to_string())?;
        fs::write(inst.join(STAMP), b"0000000000000000000000000000000000000000").map_err(|e| e.to_string())?;
        Ok(())
    })();
    let r = match r {
        Err(e) => Err(e),
        Ok(()) => match pipeline::lay_out(&part, &inst, &emit).await {
            Err(e) => Err(f(e)),
            Ok(v) => {
                let kept = fs::read(inst.join("settings.json")).ok().as_deref() == Some(&b"{\"nick\":\"tester\"}"[..])
                    && fs::read(inst.join("runs").join("clip.demo")).ok().as_deref() == Some(&b"clip"[..]);
                let readme = fs::read(inst.join("README.md")).map(|b| b != b"edited").unwrap_or(false);
                let stale = inst.join("app-win").join("stale.dll").exists();
                if kept && readme && !stale && v == rel.sha {
                    Ok("settings.json and runs kept, README restored, stale app-win file gone, .version restored".into())
                } else {
                    Err(format!("kept {kept}, readme restored {readme}, stale left {stale}, version {v}"))
                }
            }
        },
    };
    rep.put("update over an install", r);

    // 10. refused while the window runs
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        rep.start();
        let held = fs::OpenOptions::new().read(true).share_mode(1).open(inst.join("app-win").join(EXE));
        let r = match held {
            Err(e) => Err(format!("could not hold the exe: {e}")),
            Ok(h) => {
                let r = pipeline::lay_out(&part, &inst, &emit).await;
                drop(h);
                match r {
                    Err(e) if e.code == "running" => Ok(e.detail),
                    Err(e) => Err(format!("wrong refusal: {e}")),
                    Ok(_) => Err("laid out over a running window".into()),
                }
            }
        };
        rep.put("update refused while running", r);

        // 11. a shortcut back to the install
        rep.start();
        let lnk = dir.join("Ярлыки").join("DDNet AI.lnk");
        let target = inst.join(EXE);
        let r = loader_core::win::create_shortcut(&lnk, &target, &inst, "DDNet AI")
            .and_then(|_| loader_core::win::shortcut_target(&lnk))
            .map_err(f)
            .and_then(|t| {
                // the shell may change the case of a drive letter; nothing else
                if t.to_string_lossy().eq_ignore_ascii_case(&target.to_string_lossy()) {
                    Ok(t.display().to_string())
                } else {
                    Err(format!("points at {}", t.display()))
                }
            });
        rep.put("shortcut", r);
    }

    // 12. the window's own call, on the zip already downloaded (no second download)
    rep.start();
    let full = dir.join("full");
    let gate = Gate::default();
    let before = events.load(Ordering::Relaxed);
    let r = pipeline::install(&client, &rel, &full, &work, &gate, &emit).await;
    gate.leave_layout();
    let r = match r {
        Ok(v) if v == rel.sha && !part.exists() && full.join(EXE).is_file() => {
            Ok(format!("version {v}, zip removed after install, {} progress events", events.load(Ordering::Relaxed) - before))
        }
        Ok(v) => Err(format!("version {v}, zip still there {}", part.exists())),
        Err(e) => Err(f(e)),
    };
    rep.put("install call", r);
    true
}

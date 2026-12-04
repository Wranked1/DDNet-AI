//! Laying an unzipped release out in the install folder, fresh or over an
//! older install.
//!
//! The release is unzipped into a staging folder inside the install folder
//! (same volume, so every step is a rename). Then .version goes first, the
//! files are moved in, and the new .version comes last. Every old file or
//! folder a new one replaces is moved aside first (into .loader-backup, or
//! app-win.old-<ms> for the whole folders), and every step is written down:
//! when a step fails, the steps done are undone newest first and the old
//! .version goes back, so a failed update leaves the old install as it was.
//! Only when the undo itself cannot finish is the folder left without a
//! stamp: the loader then offers to install again and the bot re-checks an
//! unstamped tree against GitHub (src/bot/autoUpdate.ts). A crash or a power
//! cut half way is that case too. app-win (Electron) and node_modules are
//! swapped whole so nothing of an older version stays inside them;
//! everything else is moved file by file, so the player's own files
//! (settings.json, runs/, update-token.txt) and anything else in the folder
//! stay as they are.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::{same_name, Failure, EXE, STAMP};

/// The staging folder's name inside the install folder; the zip may not use it.
pub const STAGING: &str = ".loader-staging";
/// Where an update keeps the old files it replaced until it is done; the zip
/// may not use it either.
pub const BACKUP: &str = ".loader-backup";
/// Folders taken whole from the release.
const WHOLE: &[&str] = &["app-win", "node_modules"];
/// What belongs to the player and never comes from an archive (the bot's own
/// NEVER_TAKE list in src/bot/autoUpdate.ts, less what is handled here).
const KEEP: &[&str] = &["runs", "settings.json", "update-token.txt", ".git", STAGING, BACKUP];

/// Windows file names ignore case: "Settings.json" in an archive is the
/// player's settings.json all the same (crate::same_name).
fn listed(list: &[&str], name: &str) -> bool {
    list.iter().any(|k| same_name(k, name))
}

/// Refuses while the bot runs: Windows does not let a running program's file
/// be opened for writing (ERROR_SHARING_VIOLATION, the "running" code).
pub fn ensure_not_running(dir: &Path) -> Result<(), Failure> {
    for exe in [dir.join("app-win").join(EXE), dir.join(EXE)] {
        match fs::OpenOptions::new().write(true).open(&exe) {
            Ok(_) => {}
            Err(e) if e.kind() == io::ErrorKind::NotFound => {}
            Err(e) => {
                let mut f = Failure::from(e);
                if f.code == "io" || f.code == "denied" {
                    f.detail = format!("{}: {}", exe.display(), f.detail);
                }
                return Err(f);
            }
        }
    }
    Ok(())
}

/// The folder an install goes to when the player picks `picked`: the folder
/// itself when it is an install, empty or not there yet; otherwise a
/// "DDNet AI" folder inside it, so picking D:\Games never spreads the bot's
/// files among other things.
pub fn pick_target(picked: &Path) -> PathBuf {
    // An install: the launcher and the window it opens (one stray
    // "DDNet AI.exe" among other files does not make a folder an install).
    if crate::release::installed(picked).exe {
        return picked.to_path_buf();
    }
    match fs::read_dir(picked).map(|mut it| it.next().is_none()) {
        Ok(true) => picked.to_path_buf(),
        Err(e) if e.kind() == io::ErrorKind::NotFound => picked.to_path_buf(),
        _ => picked.join("DDNet AI"),
    }
}

/// Checks a file can be written where the folder is or will be: in the
/// folder when it exists, else in its nearest existing parent. Creates
/// nothing that stays.
pub fn check_writable(dir: &Path) -> Result<(), Failure> {
    let mut at = dir;
    while !at.is_dir() {
        match at.parent() {
            Some(p) if !p.as_os_str().is_empty() => at = p,
            _ => return Err(Failure::new("denied", format!("{} has no existing parent folder", dir.display()))),
        }
    }
    let probe = at.join(".loader-write-test");
    fs::write(&probe, b"ok").map_err(|e| {
        let mut f = Failure::from(e);
        f.detail = format!("{}: {}", at.display(), f.detail);
        f
    })?;
    fs::remove_file(&probe)?;
    Ok(())
}

fn layout(detail: impl Into<String>) -> Failure {
    Failure::new("layout", detail)
}

/// Moves the release unzipped in `staged` into `dir`. On a failure the
/// folder is put back as it was (the detail says whether that worked).
pub fn apply_staged(staged: &Path, dir: &Path) -> Result<(), Failure> {
    for need in [Path::new(EXE).to_path_buf(), PathBuf::from(STAMP), Path::new("app-win").join(EXE)] {
        if !staged.join(&need).is_file() {
            return Err(layout(format!("the archive has no {}", need.display())));
        }
    }
    sweep_old(dir);
    let mut undo = Undo::start(dir)?;
    match move_in(staged, dir, &mut undo) {
        Ok(()) => {
            undo.finish();
            Ok(())
        }
        Err(mut f) => {
            let left = undo.roll_back();
            if left.is_empty() {
                f.detail.push_str("; undone, the old files are back as they were");
            } else {
                f.detail.push_str(&format!(
                    "; could not put back {}; the folder has no {STAMP} now; press Update to lay the release out again (what could not go back waits in {BACKUP} until then)",
                    left.join("; ")
                ));
            }
            Err(f)
        }
    }
}

fn move_in(staged: &Path, dir: &Path, undo: &mut Undo) -> Result<(), Failure> {
    let stamp = dir.join(STAMP);
    if fs::symlink_metadata(&stamp).is_ok() {
        undo.save(&stamp)?;
    }
    let mut names: Vec<_> = fs::read_dir(staged)?.map(|e| e.map(|e| e.file_name())).collect::<io::Result<_>>()?;
    names.sort();
    for name in names {
        let n = name.to_string_lossy();
        if same_name(&n, STAMP) || listed(KEEP, &n) {
            continue;
        }
        let from = staged.join(&name);
        let to = dir.join(&name);
        if listed(WHOLE, &n) && from.is_dir() {
            replace_whole(&from, &to, undo)?;
        } else {
            merge(&from, &to, undo)?;
        }
    }
    undo.place(&staged.join(STAMP), &stamp)
}

/// One step of an update, as it is undone.
enum Step {
    /// What was at `orig` was moved to `saved`: moved back.
    Saved { orig: PathBuf, saved: PathBuf },
    /// A file or folder of the release was moved in here (nothing was there
    /// by then): moved out again, into the backup folder.
    Placed(PathBuf),
    /// A folder made to merge into: removed once it is empty again.
    Made(PathBuf),
}

/// The undo log of one update: the steps in order, and the folder the old
/// files wait in (`<dir>\.loader-backup\<ms>`).
struct Undo {
    dir: PathBuf,
    backup: PathBuf,
    run: PathBuf,
    next: u32,
    steps: Vec<Step>,
}

impl Undo {
    fn start(dir: &Path) -> Result<Undo, Failure> {
        let backup = dir.join(BACKUP);
        // What an earlier update could not delete, or left when it was cut off.
        let _ = fs::remove_dir_all(&backup);
        match fs::create_dir(&backup) {
            Err(e) if e.kind() != io::ErrorKind::AlreadyExists => return Err(e.into()),
            _ => {}
        }
        // The old files never go through a link to somewhere else.
        let m = fs::symlink_metadata(&backup)?;
        if m.file_type().is_symlink() || !m.is_dir() {
            return Err(not_a_folder(&backup));
        }
        let ms = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
        let run = backup.join(ms.to_string());
        fs::create_dir(&run)?;
        Ok(Undo { dir: dir.to_path_buf(), backup, run, next: 0, steps: Vec::new() })
    }

    fn slot(&mut self) -> PathBuf {
        self.next += 1;
        self.run.join(self.next.to_string())
    }

    /// Moves what is at `orig` out of the way, into the backup folder.
    fn save(&mut self, orig: &Path) -> Result<(), Failure> {
        let saved = self.slot();
        self.save_to(orig, saved)
    }

    fn save_to(&mut self, orig: &Path, saved: PathBuf) -> Result<(), Failure> {
        moved(orig, &saved, orig)?;
        self.steps.push(Step::Saved { orig: orig.to_path_buf(), saved });
        Ok(())
    }

    /// Moves a file or folder of the release in, where nothing is now.
    fn place(&mut self, from: &Path, to: &Path) -> Result<(), Failure> {
        moved(from, to, to)?;
        self.steps.push(Step::Placed(to.to_path_buf()));
        Ok(())
    }

    fn make_dir(&mut self, at: &Path) -> Result<(), Failure> {
        fs::create_dir(at)?;
        self.steps.push(Step::Made(at.to_path_buf()));
        Ok(())
    }

    /// Done: the old files go. What is still held open stays until the next
    /// update (or the window's own cleanup of app-win.old-<n>).
    fn finish(self) {
        for step in &self.steps {
            if let Step::Saved { saved, .. } = step {
                if !saved.starts_with(&self.backup) {
                    let _ = fs::remove_dir_all(saved);
                }
            }
        }
        let _ = fs::remove_dir_all(&self.backup);
    }

    /// Undoes the steps, newest first. The old .version goes back only when
    /// everything else did: a folder that is not quite the old install must
    /// not say it is. Returns what could not be put back.
    fn roll_back(mut self) -> Vec<String> {
        let stamp = self.dir.join(STAMP);
        let mut left = Vec::new();
        while let Some(step) = self.steps.pop() {
            let (at, r) = match step {
                Step::Placed(at) => {
                    let out = self.slot();
                    let r = rename(&at, &out);
                    (at, r)
                }
                Step::Made(at) => {
                    let r = match fs::remove_dir(&at) {
                        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
                        r => r,
                    };
                    (at, r)
                }
                Step::Saved { orig, saved } => {
                    if orig == stamp && !left.is_empty() {
                        left.push(format!("{} (kept out: the folder is not the old install)", orig.display()));
                        continue;
                    }
                    let r = rename(&saved, &orig);
                    (orig, r)
                }
            };
            if let Err(e) = r {
                left.push(format!("{}: {e}", at.display()));
            }
        }
        if left.is_empty() {
            let _ = fs::remove_dir_all(&self.backup);
        }
        left
    }
}

/// A rename in the install folder, `name` being the file to blame. Refused
/// because a file is open in another program (Windows also says "access is
/// denied" for one held open): the "in_use" code.
fn moved(from: &Path, to: &Path, name: &Path) -> Result<(), Failure> {
    rename(from, to).map_err(|e| {
        let held = cfg!(windows) && matches!(e.raw_os_error(), Some(5) | Some(32) | Some(33));
        let mut f = if held { Failure::new("in_use", e.to_string()) } else { Failure::from(e) };
        f.detail = format!("{}: {}", name.display(), f.detail);
        f
    })
}

/// fs::rename, tried again for a few seconds while Windows says the file is
/// in use or access is denied: an antivirus scanning the files just written
/// holds them for a moment. Anything else fails at once.
fn rename(from: &Path, to: &Path) -> io::Result<()> {
    let mut attempt = 0u64;
    loop {
        match fs::rename(from, to) {
            Err(e) if attempt < 8 && cfg!(windows) && matches!(e.raw_os_error(), Some(5) | Some(32) | Some(33)) => {
                attempt += 1;
                std::thread::sleep(std::time::Duration::from_millis(120 * attempt));
            }
            r => return r,
        }
    }
}

/// "<name>.old-<ms>": the window's own cleanup also knows app-win.old-<n>.
fn aside(to: &Path) -> PathBuf {
    let ms = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    let mut name = to.file_name().unwrap_or_default().to_os_string();
    name.push(format!(".old-{ms}"));
    to.with_file_name(name)
}

/// Leftovers of an earlier swap that could not be removed then. This one
/// deletes, so it matches ASCII case only: wider matching is for what is
/// kept or refused, never for what is removed.
fn sweep_old(dir: &Path) {
    let Ok(it) = fs::read_dir(dir) else { return };
    for e in it.flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        let old = WHOLE.iter().any(|w| {
            name.get(..w.len()).is_some_and(|head| head.eq_ignore_ascii_case(w))
                && name[w.len()..].strip_prefix(".old-").is_some_and(|ms| !ms.is_empty() && ms.bytes().all(|b| b.is_ascii_digit()))
        });
        if old && e.file_type().is_ok_and(|t| t.is_dir()) {
            let _ = fs::remove_dir_all(e.path());
        }
    }
}

/// A link (or a file) where the update needs a real folder: its own code,
/// it is the folder that is in the way, not the archive.
fn not_a_folder(to: &Path) -> Failure {
    Failure::new("blocked", format!("{} is a link or a file, not a folder; move it away and try again", to.display()))
}

/// app-win and node_modules: the old folder goes aside whole (as
/// <name>.old-<ms>, deleted when the update is done) and the new one moves in.
fn replace_whole(from: &Path, to: &Path, undo: &mut Undo) -> Result<(), Failure> {
    match fs::symlink_metadata(to) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => {}
        Err(e) => return Err(e.into()),
        Ok(m) if m.file_type().is_symlink() || !m.is_dir() => return Err(not_a_folder(to)),
        Ok(_) => undo.save_to(to, aside(to))?,
    }
    undo.place(from, to)
}

fn merge(from: &Path, to: &Path, undo: &mut Undo) -> Result<(), Failure> {
    let src = fs::symlink_metadata(from)?;
    let dst = match fs::symlink_metadata(to) {
        Ok(m) => Some(m),
        Err(e) if e.kind() == io::ErrorKind::NotFound => None,
        Err(e) => return Err(e.into()),
    };
    // Never write through a link or junction the folder happens to have.
    if dst.as_ref().is_some_and(|m| m.file_type().is_symlink()) {
        return Err(not_a_folder(to));
    }
    if src.is_dir() {
        match &dst {
            Some(m) if m.is_dir() => {}
            // a file where the release has a folder: aside, and the folder made
            Some(_) => {
                undo.save(to)?;
                undo.make_dir(to)?;
            }
            None => undo.make_dir(to)?,
        }
        let mut names: Vec<_> = fs::read_dir(from)?.map(|e| e.map(|e| e.file_name())).collect::<io::Result<_>>()?;
        names.sort();
        for name in names {
            merge(&from.join(&name), &to.join(&name), undo)?;
        }
        Ok(())
    } else {
        // the old file (or a folder where the release has a file) goes aside first
        if dst.is_some() {
            undo.save(to)?;
        }
        undo.place(from, to)
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    struct Tmp(PathBuf);
    impl Tmp {
        fn new(tag: &str) -> Tmp {
            let p = std::env::temp_dir().join(format!("loader-a-{tag}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&p);
            fs::create_dir_all(&p).unwrap();
            Tmp(p)
        }
    }
    impl Drop for Tmp {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn put(base: &Path, rel: &str, data: &str) {
        let p = base.join(rel);
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(p, data).unwrap();
    }

    fn staged_release(base: &Path, version: &str) -> PathBuf {
        let s = base.join(STAGING);
        put(&s, "DDNet AI.exe", "launcher");
        put(&s, ".version", version);
        put(&s, "app-win/DDNet AI.exe", "electron new");
        put(&s, "app-win/resources/app.asar", "new");
        put(&s, "node_modules/ws/index.js", "ws new");
        put(&s, "src/bot/bot.ts", "bot new");
        put(&s, "README.md", "readme new");
        // an archive that tried to bring the player's files is ignored for them
        put(&s, "settings.json", "{\"from\":\"zip\"}");
        s
    }

    #[test]
    fn fresh_install() {
        let t = Tmp::new("fresh");
        let s = staged_release(&t.0, "v1");
        apply_staged(&s, &t.0).unwrap();
        assert_eq!(fs::read_to_string(t.0.join(".version")).unwrap(), "v1");
        assert_eq!(fs::read_to_string(t.0.join("app-win/DDNet AI.exe")).unwrap(), "electron new");
        assert_eq!(fs::read_to_string(t.0.join("src/bot/bot.ts")).unwrap(), "bot new");
        assert!(!t.0.join("settings.json").exists());
    }

    #[test]
    fn update_keeps_the_players_files_and_swaps_whole_folders() {
        let t = Tmp::new("upd");
        put(&t.0, "DDNet AI.exe", "launcher old");
        put(&t.0, ".version", "v0");
        put(&t.0, "app-win/DDNet AI.exe", "electron old");
        put(&t.0, "app-win/old-only.dll", "stale");
        put(&t.0, "node_modules/gone/index.js", "stale");
        put(&t.0, "src/bot/bot.ts", "bot old");
        put(&t.0, "src/bot/local-note.txt", "mine");
        put(&t.0, "settings.json", "{\"nick\":\"me\"}");
        put(&t.0, "runs/clip.demo", "clip");
        put(&t.0, "update-token.txt", "token");
        fs::create_dir_all(t.0.join("app-win.old-123/x")).unwrap();
        let s = staged_release(&t.0, "v1");
        apply_staged(&s, &t.0).unwrap();
        assert_eq!(fs::read_to_string(t.0.join(".version")).unwrap(), "v1");
        assert_eq!(fs::read_to_string(t.0.join("DDNet AI.exe")).unwrap(), "launcher");
        assert_eq!(fs::read_to_string(t.0.join("app-win/DDNet AI.exe")).unwrap(), "electron new");
        assert!(!t.0.join("app-win/old-only.dll").exists());
        assert!(!t.0.join("node_modules/gone").exists());
        assert_eq!(fs::read_to_string(t.0.join("src/bot/bot.ts")).unwrap(), "bot new");
        assert_eq!(fs::read_to_string(t.0.join("src/bot/local-note.txt")).unwrap(), "mine");
        assert_eq!(fs::read_to_string(t.0.join("settings.json")).unwrap(), "{\"nick\":\"me\"}");
        assert_eq!(fs::read_to_string(t.0.join("runs/clip.demo")).unwrap(), "clip");
        assert_eq!(fs::read_to_string(t.0.join("update-token.txt")).unwrap(), "token");
        let left: Vec<String> = fs::read_dir(&t.0).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).filter(|n| n.contains(".old-")).collect();
        assert!(left.is_empty(), "{left:?}");
        assert!(!t.0.join(BACKUP).exists(), "the old files are gone once the update is done");
    }

    /// A link to another folder: a symlink, or on Windows a junction (no
    /// privilege needed; Rust and the loader see both as links).
    pub(crate) fn link_dir(target: &Path, link: &Path) {
        #[cfg(unix)]
        std::os::unix::fs::symlink(target, link).unwrap();
        #[cfg(windows)]
        {
            let out = std::process::Command::new("cmd").arg("/C").arg("mklink").arg("/J").arg(link).arg(target).output().unwrap();
            assert!(out.status.success(), "mklink /J: {out:?}");
        }
        assert!(fs::symlink_metadata(link).unwrap().file_type().is_symlink());
    }

    /// The old install of the undo tests, and the files it must still have.
    fn old_install(base: &Path) -> Vec<(&'static str, &'static str)> {
        let files = vec![
            ("DDNet AI.exe", "launcher old"),
            (".version", "v0"),
            ("README.md", "readme old"),
            ("app-win/DDNet AI.exe", "electron old"),
            ("app-win/old-only.dll", "stale"),
            ("node_modules/gone/index.js", "stale"),
            ("src/a.txt", "a old"),
            ("settings.json", "{\"nick\":\"me\"}"),
        ];
        for (rel, data) in &files {
            put(base, rel, data);
        }
        files
    }

    fn still_old(base: &Path, files: &[(&str, &str)]) {
        for (rel, data) in files {
            assert_eq!(fs::read_to_string(base.join(rel)).unwrap_or_else(|e| panic!("{rel}: {e}")), *data, "{rel}");
        }
        assert!(!base.join("src/aaa").exists(), "a folder the update made is gone again");
        assert!(!base.join(BACKUP).exists(), "the backup folder is gone once all is back");
        let left: Vec<String> = fs::read_dir(base).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).filter(|n| n.contains(".old-")).collect();
        assert!(left.is_empty(), "{left:?}");
    }

    #[test]
    fn a_failed_update_is_undone() {
        let t = Tmp::new("undo");
        let inst = t.0.join("inst");
        let files = old_install(&inst);
        // src\bot is a link to a folder outside: the update stops there, half way
        // (the launcher, README, app-win, node_modules and src\a.txt already moved)
        let outside = t.0.join("outside");
        put(&outside, "bot.ts", "outside");
        link_dir(&outside, &inst.join("src").join("bot"));
        let s = staged_release(&inst, "v1");
        put(&s, "src/a.txt", "a new");
        put(&s, "src/aaa/new.txt", "made by the update");
        let e = apply_staged(&s, &inst).unwrap_err();
        assert_eq!(e.code, "blocked", "{e}");
        assert!(e.detail.contains("undone"), "{e}");
        still_old(&inst, &files);
        assert_eq!(fs::read_to_string(outside.join("bot.ts")).unwrap(), "outside", "nothing written through the link");
        assert_eq!(fs::read_dir(&outside).unwrap().count(), 1);
    }

    #[test]
    fn an_undo_that_cannot_finish_leaves_no_old_stamp() {
        let t = Tmp::new("halfundo");
        put(&t.0, ".version", "v0");
        put(&t.0, "lib.js", "old");
        let mut undo = Undo::start(&t.0).unwrap();
        undo.save(&t.0.join(STAMP)).unwrap();
        undo.save(&t.0.join("lib.js")).unwrap();
        // the saved lib.js is lost (deleted by hand, say): it cannot go back
        let Some(Step::Saved { saved, .. }) = undo.steps.last() else { panic!() };
        fs::remove_file(saved).unwrap();
        let left = undo.roll_back();
        assert_eq!(left.len(), 2, "{left:?}");
        assert!(left[0].contains("lib.js") && left[1].contains(STAMP), "{left:?}");
        assert!(!t.0.join(STAMP).exists(), "a folder that is not the old install has no stamp");
        assert!(t.0.join(BACKUP).is_dir(), "the old stamp waits in the backup folder");
        // the next update starts over without it
        let s = staged_release(&t.0, "v1");
        apply_staged(&s, &t.0).unwrap();
        assert_eq!(fs::read_to_string(t.0.join(STAMP)).unwrap(), "v1");
        assert!(!t.0.join(BACKUP).exists());
    }

    #[test]
    fn the_backup_name_is_never_a_link_out() {
        let t = Tmp::new("backuplink");
        let outside = t.0.join("outside");
        put(&outside, "keep.txt", "mine");
        let inst = t.0.join("inst");
        let files = old_install(&inst);
        link_dir(&outside, &inst.join(BACKUP));
        // the leftover link is removed (not what it points at) and a real folder made
        let s = staged_release(&inst, "v1");
        apply_staged(&s, &inst).unwrap();
        assert_eq!(fs::read_to_string(outside.join("keep.txt")).unwrap(), "mine", "what the link pointed at is untouched");
        assert_eq!(fs::read_dir(&outside).unwrap().count(), 1, "nothing moved through the link");
        assert_eq!(fs::read_to_string(inst.join(STAMP)).unwrap(), "v1");
        assert!(!inst.join(BACKUP).exists());
        drop(files);
    }

    #[cfg(windows)]
    #[test]
    fn a_file_held_open_is_in_use_and_the_update_undone() {
        use std::os::windows::fs::OpenOptionsExt;
        let t = Tmp::new("inuse");
        let files = old_install(&t.0);
        put(&t.0, "src/bot/bot.ts", "bot old");
        let s = staged_release(&t.0, "v1");
        put(&s, "src/a.txt", "a new");
        put(&s, "src/aaa/new.txt", "made by the update");
        // an editor holding the bot's file: read shared, no delete, so it cannot be moved
        let held = fs::OpenOptions::new().read(true).share_mode(1).open(t.0.join("src/bot/bot.ts")).unwrap();
        let e = apply_staged(&s, &t.0).unwrap_err();
        drop(held);
        assert_eq!(e.code, "in_use", "{e}");
        assert!(e.detail.contains("bot.ts") && e.detail.contains("undone"), "{e}");
        still_old(&t.0, &files);
        assert_eq!(fs::read_to_string(t.0.join("src/bot/bot.ts")).unwrap(), "bot old");
    }

    #[test]
    fn the_players_files_whatever_their_case() {
        let t = Tmp::new("case");
        put(&t.0, "settings.json", "{\"nick\":\"me\"}");
        put(&t.0, "runs/clip.demo", "clip");
        put(&t.0, ".version", "v0");
        let s = staged_release(&t.0, "v1");
        put(&s, "Settings.JSON", "{\"from\":\"zip\"}");
        put(&s, "RUNS/clip.demo", "zip");
        put(&s, "Update-Token.txt", "zip");
        apply_staged(&s, &t.0).unwrap();
        let names: Vec<String> = fs::read_dir(&t.0).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
        for n in ["Settings.JSON", "RUNS", "Update-Token.txt"] {
            assert!(!names.contains(&n.to_string()), "{n} came from the archive: {names:?}");
        }
        assert_eq!(fs::read_to_string(t.0.join("runs/clip.demo")).unwrap(), "clip");
        assert_eq!(fs::read_to_string(t.0.join(".version")).unwrap(), "v1");
        assert!(listed(WHOLE, "App-Win") && listed(KEEP, "SETTINGS.json") && !listed(KEEP, "settings.json.bak"));
        assert!(listed(KEEP, "ſettings.json") && listed(KEEP, "RUNS") && listed(KEEP, ".LOADER-BACKUP"));
    }

    #[test]
    fn refuses_a_release_without_its_parts() {
        let t = Tmp::new("parts");
        let s = t.0.join(STAGING);
        put(&s, "DDNet AI.exe", "launcher");
        put(&s, ".version", "v1");
        put(&t.0, ".version", "v0");
        let e = apply_staged(&s, &t.0).unwrap_err();
        assert_eq!(e.code, "layout");
        // nothing moved, the old stamp is still there
        assert_eq!(fs::read_to_string(t.0.join(".version")).unwrap(), "v0");
    }

    #[test]
    fn picking_a_folder() {
        let t = Tmp::new("pick");
        let empty = t.0.join("empty");
        fs::create_dir(&empty).unwrap();
        assert_eq!(pick_target(&empty), empty);
        let missing = t.0.join("missing");
        assert_eq!(pick_target(&missing), missing);
        let games = t.0.join("games");
        put(&games, "other/game.exe", "x");
        assert_eq!(pick_target(&games), games.join("DDNet AI"));
        let inst = t.0.join("inst");
        put(&inst, "DDNet AI.exe", "x");
        assert_eq!(pick_target(&inst), inst.join("DDNet AI"), "a lone launcher is not an install");
        put(&inst, "app-win/DDNet AI.exe", "x");
        assert_eq!(pick_target(&inst), inst);
        check_writable(&t.0.join("new/deeper")).unwrap();
        assert!(!t.0.join("new").exists(), "checking creates nothing");
        assert!(!t.0.join(".loader-write-test").exists());
        check_writable(&inst).unwrap();
    }

    #[test]
    fn not_running_when_nothing_is_open() {
        let t = Tmp::new("run");
        ensure_not_running(&t.0).unwrap();
        put(&t.0, "app-win/DDNet AI.exe", "x");
        ensure_not_running(&t.0).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn running_when_the_window_is_held_open() {
        use std::os::windows::fs::OpenOptionsExt;
        let t = Tmp::new("held");
        put(&t.0, "app-win/DDNet AI.exe", "x");
        // a running program's image: others may read it, nobody may write it
        let _held = fs::OpenOptions::new().read(true).share_mode(1).open(t.0.join("app-win/DDNet AI.exe")).unwrap();
        assert_eq!(ensure_not_running(&t.0).unwrap_err().code, "running");
    }
}

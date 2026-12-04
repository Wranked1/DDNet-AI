// The DDNet AI loader's window. The page (ui/) shows the latest release and
// one big button; every step behind it is in loader-core. The page reaches
// only the commands below: it never passes a path or an address, the folder
// and the release live here, on the Rust side.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod selftest;

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use loader_core::config::Config;
use loader_core::net::{self, Client};
use loader_core::pipeline::{self, Emit, Gate, Progress, Quit};
use loader_core::release::{self, Relation, Release};
use loader_core::{apply, Failure, EXE};
use serde::Serialize;
use tauri::ipc::Channel;
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_dialog::DialogExt;

const GITHUB: &str = "https://github.com/Wranked1/DDNet-AI";
const TELEGRAM: &str = "https://t.me/aiddnet";

struct Loader {
    /// %LOCALAPPDATA%\DDNet AI Loader: loader.json, the partial download, the WebView's data.
    data: PathBuf,
    default_dir: PathBuf,
    lang: &'static str,
    client: Client,
    cfg: Mutex<Config>,
    /// The release the last check found; install takes it from here.
    release: Mutex<Option<Release>>,
    /// A close against a running install: stops it before the layout, waits for it during.
    gate: Gate,
    busy: AtomicBool,
    /// Set once the loader is closing: nothing is launched any more.
    exiting: AtomicBool,
    /// `--smoke-dialog` (CI only): once the page is up, open the folder
    /// picker, log when it closes, and exit.
    smoke_dialog: bool,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

impl Loader {
    fn dir(&self) -> PathBuf {
        lock(&self.cfg).dir.clone().unwrap_or_else(|| self.default_dir.clone())
    }

    fn desktop(&self) -> bool {
        lock(&self.cfg).desktop.unwrap_or(true)
    }

    fn log(&self, msg: &str) {
        log_to(&self.data, msg);
    }

    fn save(&self) {
        let cfg = lock(&self.cfg).clone();
        let _ = cfg.save(&self.data);
    }
}

/// One line in loader.log, in the loader's own folder: what happened, for a
/// player's bug report. It never leaves the machine. Over 256 KB it starts over.
fn log_to(data: &Path, msg: &str) {
    use std::io::Write;
    let p = data.join("loader.log");
    if std::fs::metadata(&p).map(|m| m.len() > 256 * 1024).unwrap_or(false) {
        let _ = std::fs::remove_file(&p);
    }
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&p) {
        let t = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
        let _ = writeln!(f, "{t} {msg}");
    }
}

/// %LOCALAPPDATA%, where per-user programs and their data live (elsewhere,
/// for a build on Linux, the XDG data folder).
fn local_app_data() -> PathBuf {
    std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("XDG_DATA_HOME").map(PathBuf::from))
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".local").join("share")))
        .unwrap_or_else(std::env::temp_dir)
}

/// The window's own rule (app/ui/i18n.js resolveLang): Russian when any of
/// the system's languages is Russian, English otherwise.
fn system_lang() -> &'static str {
    if sys_locale::get_locales().any(|l| l.to_ascii_lowercase().starts_with("ru")) {
        "ru"
    } else {
        "en"
    }
}

#[derive(Serialize)]
struct Info {
    lang: &'static str,
    dir: String,
    default_dir: String,
    exe: bool,
    version: String,
    desktop: bool,
    loader: &'static str,
}

fn info_of(l: &Loader) -> Info {
    let dir = l.dir();
    let inst = release::installed(&dir);
    Info {
        lang: l.lang,
        dir: dir.display().to_string(),
        default_dir: l.default_dir.display().to_string(),
        exe: inst.exe,
        version: inst.version,
        desktop: l.desktop(),
        loader: env!("CARGO_PKG_VERSION"),
    }
}

#[derive(Serialize)]
struct CheckOut {
    tag: String,
    published_at: String,
    size: u64,
    notes: String,
    relation: Relation,
    exe: bool,
    version: String,
}

fn check_of(l: &Loader, rel: Release) -> CheckOut {
    let dir = l.dir();
    let inst = release::installed(&dir);
    let laid = lock(&l.cfg).laid.clone().filter(|x| x.dir == dir);
    let out = CheckOut {
        tag: rel.tag.clone(),
        published_at: rel.published_at.clone(),
        size: rel.zip.size,
        notes: release::notes_line(&rel.body, l.lang == "ru"),
        relation: release::relation(&inst, &rel, laid.as_ref()),
        exe: inst.exe,
        version: inst.version,
    };
    *lock(&l.release) = Some(rel);
    out
}

#[tauri::command]
fn info(l: State<'_, Loader>) -> Info {
    info_of(&l)
}

/// The page is drawn: show the window (it starts hidden, so the dark theme never flashes white).
#[tauri::command]
fn ready(window: WebviewWindow, l: State<'_, Loader>) {
    l.log("page ready");
    let _ = window.show();
    let _ = window.set_focus();
    if l.smoke_dialog {
        // CI opens the "change" folder picker under the DLL rule and closes
        // it from outside (loader.yml); the loader must live through it.
        let (start, lang) = (l.dir(), l.lang);
        let app = window.app_handle().clone();
        tauri::async_runtime::spawn(async move {
            let picked = tauri::async_runtime::spawn_blocking(move || pick_folder(window, start, lang)).await;
            let what = match &picked {
                Ok(None) => "cancelled",
                Ok(Some(_)) => "a folder picked",
                Err(_) => "the picker's thread failed",
            };
            app.state::<Loader>().log(&format!("dialog smoke: the folder picker opened and closed ({what})"));
            app.exit(if matches!(picked, Ok(None)) { 0 } else { 1 });
        });
    }
}

#[tauri::command]
fn minimize(window: WebviewWindow) {
    let _ = window.minimize();
}

/// The close button, Alt+F4 or the taskbar. True: closing now (a download
/// is stopped, what came stays for next time). False: the files are being
/// moved into the folder; the loader closes by itself once they are in
/// place (install below), so the folder is never left half laid out. A
/// close asked again a minute after the first one closes anyway.
#[tauri::command]
fn quit(app: AppHandle, l: State<'_, Loader>) -> bool {
    match l.gate.ask_quit() {
        Quit::Deferred => {
            l.log("close asked while the files are moved: closing once they are in place");
            return false;
        }
        Quit::Forced => l.log(&format!(
            "close asked again {} s after the first while the files are still moved: closing anyway; the folder may be left without its .version",
            pipeline::CLOSE_ESCAPE.as_secs()
        )),
        Quit::Now => {}
    }
    l.exiting.store(true, Ordering::SeqCst);
    app.exit(0);
    true
}

#[tauri::command]
fn cancel(l: State<'_, Loader>) {
    l.gate.cancel();
}

/// The two links of the window, opened in the default browser. Only these.
#[tauri::command]
fn open_link(which: String) {
    let url = match which.as_str() {
        "github" => GITHUB,
        "telegram" => TELEGRAM,
        _ => return,
    };
    let _ = open::that_detached(url);
}

/// The latest release and how the install stands against it.
#[tauri::command]
async fn check(l: State<'_, Loader>) -> Result<CheckOut, Failure> {
    let cache = lock(&l.cfg).cache.clone();
    let (rel, fresh) = match net::latest(&l.client, cache.as_ref()).await {
        Ok(r) => r,
        Err(e) => {
            let f = Failure::from(e);
            l.log(&format!("check failed: {f}"));
            return Err(f);
        }
    };
    let cached = fresh.is_none();
    if let Some(c) = fresh {
        lock(&l.cfg).cache = Some(c);
        l.save();
    }
    let out = check_of(&l, rel);
    l.log(&format!("check ok: {} {:?}{}", out.tag, out.relation, if cached { " (not modified)" } else { "" }));
    Ok(out)
}

#[derive(Serialize)]
struct Picked {
    info: Info,
    check: Option<CheckOut>,
}

/// The system's folder picker over the window, opened at `start` or the
/// nearest existing folder above it. Blocks until it is closed: call it off
/// the main thread.
fn pick_folder(w: WebviewWindow, start: PathBuf, lang: &str) -> Option<tauri_plugin_dialog::FilePath> {
    let title = if lang == "ru" { "Папка для DDNet AI" } else { "Folder for DDNet AI" };
    let mut d = w.dialog().file().set_parent(&w).set_title(title);
    let from = if start.is_dir() { Some(start) } else { start.parent().filter(|p| p.is_dir()).map(Path::to_path_buf) };
    if let Some(from) = from {
        d = d.set_directory(from);
    }
    d.blocking_pick_folder()
}

/// The "change" button: the system's folder picker. A folder that is not an
/// install and not empty gets a "DDNet AI" folder inside it (apply::pick_target).
#[tauri::command]
async fn choose_dir(window: WebviewWindow, l: State<'_, Loader>) -> Result<Option<Picked>, Failure> {
    if l.busy.load(Ordering::SeqCst) {
        return Err(Failure::new("busy", ""));
    }
    let (start, lang) = (l.dir(), l.lang);
    let picked = tauri::async_runtime::spawn_blocking(move || pick_folder(window, start, lang)).await.map_err(|e| Failure::new("io", e.to_string()))?;
    let Some(picked) = picked else { return Ok(None) };
    let picked = picked.into_path().map_err(|e| Failure::new("io", e.to_string()))?;
    let dir = apply::pick_target(&picked);
    apply::check_writable(&dir)?;
    lock(&l.cfg).dir = Some(dir);
    l.save();
    let rel = lock(&l.release).clone();
    let check = rel.map(|rel| check_of(&l, rel));
    Ok(Some(Picked { info: info_of(&l), check }))
}

/// The folder and the last checked release again, without the network
/// (after a failed or cancelled install the folder may have changed).
#[tauri::command]
fn status(l: State<'_, Loader>) -> Picked {
    let rel = lock(&l.release).clone();
    let check = rel.map(|rel| check_of(&l, rel));
    Picked { info: info_of(&l), check }
}

#[derive(Serialize)]
struct Installed {
    version: String,
    /// Set when the files are in place but a shortcut could not be made.
    shortcut_error: Option<String>,
}

/// The big button: download, verify, lay out, shortcuts. Progress goes to the
/// page through `on_progress`.
#[tauri::command]
async fn install(app: AppHandle, l: State<'_, Loader>, desktop: bool, on_progress: Channel<Progress>) -> Result<Installed, Failure> {
    let rel = lock(&l.release).clone().ok_or_else(|| Failure::new("bad", "no release has been checked yet"))?;
    if l.busy.swap(true, Ordering::SeqCst) {
        return Err(Failure::new("busy", ""));
    }
    // and not while another installer window installs (held until after the layout)
    let install_lock = match pipeline::lock_install(&l.data) {
        Ok(f) => f,
        Err(e) => {
            l.busy.store(false, Ordering::SeqCst);
            l.log(&format!("install refused: {e}"));
            return Err(e);
        }
    };
    l.gate.reset();
    lock(&l.cfg).desktop = Some(desktop);
    l.save();
    let dir = l.dir();
    let work = l.data.join("download");
    let emit: Emit = Arc::new(move |p| {
        let _ = on_progress.send(p);
    });
    let result = async {
        apply::check_writable(&dir)?;
        let version = pipeline::install(&l.client, &rel, &dir, &work, &l.gate, &emit).await?;
        emit(Progress::Shortcuts);
        let shortcut_error = shortcuts(&app, &dir, desktop).await.err().map(|e| e.to_string());
        emit(Progress::Done { version: version.clone() });
        Ok::<_, Failure>(Installed { version, shortcut_error })
    }
    .await;
    let close_now = l.gate.leave_layout();
    drop(install_lock);
    l.busy.store(false, Ordering::SeqCst);
    match &result {
        Ok(r) => {
            l.log(&format!("install ok: {} {} in {}{}", rel.tag, r.version, dir.display(), r.shortcut_error.as_ref().map(|e| format!(", shortcut: {e}")).unwrap_or_default()));
            // which release this folder holds now, for the next check
            lock(&l.cfg).laid = Some(release::Laid { dir: dir.clone(), tag: rel.tag.clone(), sha: r.version.clone(), published_at: rel.published_at.clone() });
            l.save();
        }
        Err(e) => l.log(&format!("install failed: {e}")),
    }
    if close_now {
        // closed during the layout: it is done, now the loader closes (and launches nothing)
        l.log("closing, as asked during the layout");
        l.exiting.store(true, Ordering::SeqCst);
        app.exit(0);
    }
    result
}

/// "DDNet AI" in the Start menu, and on the desktop when asked, both to the
/// installed DDNet AI.exe.
#[cfg(windows)]
async fn shortcuts(app: &AppHandle, dir: &Path, desktop: bool) -> Result<(), Failure> {
    let p = app.path();
    let io = |e: tauri::Error| Failure::new("io", e.to_string());
    let programs = p.data_dir().map_err(io)?.join("Microsoft").join("Windows").join("Start Menu").join("Programs");
    let desk = if desktop { Some(p.desktop_dir().map_err(io)?) } else { None };
    let dir = dir.to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        let target = dir.join(EXE);
        loader_core::win::create_shortcut(&programs.join("DDNet AI.lnk"), &target, &dir, "DDNet AI")?;
        if let Some(d) = desk {
            loader_core::win::create_shortcut(&d.join("DDNet AI.lnk"), &target, &dir, "DDNet AI")?;
        }
        Ok(())
    })
    .await
    .map_err(io)?
}

#[cfg(not(windows))]
async fn shortcuts(_app: &AppHandle, _dir: &Path, _desktop: bool) -> Result<(), Failure> {
    Ok(())
}

/// Starts the installed bot and closes the loader a moment later.
#[tauri::command]
fn launch(app: AppHandle, l: State<'_, Loader>) -> Result<(), Failure> {
    // Not over an install that is still moving files, nor once the loader is closing.
    if l.busy.load(Ordering::SeqCst) || l.exiting.load(Ordering::SeqCst) {
        return Err(Failure::new("busy", ""));
    }
    let dir = l.dir();
    let exe = dir.join(EXE);
    if !exe.is_file() {
        return Err(Failure::new("launch", format!("{} is not there", exe.display())));
    }
    let mut cmd = std::process::Command::new(&exe);
    cmd.current_dir(&dir);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP: the bot outlives the loader.
        cmd.creation_flags(0x0000_0008 | 0x0000_0200);
    }
    cmd.spawn().map_err(|e| Failure::new("launch", e.to_string()))?;
    l.log(&format!("launched {}", exe.display()));
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(1500));
        app.exit(0);
    });
    Ok(())
}

/// One loader at a time: two would write the same partial download. The
/// lock file is held open without sharing; a second loader cannot open it.
fn single_instance(data: &Path) -> Result<Option<std::fs::File>, ()> {
    let mut o = std::fs::OpenOptions::new();
    o.read(true).write(true).create(true).truncate(false);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        o.share_mode(0);
    }
    match o.open(data.join("loader.lock")) {
        Ok(f) => Ok(Some(f)),
        // ERROR_SHARING_VIOLATION: another loader holds it.
        Err(e) if e.raw_os_error() == Some(32) && cfg!(windows) => Err(()),
        // Any other trouble with the file is no reason not to start.
        Err(_) => Ok(None),
    }
}

fn alert(lang: &str, ru: &str, en: &str) {
    #[cfg(windows)]
    loader_core::win::alert("DDNet AI", if lang == "ru" { ru } else { en });
    #[cfg(not(windows))]
    eprintln!("{}", if lang == "ru" { ru } else { en });
}

fn main() {
    // Before anything loads a DLL: System32 only, never the folder the exe
    // was run from (Downloads). The exe's own imports: build.rs. The
    // no-dll-rule feature is CI's negative control build only, never released.
    #[cfg(all(windows, not(feature = "no-dll-rule")))]
    let dll_search = loader_core::win::harden_dll_search();
    #[cfg(all(windows, feature = "no-dll-rule"))]
    let dll_search: Result<(), String> = Err("built without the DLL rule (CI's control build)".into());
    let args: Vec<String> = std::env::args().collect();
    if args.get(1).map(String::as_str) == Some("--selftest") {
        std::process::exit(selftest::run(&args[2..]));
    }
    let lang = system_lang();
    let data = local_app_data().join("DDNet AI Loader");
    let _ = std::fs::create_dir_all(&data);
    #[cfg(windows)]
    {
        if let Err(e) = &dll_search {
            log_to(&data, &format!("SetDefaultDllDirectories failed: {e}"));
        }
    }
    let Ok(_lock) = single_instance(&data) else {
        alert(lang, "Установщик DDNet AI уже открыт.", "The DDNet AI installer is already open.");
        return;
    };
    let cfg = Config::load(&data);
    let default_dir = local_app_data().join("DDNet AI");
    // The staging folder of an install that was cut off (a crash, a power
    // cut): nothing else can be using it now that this is the one loader.
    let staging = cfg.dir.clone().unwrap_or_else(|| default_dir.clone()).join(apply::STAGING);
    if staging.exists() {
        let r = std::fs::remove_dir_all(&staging);
        log_to(&data, &format!("leftover {}: {}", staging.display(), r.map(|_| "removed".to_string()).unwrap_or_else(|e| e.to_string())));
    }
    let client = match net::client() {
        Ok(c) => c,
        Err(e) => {
            alert(lang, &format!("Не удалось начать: {e}"), &format!("Could not start: {e}"));
            return;
        }
    };
    let loader = Loader {
        data: data.clone(),
        default_dir,
        lang,
        client,
        cfg: Mutex::new(cfg),
        release: Mutex::new(None),
        gate: Gate::default(),
        busy: AtomicBool::new(false),
        exiting: AtomicBool::new(false),
        smoke_dialog: args.iter().skip(1).any(|a| a == "--smoke-dialog"),
    };
    log_to(&data, &format!("start v{} lang={lang}", env!("CARGO_PKG_VERSION")));
    // Without WebView2 there is no window: say so in a plain message box
    // (Tauri would only panic inside its setup).
    match tauri::webview_version() {
        Ok(v) => log_to(&data, &format!("webview {v}")),
        Err(e) => {
            log_to(&data, &format!("no WebView2: {e}"));
            alert(
                lang,
                "Установщику DDNet AI нужен Microsoft Edge WebView2, а его нет на этом компьютере (он есть в Windows 11 и обычно в Windows 10).\n\nПоставь его с сайта Microsoft: go.microsoft.com/fwlink/p/?LinkId=2124703, затем запусти установщик снова.",
                "The DDNet AI installer needs Microsoft Edge WebView2, which this computer does not have (it is part of Windows 11 and usually of Windows 10).\n\nInstall it from Microsoft: go.microsoft.com/fwlink/p/?LinkId=2124703, then run the installer again.",
            );
            return;
        }
    }
    let webview_data = data.join("webview");
    let result = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(loader)
        .invoke_handler(tauri::generate_handler![info, status, ready, minimize, quit, cancel, open_link, check, choose_dir, install, launch])
        // Alt+F4 or the taskbar's close during an install: the page asks
        // first, as for its own close button (quit above).
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.state::<Loader>().busy.load(Ordering::SeqCst) {
                    api.prevent_close();
                    let _ = window.emit("close-asked", ());
                }
            }
        })
        .setup(move |app| {
            let title = if lang == "ru" { "Установка DDNet AI" } else { "DDNet AI installer" };
            let w = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title(title)
                .inner_size(560.0, 600.0)
                .resizable(false)
                .maximizable(false)
                .decorations(false)
                .shadow(true)
                .center()
                .visible(false)
                .data_directory(webview_data)
                .build()?;
            // The page shows the window once drawn; this shows it anyway if the page never says so.
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_secs(3));
                let _ = w.show();
            });
            Ok(())
        })
        .run(tauri::generate_context!());
    if let Err(e) = result {
        log_to(&data, &format!("window failed: {e}"));
        alert(lang, &format!("Окно установщика не открылось: {e}"), &format!("The installer window did not open: {e}"));
    }
}

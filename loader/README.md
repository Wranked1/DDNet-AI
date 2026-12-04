# DDNet AI loader

A small Windows program (Tauri 2, the system's WebView2) that installs the
latest DDNet AI release from GitHub and starts the bot. Players run it once;
after that the bot updates itself.

What it does, step by step:

1. Asks the GitHub API for the latest release of Wranked1/DDNet-AI (no
   token; an ETag keeps repeat checks off the hourly limit). Offline or
   rate-limited with an install in place, it offers to launch that.
2. Compares the folder's `.version` with the release: the same commit means
   Launch. A commit the loader itself laid out (kept in `loader.json`) is told
   by the releases' own tags and publish times: an earlier release means
   Update, the same or a later one Launch. Any other stamp (the bot updated
   itself) is told by when it was written: after the release came out means
   Launch, before it Update. No install means Install.
3. Takes the zip's SHA-256 from the release's `SHA256SUMS.txt` (and checks it
   agrees with GitHub's own asset digest), downloads `ddnet-ai.zip` into
   `%LOCALAPPDATA%\DDNet AI Loader\download`, resuming a partial file with a
   Range request, and refuses the file on a mismatch (it is deleted). The
   checksum file comes from the same release as the zip: it catches a broken
   or cut-off download, not a release that was itself replaced (whoever can
   change one asset of the release can change both).
4. Unzips into a staging folder inside the install folder. Every name is
   checked first (core/src/entry.rs): nothing absolute, no `..`, no drive
   letters or streams, no device names, no links; a bad archive writes nothing.
5. Moves the files in: `app-win` and `node_modules` whole, the rest file by
   file, so `settings.json`, `runs/` and `update-token.txt` stay; `.version`
   is written last. Every old file a new one replaces is moved aside first
   (`.loader-backup`, `app-win.old-<n>`) and deleted once all is in place; if
   a step fails (a file held open by another program, a link where a folder
   belongs), what was done is undone and the old `.version` put back, so the
   old install stays as it was. If the undo itself cannot finish, or the
   loader is cut off half way (a crash, a power cut), the folder is left
   without `.version`, and the loader offers to lay the release out again
   (a leftover staging folder goes when the loader next starts). Refuses
   while the DDNet AI window runs (its exe is held open), checked before the
   unzip and again right before anything moves, and while another installer
   window installs.
6. Makes a Start-menu shortcut (and a desktop one when asked) and starts
   `DDNet AI.exe`.

Only GitHub is contacted: HTTPS only, redirects only to GitHub's own hosts.
No telemetry. What happened is written to `loader.log` in
`%LOCALAPPDATA%\DDNet AI Loader` (start, each check, install and launch), for
a player's bug report; it never leaves the machine.

Layout: `core/` is the logic and its tests (no window), `src-tauri/` the
window and `--selftest`, `ui/` the page. The page uses the window's own
`app/ui/shell.css`, fonts and icons, copied into `ui/shared/` by
`tools/sync-ui.mjs` before a build.

Build (Windows): `node loader/tools/sync-ui.mjs`, then in `loader/`
`cargo build -p ddnet-ai-loader --release` (Rust as pinned in
`loader/rust-toolchain.toml`). CI does this in `.github/workflows/loader.yml`,
which only runs by hand (`gh workflow run loader.yml --ref <branch>`), and
uploads the exe as an artifact: `DDNet-AI-Installer.exe`,
`DDNet-AI-Installer.exe.sha256` and `DDNet-AI-Installer.BUILD.txt` (its
SHA-256, the commit, the run, the Rust version and whether the build cache
was used). The build cache is off unless the run asks for it (`-f
cache=true`); the exe for a release is built without it, and the release
tooling refuses one whose record does not say "run by hand, no build cache".
The run a release's record names is in the maintainer's own repository, where
the releases are put together. That build takes `app/ui/shell.css` with its
comments, which this repository's copy does not have, so an exe built from
this tree differs from the released one in those bytes and in nothing that
runs.

DLLs come from System32 only (`/DEPENDENTLOADFLAG:0x800` for the exe's own
imports, `SetDefaultDllDirectories` for everything loaded later), since the
installer is run from Downloads. CI runs the exe from a folder of broken DLLs
named after what it loads and opens the folder picker there, under the rule.
It then builds the same exe without the rule (feature `no-dll-rule`, never
released), which must not even reach `main` beside the same DLLs: that shows
the check catches a missing `/DEPENDENTLOADFLAG`. It does not single out
`SetDefaultDllDirectories` (for what is loaded later); the picker step runs
with it, and the release exe is checked for the flag itself.

Closing the window while the files are being moved waits for the end; a
second close a minute after the first closes anyway (logged), the way out of
a layout that hangs.

A release uploads the exe and its build record next to `ddnet-ai.zip` and
`ddnet-ai-linux.tar.gz`, with the release's own `SHA256SUMS.txt` listing all
four (the installer refuses a release without one).

Preview pictures without building: `node loader/tools/preview.mjs <folder>`.

The exe is not code-signed, so Windows SmartScreen warns on first run
("More info", then "Run anyway").

Known, for the next release: the bot's own updater replaces the bot's
files but not `app-win` (the window), so an install the bot updated past a
release counts as current here even when its window is older than that
release's.

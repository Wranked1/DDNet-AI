<div align="center">

<img src="assets/logo.png" width="112" alt="">

# DDNet AI

**A bot that plays block in DDNet by itself**

It throws the hook, swings the hammer, puts opponents into freeze and gets itself out of it.<br>
Every move is checked in the game's real physics, 25 times a second.

[Русский](README.md) · **English** · [Project page](https://wranked1.github.io/DDNet-AI/en/)

[![Windows 10 and 11](https://img.shields.io/badge/Windows-10%20%7C%2011-0078D4?logo=windows&logoColor=white)](#quick-start)
[![DDNet 20](https://img.shields.io/badge/DDNet-20-E07A2E)](https://ddnet.org)
[![Electron 44](https://img.shields.io/badge/Electron-44-47848F?logo=electron&logoColor=white)](#the-window)

[Quick start](#quick-start) · [The window](#the-window) · [How it plays](#how-it-plays) · [Controls](#controls) · [FAQ](#faq)

<img src="assets/en/window.png" width="900" alt="The DDNet AI window: the bot fighting on Copy Love Box">

</div>

## Quick start

> [!CAUTION]
> **Official DDNet AI builds are distributed only through this repository and its GitHub Releases.** Builds from Telegram, Discord, file-sharing sites, or other repositories are unofficial and may be modified by third parties. If you did not get the file here, do not run it. Releases publish `SHA256SUMS.txt`; verify the hash before running.


**The installer.** Download **`DDNet-AI-Installer.exe`** from the [latest release](https://github.com/Wranked1/DDNet-AI/releases/latest) and run it: it downloads the bot, checks it and starts it. Windows SmartScreen may warn that the file is unsigned: click "More info", then "Run anyway". The installer's source is in [`loader/`](loader) and it is built on GitHub Actions by [`.github/workflows/loader.yml`](.github/workflows/loader.yml); its SHA-256 is in the release's `SHA256SUMS.txt` and its build record in `DDNet-AI-Installer.BUILD.txt`.

**The manual way:**

1. Download **`ddnet-ai.zip`** from the [latest release](https://github.com/Wranked1/DDNet-AI/releases/latest) and unpack it anywhere.
2. Double-click **`DDNet AI.exe`**.

Nothing else to install: the window and Node.js are inside. The window restarts the bot if it falls over, and keeps it updated.

> [!NOTE]
> `DDNet AI.exe` is not code-signed, so the first time Windows may show "Windows protected your PC". Click "More info", then "Run anyway".

The bot asks for its name, clan and skin, then goes to play. The server field can stay empty: the bot then joins the liveliest block server without a password by itself, and moves on when that one empties. The answers are saved in `settings.json`, and next time it joins the server by itself.

The window speaks English or Russian: it follows the system, and the language is also a setting (Settings, App, Language). The bot's page, its replies and its console follow the window.

<details>
<summary><b>Linux and macOS</b></summary>
<br>

**Linux (x86_64):** the window is here too, and Node.js does not have to be installed.

1. Download **`ddnet-ai-linux.tar.gz`** from the [latest release](https://github.com/Wranked1/DDNet-AI/releases/latest) and unpack it: `tar xzf ddnet-ai-linux.tar.gz`.
2. Run `./"DDNet AI.sh"` in the `ddnet-ai` folder (if it does not run, for example after an older updater copied it without the executable bit, run `chmod +x "DDNet AI.sh"` once or start it as `sh "DDNet AI.sh"`). To get DDNet AI into the applications menu, run `./"DDNet AI.sh" --install-desktop` once; the `ddnet-ai.desktop` file in the folder also opens with a double-click, but GNOME may ask you to "Allow Launching".

The window updates with the bot, as on Windows; if a new version asks for another Electron, `DDNet AI.sh` downloads it at launch. If the kernel does not allow Chromium's sandbox (Ubuntu 24.04, for one), the script starts the window without it: the window opens only its own pages and the bot's page on `127.0.0.1`. The tray icon shows where there is a notification area (KDE, XFCE, GNOME with the AppIndicator extension); without one the close button closes the window. Under Wayland the global pause key may not work, and the window has a pause button. Starting with the system is not supported on Linux yet.

Without the window, in a console (a headless server, macOS): install [Node.js](https://nodejs.org) 24 or newer and run `./run.sh` in the bot's folder. The bot's page opens in the browser at `http://localhost:7777`, and you can type commands in the console. The desktop window is not built for macOS yet.

</details>

## The window

<table>
  <tr>
    <td width="50%"><img src="assets/en/game.png" alt="The bot drags an opponent with the hook on Copy The Box TF"></td>
    <td width="50%"><img src="assets/en/scoreboard.png" alt="The scoreboard over the game"></td>
  </tr>
  <tr>
    <td align="center"><sub>The game in DDNet's graphics: skins, hook, freeze, names over the players</sub></td>
    <td align="center"><sub>Scoreboard, freeze feed, ping</sub></td>
  </tr>
  <tr>
    <td><img src="assets/en/servers.png" alt="The DDNet server list"></td>
    <td><img src="assets/en/setup.png" alt="The first-launch setup"></td>
  </tr>
  <tr>
    <td align="center"><sub>DDNet servers, searchable by map, mode and player name</sub></td>
    <td align="center"><sub>First launch: a couple of fields and the bot goes to play</sub></td>
  </tr>
</table>

- **The game as in the client.** The map, skins, hook, hammer and emotes are drawn with the graphics of your own DDNet install. The camera follows the bot or any player.
- **Servers.** The whole DDNet list with search, filters and favorites. "Play here" moves the bot to the chosen server.
- **Ad.** The home screen has one ad block, always marked "Ad". Its text comes from an `ad.json` file on the project's GitHub: one request at launch and at most every 6 hours, with no identifiers; nothing is requested with `--offline`.
- **Pause from anywhere.** From the window, the tray, the taskbar thumbnail and with <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>F9</kbd> from any program, even from the game itself.
- **Team, war and ignore.** Every player on the server has buttons: "team" (the bot leaves them alone), "war" (it always goes for them), "ignore" (it neither touches nor answers them). The same lists as `!friend`, `!war` and `!ignore`.
- **Keys for the bot.** <kbd>F3</kbd> and <kbd>F4</kbd> vote for it, and buttons make it `/kill`, go to the spectators, show an emote or call a server vote.
- **Mini mode.** A small window on top of everything, to watch the bot while you play yourself.
- **Log and notifications.** The bot disconnected, came back, updated: the window tells you.
- **Messages to players.** Once a minute the bot whispers to one player where to get it and, when nobody is left, says it in the public chat at most every 3 minutes; switch it off in the settings or with `!announce off`.
- **A bug report.** "Collect a bug report" puts the clips, map memory and the demos you pick into one zip on the desktop. The server password stays out of it.
- **Proxies.** In Settings, the Server section, each bot can have its own SOCKS5 proxy (it has to be SOCKS5 with UDP: HTTP proxies do not carry the game), so the two bots join from different addresses.

<p align="center"><img src="assets/en/mini.png" width="420" alt="Mini mode"><br><sub>Mini mode over the game</sub></p>

## How it plays

The bot keeps its own copy of DDNet 20 physics and on every step runs dozens of options half a second ahead in it: where to run, when to jump, where and when to throw the hook, when to hit. It picks the one after which the opponent is closer to freeze and the bot itself is further from it.

| | |
|---|---|
| **Hooks from a distance** | throws the hook from afar, like strong players do, instead of walking up close |
| **Holds and drags** | leads the opponent on the hook to the freeze and finishes with the hammer |
| **Minds its ping** | rolls the world forward by its own delay, counting the keys already on their way to the server |
| **Picks its target** | does not stick to someone already frozen when a free one is nearby |
| **Gets out by itself** | if it is stuck in freeze and nobody saves it, it does `/kill` |

> [!NOTE]
> The bot does not look at the screen and presses nothing for you. It is a separate player: it joins the server by itself, like a normal client, and you can play DDNet on the same computer at the same time.

## Gores mode

In the gores mode (the mode button or `!style gores`) the bot does not fight: it runs the course of a gores map from the start to the finish. Once the mode is picked, it solves the route ahead of time on a background thread (from ten seconds to a few minutes) and saves it on disk. If the project's shared route base already has a ready route for the map, it fetches that one and checks it here. Then it runs the route from the start line to the finish and keeps looking for a faster one in the background.

Pick it with the mode button (it shows when the map has a gores course) or with `!style gores`. It is on by default; `!gores off` (or the switch in the window's settings) turns it off and ends a run that is under way, `!gores on` brings it back.

## Solo race

On by default (`!solorace off` or the "Solo race" switch in the window's settings turns it off): one bot runs a race map (one from the Solo category, say) from the start to the finish, no second bot needed. Join a server with such a map and press the "Race" mode button or type `!style ddrace`. Ready routes for Verification 3.3, Verification 2, Buckle Up, Old Style, Cavity, Flappy Bird, Fly to the Legends 2, Fly out of hell and 2+2=green come with the bot (it checks each in full and runs it at once; the long ones, Flappy Bird and Fly out of hell, hold only on a very steady connection). Without a ready route for the map the bot searches for one itself: the window shows how far the search has got, and meanwhile the bot runs the part it has found, again and again. The search may not find a whole route, and the window then says so; a route it does find is kept and run at once the next time on that map. Only a map where one bot cannot start at all (only a team of two or more may start there) is refused up front, and the bot says why. A route is played tick for tick, so it needs a stable connection; a run that breaks is started again. If the bot had been moving about the map before the mode was on, its first run begins with `/kill`, so that the server's time is the run's. With both race switches and the second bot on, a map with a ready route for two is run by the two bots, every other one solo.

Test features of the solo race: the window's settings have three switches under "Test features". All are off by default and read when the bot starts; with them off the route search works as before. "Solo race: detour for a weapon": when the search stops at a wall, the bot tries a way through a weapon off the course (this is how the bot found a route by itself and finished 2+2=green with no ready route). "Solo race: new start moves": the search tries new run-ups and ways off the start (not checked in a game). "Solo race on the server's clock": maps with draggers, turrets and moving lasers are searched and run on the server's clock (the bot has not reached a finish with it yet).

## DDRace with dummy (beta)

A beta, on by default (`!ddrace off` or the "DDRace with dummy (beta)" switch in the window's settings turns it off): the bot and the second bot finish a team DDRace map together, from the start to the finish. Turn on the second bot, join a server with the map Apex or Catharsis (ready routes for these maps come with the bot) and press the "DDRace with dummy" mode button or type `!style ddrace`. On other maps the bot searches for a route itself and may not find one. A route is played tick for tick, so it needs a stable connection; a run that breaks is started again.

## Controls

| Keys | What they do |
|---|---|
| <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>F9</kbd> | pause and resume from any program (can be changed in the settings) |
| <kbd>F3</kbd>, <kbd>F4</kbd> | vote yes / no for the bot, while the bot's window is focused |
| <kbd>Esc</kbd> | close the servers or settings panel |
| double-click the title bar | maximize the window |

<details>
<summary><b>Bot commands</b></summary>
<br>

Typed into the window's command line or into the console. They never reach the game chat. Anything typed without `!` the bot says in the chat under its own name.

| Command | What it does |
|---|---|
| `!stop`, `!go` | stop / carry on |
| `!mode fight`, `passive`, `hold` | fight / touch nobody / hold the position |
| `!target <name>`, `!target -` | fight only this player / clear it |
| `!war <name>`, `!friend <name>`, `!ignore <name>` | always hit / never touch / never touch and never answer |
| `!clanwar <clan>`, `!clanfriend <clan>` | the same by clan |
| `!home <x> <y>` | where to go back to when there is nobody to fight |
| `!wb auto`, `!wb left`, `right`, `off` | hold the wayblock on Copy Love Box: it takes the side with fewer players, keeps it and throws whoever comes in into the freeze; `!wb` with no word shows the current state |
| `!duel on`, `off`, `auto` | a 1 on 1 duel: no WB and no walks; auto turns it on after an accepted duel |
| `!style default`, `wb`, `duel`, `gores`, `ddrace` | the window's ways to play: as usual, WB, duel, gores, race (solo or with the dummy, when it is on) |
| `!gores on`, `off` | the gores mode (a gores map run from the start to the finish); on by default |
| `!ddrace on`, `off` | race with the dummy (beta): the bot and the second bot finish a team map together; on by default |
| `!solorace on`, `off` | solo race: one bot runs a race map from the start to the finish; on by default |
| `!searchlimit <minutes>`, `off`, `more` | solo race: how many minutes to search for a map's route on one visit of it (`0`: no search, ready routes only); no limit by default, 10 on a phone; `more` starts a stopped search again at this map, from what it had found |
| `!d <command>` | a command to the second bot (the dummy), e.g. `!d wb left` |
| `!goto tele`, `!goto <x> <y>`, `!goto <name>` | walk to the teleporter, to a point or to a player (following them until it gets there) |
| `!clip [note]` | save the last 30 seconds of the game to a file |
| `!stats`, `!where` | counters / where the bot is and whom it fights |
| `!emote <name>` | show an emote |
| `!yes`, `!no`, `!votes`, `!vote <name>` | vote like F3 / F4, list the server's votes, call one |
| `!spec`, `!join` | go to the spectators / back into the game |
| `!kill`, `!reset` | kill itself and respawn |
| `!lang en`, `!lang ru` | the language of the console and the bot's page |
| `!announce on`, `off` | once a minute, a private message to one player: this is a bot and where to download it (each player once); on by default |
| `!solvechat on`, `off` | while the bot searches for a map's route, short lines about it in the game chat (at the start, at 25, 50 and 75% and when the route is found, at most once a minute); off by default |
| `!telemetry on`, `off`, `newid` | telemetry: on / off / a new random id |
| `!restart` | restart the bot with the settings from `settings.json`, without closing the program |
| `!quit` | quit |

</details>

## From a phone

The bot can stay on the computer while you watch and control it from a phone: the bot's page opens in the phone's browser over Wi-Fi, with the game, the menu and the settings, as on the computer.

1. Turn on **"Access from the local network"** on the bot's page: tab "Settings", card "From a phone" (or in the window, section "Bot", and restart the bot; or start with the `--lan` flag; in `settings.json` it is `"lan": "on"`). It is off by default.
2. The same card on the bot's page shows an address like `http://192.168.1.5:7777/`, a QR code and a 10-character code (like ABCD-EFGH-JK; case and dashes do not matter). The phone and the computer must be on the same network.
3. Open the address on the phone (or point the camera at the QR) and enter the code. The code is entered once: the phone stays signed in until the bot is restarted or the code is replaced with "New code".

The bot listens only on the network's private addresses (10.x, 172.16-31.x, 192.168.x), nothing opens from a phone without the code, and five wrong codes in a row close the sign-in for a minute. Turn it on only on a home network: on someone else's Wi-Fi anyone who sees the address can try codes. The addresses are found at start: if you change network, restart the bot. VPN adapters (WireGuard, OpenVPN, Tailscale and the like, by name) are skipped so the page does not open to everyone on the VPN. Twenty wrong codes in ten minutes (from any devices) close the sign-in for ten minutes, each next closing twice as long (up to a day); the "New code" button opens it at once; after fifty wrong ones the bot changes the code by itself (phones already signed in stay). Turning "Access from the local network" off signs every phone out. The connection is plain http, unencrypted: on an open Wi-Fi the code and the page can be seen by anyone nearby. If the page does not open, check that the Windows firewall is not blocking port 7777 (on the first start it asks about Node.js: allow it on private networks).

## The bot on the phone (Android, test)

The bot can play on the phone itself, with no computer: there is an app (APK), and there is the Termux way, where the bot runs in the Termux app and its page opens in the phone's browser. Both are test features: Termux has seen little testing on real phones, the app none at all. There is no such way for an iPhone: there the bot stays on a computer and the phone controls it (see above).

**The app (APK, a test build).** The release has `ddnet-ai-android-test.apk` (about 41 MB): the bot and its page in one app, no Termux needed. It needs Android 8.0 or newer and 64-bit ARM (arm64); it does not install on 32-bit phones or x86. Download the file on the phone, allow the browser or the file manager to install unknown apps, and install it; Play Protect may warn about an unknown developer. On the first start the app unpacks the bot for up to a minute, and Android 13 and newer asks about notifications: allow them, the notification shows whether the bot is in the game and has the "Stop" button. For the bot to play with the screen off, open Battery in the app's settings and choose Unrestricted; the "Phone" card on the bot's page says when Android limits it. This build does not update itself: install the next version over it and the settings stay; uninstalling the app removes them too. It has been tested only on Android 14 in an emulator on a server: nobody has run it on a real phone yet, so expect rough edges.

The app has a "DDNet AI" tile for the quick settings shade (add it in the shade's tile editor): a tap stops and starts the bot, and its label says whether the bot is playing or stopped. The app's permissions: the internet, running in the background with a notification, the notifications themselves, keeping the phone awake while the bot plays, and the network's state (`ACCESS_NETWORK_STATE`: that is how the app learns of a network change; Android does not ask about this one).

The other way, Termux:

1. Install **Termux** from [F-Droid](https://f-droid.org/packages/com.termux/) or from the [Termux releases page on GitHub](https://github.com/termux/termux-app/releases) (Android 7 or newer). Termux's Google Play version is experimental; better not take it.
2. Open Termux, paste this line and press Enter:

   ```
   curl -fsSLO https://raw.githubusercontent.com/Wranked1/DDNet-AI/main/termux.sh && sh termux.sh
   ```

   The script installs Node.js from Termux's packages, downloads the bot from the latest release here, checks its SHA-256 against the line in `SHA256SUMS.txt` and starts it. The bot asks for the name, clan and skin, as on a computer (Enter takes the value in brackets). The bot's page opens in the phone's browser by itself, through its link (`http://127.0.0.1:7777/s/...`): the other apps on the phone see the same 127.0.0.1, so the page answers only through that link, and the link is new at each start of the bot, a restart included (an update, `!restart`, a server switch): the page with the new link opens by itself, and the old tab says the bot restarted. Do not send the link to anyone while the bot runs. Closed the tab: open a second Termux session (swipe from the left edge, "New session") and type `ddnet-ai --link`, and the page opens again.
3. After that, start the bot with the **`ddnet-ai`** command in Termux. With the [Termux:Widget](https://f-droid.org/packages/com.termux.widget/) widget on the home screen there is a "DDNet AI" shortcut: one tap starts the bot.

For the bot to play with the screen off, Android has to let Termux run in the background: when it asks about battery optimization, answer "Allow". On Xiaomi, Huawei, Samsung and similar phones also turn on autostart and "Unrestricted" battery use for Termux, or the system may stop the bot. To stop the bot: <kbd>Ctrl</kbd>+<kbd>C</kbd> in Termux (the CTRL key above the keyboard, then C) or "Exit" in Termux's notification.

On the phone the bot saves the battery. Each of these can be turned back on, and each has its price (measured on one ARM core of a server; a phone's core may be slower):

- **One bot plays.** The second one (the dummy) is turned on on the phone itself: the "Second bot" switch on the bot's page (or the "A second bot (dummy) on the same server" box in the settings), and it starts after a restart. Settings brought over from a computer do not turn it on. `ddnet-ai --dummy` starts it without the switch for as long as the bot runs from that command. Two bots on a map with no fight: 7.5% of a core and about 310 MB of memory, against 3.3% and 200 MB for one, and the phone gets warmer.
- **No search for a faster gores route.** The bot plays a map by the first whole route it has (from the shared route set or solved by itself) and looks for no faster one, so its time on the map does not get better by itself. Now a gores map with a route costs the bot 5% of a core; the search for a faster one holds about half a core for an hour or more on each map.
- **No new walks learned in the background.** While it plays, the bot builds no walks its library does not have (to the WB on a copy of a known map, to a player with `!goto`): it walks by the ones that came with it and by the usual swing. That build takes up to 60% of a core out of a fight and up to 25% in one, until the map is done; on Copy Love Box it had nothing to build in the test (2.6% of a core).

- **The solo race searches for a route for no more than 10 minutes on one visit of a map.** On a phone the solo race is on by default, as on a computer; its switch and the search limit are on the bot's page: the Settings tab, the "Phone" card. A ready route is run at once. Without one the bot searches by itself, and that search loads the processor and warms the phone, so after 10 minutes of search the bot ends it and runs the part it has found; what it found is kept, and the next visit of the map goes on from there. The limit is changed in the same card or with `!searchlimit` (`0`: no search at all, `off`: no limit). A stopped search starts again at this map with the "Search on" button in the same card (or `!searchlimit more`): by itself it does not start again on this visit. A visit: the bot joins the map, or you turn the Race on again; a reconnect to the same map is the same visit. In the app (APK) the search also stops when the battery is below 20% and the phone is not charging: what it found is kept, and on the charger the same button starts it again.

`ddnet-ai --search` brings both searches back and lifts the solo race's default limit, as on a computer (`--dummy` is separate); a limit chosen in the card or with `!searchlimit` stays. The bot still solves a gores map that the shared route set does not have when you choose the gores mode yourself: without that it has nothing to play. The page listens on the phone itself only (127.0.0.1): "Access from the local network" is not needed for it and is off by default. There is no window app on the phone; everything is on the page. The bot updates itself, as on a computer; `ddnet-ai --reinstall` downloads the latest release again, and the settings, clips and map memory stay.

**A change of network.** A phone moves from Wi-Fi to mobile data and back, and the bot's connection to the server stays on the old address. On a phone the bot watches for that itself: when nothing has come from the server for a few seconds while the server still answers a question, the bot connects again without waiting for the usual timeout; the app (APK) also tells the bot at once that the network changed. The run under way is lost. The server keeps the old connection under the bot's name for about a minute and a half more, so after a change of network the bot may come in as "(1)name": it says so in the log and takes its own name back when the server lets the old connection go. In Termux `ddnet-ai --no-netwatch` turns this watch off.

The game's screen on the bot's page: one finger moves it, two fingers zoom, a tap on a tee puts the camera on it.

## Updates

Nothing to do. The bot checks for a new version when it starts and every five minutes after, downloads it and restarts by itself, and the window updates with it. Settings, clips and map memory are left alone.

## FAQ

<details>
<summary><b>The bot jumped into freeze by itself or plays strangely. How can I help?</b></summary>
<br>

Click the tray icon and choose "Collect a bug report" (or Settings → "About" → "Collect a bug report"). A zip appears on the desktop: the clips that show what went wrong, the map memory, the window's log and `settings.json` without passwords, proxies and keys; you pick the demos yourself. If you recorded a demo, add it too. Attach the zip to a [GitHub issue](https://github.com/Wranked1/DDNet-AI/issues/new/choose) and say the map, the ping and what happened. While the bot plays, `!clip` saves the last 30 seconds into `runs/clips`.

</details>

<details>
<summary><b>Windows says "Windows protected your PC" (SmartScreen)</b></summary>
<br>

`DDNet AI.exe` is not code-signed, so SmartScreen warns on the first launch. Click "More info", then "Run anyway". Before that, make sure you got the file from here, from GitHub Releases, and check its hash: in PowerShell run `Get-FileHash .\ddnet-ai.zip -Algorithm SHA256`; the result has to match the line in `SHA256SUMS.txt` of the same release. If the hashes differ, do not run it.

</details>

<details>
<summary><b>An antivirus flags the file</b></summary>
<br>

The program is unsigned and carries Electron and Node.js, which antiviruses sometimes find suspicious. Check the hash first (see above): if it matches, the file is genuine. If not, delete it and download again from the [releases page](https://github.com/Wranked1/DDNet-AI/releases/latest). The source is open and can be read. Two things ship built, with their source beside them: `src/core/ddsim.wasm` (the same game physics compiled for speed from the Rust port in [`rust/ddsim`](rust/ddsim); `rust/ddsim/ddsim.wasm.stamp` has the SHA-256 of the sources and of the file) and the installer (source in [`loader/`](loader)). If the hash matches and the antivirus still blocks it, allow the bot's folder in its exclusions.

</details>

<details>
<summary><b>The bot joined the server but stands still</b></summary>
<br>

Look at the status line on the bot's page (in the window it is at the bottom): "no target" means there is nobody to fight. The bot leaves alone:

- players who pressed nothing for more than 10 seconds (AFK), and those in the spectators or paused;
- friends (`!friend`, the "team" button) and ignored players;
- everybody, if the mode is `!mode passive` or `!mode hold`, if you paused it (<kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>F9</kbd>, `!stop`), or if `!target` names a player who is not around (the bot hits only that one).

On a map with a WB, when there is nobody to fight the bot goes to the WB and holds it (with `!home` set it does not hold the WB and goes back to that point). If "PC can't keep up" is lit in the status line too (see the ping answer below), the bot just cannot think fast enough.

</details>

<details>
<summary><b>"This map has no WB"</b></summary>
<br>

The bot holds the WB (wayblock) only on Copy Love Box and its copies with the same hall (JoniTee, Copy The Box TF, Copy Love Box 2s, Mega and some others). The `!wb` command tells you what this map has. A map with the same name but another version is checked by its tiles (the hall, the tube with its swing, the exit), and if something differs the bot does not hold it and says so in the log. On every other map the bot just fights wherever the game is. `!wb off`, `!wb left`, `!wb right` and `!wb auto` set the side.

</details>

<details>
<summary><b>What ping is shown, and why the bot lags</b></summary>
<br>

The ping on the scoreboard and in the window is what the server reports about the bot's connection. The bot rolls its world forward by its own measured delay (the ping when it has no measurement), but by no more than 6 ticks (120 ms): beyond that, prediction turns into invention. If the ping is steadily higher, the cause is the network (check Wi-Fi, a VPN, a proxy) or the server itself. If the ping is huge (hundreds, a thousand), the bot stands still and "PC can't keep up" is lit on the page, the processor is too slow: turn on "Mode for a weak PC" (the tick box on the bot's page, or `!low on`). The bot never turns it on by itself, and if "Strong mode" is on and the bot cannot keep up, turn that off (`!strong off`).

</details>

<details>
<summary><b>The proxy does not work</b></summary>
<br>

It has to be a SOCKS5 proxy **with UDP support** (UDP ASSOCIATE): the game runs over UDP, and HTTP proxies, SOCKS4 and many "SOCKS5 for the browser only" proxies do not carry it. The bot writes "The proxy does not support UDP" or "A SOCKS5 proxy is needed" in the log. The format is `socks5://user:password@host:port` or `host:port`. The proxy password does not go into the bug report.

</details>

<details>
<summary><b>Linux: no tray icon, the window does not open</b></summary>
<br>

The tray icon shows only where there is a notification area (KDE, XFCE, GNOME with the AppIndicator extension). Without one the close button closes the window together with the bot, and pause is a button in the window. If Chromium's sandbox is not allowed (Ubuntu 24.04, for one), `DDNet AI.sh` starts the window without it; you can choose yourself with a variable: `DDNET_AI_SANDBOX=0 ./"DDNet AI.sh"` for no sandbox, `DDNET_AI_SANDBOX=1` to keep it. If the file does not run, `chmod +x "DDNet AI.sh"`. More in "Linux and macOS" above.

</details>

<details>
<summary><b>The phone does not open the bot's page</b></summary>
<br>

Check in order: is "Access from the local network" on (it is off by default; if you turned it on in the window, restart the bot, and look for the address and QR code on the bot's page: "Settings", card "From a phone"), are the phone and the computer on the same network (not a guest Wi-Fi, not mobile data), is the address typed with its port (`http://192.168.x.x:7777/`, plain `http`), and is the Windows firewall blocking port 7777 (allow Node.js on private networks). If you changed network or turned a VPN on, restart the bot: the addresses are found at start. More in "From a phone".

</details>

<details>
<summary><b>Does it need a graphics card?</b></summary>
<br>

No. The bot thinks on the processor, and any graphics card is enough for the window.

</details>

<details>
<summary><b>A server with a password?</b></summary>
<br>

Type the password at the first launch or in the settings. It is kept only on your computer and is cleared when you move to another server.

</details>

<details>
<summary><b>Where are the settings and recordings?</b></summary>
<br>

| Path | What is there |
|---|---|
| `settings.json` | server, name, clan, skin, language |
| `runs/clips` | recordings of moments from the game |
| `runs/memory` | what the bot remembers about maps |
| `app-win`, `app-linux` | the window itself (Electron), which `DDNet AI.exe` opens (Linux: `DDNet AI.sh`) |

</details>

## Telemetry

The client has telemetry (can be turned off in the settings).

## Security

Found a vulnerability: report it only through a [private GitHub advisory](https://github.com/Wranked1/DDNet-AI/security/advisories/new), not a public issue and not by email. There is a bug bounty: rewards at the maintainer's discretion, with no amount set; the terms are in [SECURITY.md](SECURITY.md). Reports are accepted in English only.

## Support

DDNet AI is free and earns me nothing: I build it in my spare time. If the bot has been useful to you, you can support the project with crypto. It gives me the motivation to keep developing it.

| Network | Address |
|---|---|
| BTC | `bc1qpkaeksf84tsmg8ma9thajdr3g07eghe9kedals` |
| TON | `UQAGz-ZisbbkNcUYxt98RPeZu7zxOfrfKFatfQr0Cn6209kg` |
| SOL | `5GKAETatYe2knHJ5FtKpd1w4NgXgR1a5QAz4rBk5gJV8` |
| BSC | `0x295Ed37F5C9f120ce37b511A7e69f2cd0432bB89` |
| TRON | `TBJNNRDXoaxNyxktfJoTAD8jcYMt2dJcSS` |
| ETH | `0x295Ed37F5C9f120ce37b511A7e69f2cd0432bB89` |

BSC and ETH share one address (EVM networks). Check the network before sending. The wallets are in the window too: Settings → "Support me".

## License

GPL-3.0 (see [LICENSE](LICENSE) and [NOTICE](NOTICE)). You may run, study and change the bot. Whoever publishes a version of it, changed or not, must name this project as the original and publish their source under the same license. The physics ported from DDNet stays under DDNet's license (zlib), the libraries under their own.

## Credits

- [DDNet](https://ddnet.org) and Teeworlds: the bot's physics is ported from the DDNet 20 sources (zlib license), and the window takes the graphics and sounds from your install of the game. The screenshots show DDNet graphics (CC-BY-SA 3.0).
- [Electron](https://www.electronjs.org) (MIT) and [Lucide](https://lucide.dev) icons (ISC).

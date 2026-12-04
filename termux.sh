#!/bin/sh
set -u

REPO="Wranked1/DDNet-AI"
DIR="${DDNET_AI_DIR:-$HOME/ddnet-ai}"
NODE_ASSET="ddnet-ai-node.tar.gz"
LINUX_ASSET="ddnet-ai-linux.tar.gz"
SUMS="SHA256SUMS.txt"
PORT="${DDNET_AI_PAGE_PORT:-7777}"
PAGE="http://127.0.0.1:$PORT/"

lang=""
case "${DDNET_AI_LANG:-}" in ru|en) lang=$DDNET_AI_LANG ;; esac
if [ -z "$lang" ] && [ -f "$DIR/settings.json" ]; then
  grep -q '"lang": *"ru"' "$DIR/settings.json" && lang=ru
  grep -q '"lang": *"en"' "$DIR/settings.json" && lang=en
fi
getprop=$(command -v getprop 2>/dev/null || true)
[ -z "$getprop" ] && [ -x /system/bin/getprop ] && getprop=/system/bin/getprop
phone_locale=""
if [ -n "$getprop" ]; then
  phone_locale=$("$getprop" persist.sys.locale 2>/dev/null || true)
  [ -z "$phone_locale" ] && phone_locale=$("$getprop" ro.product.locale 2>/dev/null || true)
fi
if [ -z "$lang" ]; then
  case "$phone_locale" in ru*) lang=ru ;; *) case "${LC_ALL:-${LANG:-}}" in ru*) lang=ru ;; *) lang=en ;; esac ;; esac
fi
say() { if [ "$lang" = ru ]; then printf '%s\n' "$1"; else printf '%s\n' "$2"; fi; }
die() { say "$1" "$2" >&2; exit 1; }

reinstall=0
search=0
start=1
link=0
n=$#
while [ "$n" -gt 0 ]; do
  a=$1
  shift
  n=$((n - 1))
  case "$a" in
    --reinstall) reinstall=1 ;;
    --search) search=1 ;;
    --no-start) start=0 ;;
    --link) link=1 ;;
    *) set -- "$@" "$a" ;;
  esac
done

in_termux=0
case "${PREFIX:-}" in */com.termux/*) in_termux=1 ;; esac
if [ "$in_termux" = 0 ] && [ "${DDNET_AI_TERMUX_ANY:-}" != 1 ]; then
  die "Этот скрипт для Termux на Android. На компьютере запускай ./run.sh или окно (README)." \
      "This script is for Termux on Android. On a computer use ./run.sh or the window (README)."
fi
page_check() {
  [ -f "$DIR/src/bot/pageKey.ts" ] || { echo none; return; }
  node --input-type=module -e 'const { waitForPage } = await import(process.argv[1]); process.stdout.write(await waitForPage(Number(process.argv[2]), process.env.DDNET_AI_PAGE_KEY ?? "", Number(process.argv[3]) * 1000))' \
    "$DIR/src/bot/pageKey.ts" "$PORT" "$1" 2>/dev/null || echo none
}
if [ "$link" = 1 ]; then
  key=""
  for p in /proc/[0-9]*; do
    case "$(tr '\0' ' ' < "$p/cmdline" 2>/dev/null)" in *start.mjs*) ;; *) continue ;; esac
    key=$(tr '\0' '\n' < "$p/environ" 2>/dev/null | sed -n 's/^DDNET_AI_PAGE_KEY=\([0-9a-f]\{64\}\)$/\1/p' | head -1)
    [ -n "$key" ] && break
  done
  [ -n "$key" ] || die "Бот сейчас не запущен (ddnet-ai его запускает)." "The bot is not running now (ddnet-ai starts it)."
  case "$(DDNET_AI_PAGE_KEY=$key page_check 5)" in
    ours) ;;
    other) die "Порт страницы ($PORT) занят другим приложением: ссылка ему не отдаётся. Закрой то приложение и запусти бота заново." \
             "The page's port ($PORT) is taken by another app: the link is not handed to it. Close that app and start the bot again." ;;
    *) die "Страница бота не отвечает (бот ещё запускается, или его окно не поднялось: смотри его вывод)." \
           "The bot's page does not answer (the bot is still starting, or its window did not come up: see its output)." ;;
  esac
  say "Окно бота: ${PAGE}s/$key/" "The bot's page: ${PAGE}s/$key/"
  command -v termux-open-url >/dev/null 2>&1 && termux-open-url "${PAGE}s/$key/" >/dev/null 2>&1
  exit 0
fi

TMP="${TMPDIR:-${PREFIX:-}/tmp}"
mkdir -p "$TMP" || die "Не создать временную папку $TMP" "Cannot make the temporary folder $TMP"

node_ok() {
  command -v node >/dev/null 2>&1 || return 1
  major=$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null) || return 1
  [ "${major:-0}" -ge 24 ] 2>/dev/null
}

if ! node_ok; then
  [ "$in_termux" = 1 ] || die "Нужен Node.js 24 или новее." "Node.js 24 or newer is needed."
  say "Ставлю Node.js (пакет nodejs-lts из Termux)..." "Installing Node.js (Termux's nodejs-lts package)..."
  pkg upgrade -y -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold </dev/null ||
    die "pkg upgrade не прошёл. Проверь интернет и запусти снова." "pkg upgrade failed. Check the connection and run it again."
  pkg install -y -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold nodejs-lts </dev/null ||
    die "Node.js не поставился (pkg install nodejs-lts). Запусти снова." "Node.js did not install (pkg install nodejs-lts). Run it again."
  node_ok || die "Node.js стоит, но старый: нужен 24 или новее (pkg install nodejs-lts)." "Node.js is there but old: 24 or newer is needed (pkg install nodejs-lts)."
fi
for c in curl tar sha256sum; do
  command -v "$c" >/dev/null 2>&1 || { [ "$in_termux" = 1 ] && pkg install -y "$c" </dev/null; }
  command -v "$c" >/dev/null 2>&1 || die "Нет программы $c." "The program $c is missing."
done

if [ ! -f "$DIR/start.mjs" ] || [ "$reinstall" = 1 ]; then
  base="${DDNET_AI_RELEASE_URL:-}"
  if [ -z "$base" ]; then
    tagurl=$(curl -fsSLI -o /dev/null -w '%{url_effective}' "https://github.com/$REPO/releases/latest") ||
      die "GitHub не отвечает. Проверь интернет." "GitHub does not answer. Check the connection."
    tag=${tagurl##*/tag/}
    case "$tag" in ""|*/*|*" "*) die "Не нашёл последний релиз на GitHub." "Could not find the latest release on GitHub." ;; esac
    base="https://github.com/$REPO/releases/download/$tag"
  fi
  dl="$TMP/ddnet-ai-download"
  rm -rf "$dl" && mkdir -p "$dl" || exit 1
  curl -fsSL -o "$dl/$SUMS" "$base/$SUMS" || die "Не скачался $SUMS." "$SUMS did not download."
  asset=""
  for a in "$NODE_ASSET" "$LINUX_ASSET"; do
    if grep -q "^[0-9a-f]\{64\}  $a\$" "$dl/$SUMS"; then asset=$a; break; fi
  done
  [ -n "$asset" ] || die "В $SUMS нет ни $NODE_ASSET, ни $LINUX_ASSET." "$SUMS lists neither $NODE_ASSET nor $LINUX_ASSET."
  want=$(grep "^[0-9a-f]\{64\}  $asset\$" "$dl/$SUMS" | head -1 | cut -c1-64)
  say "Скачиваю бота ($asset)..." "Downloading the bot ($asset)..."
  curl -fL --retry 3 -# -o "$dl/$asset" "$base/$asset" || die "Бот не скачался. Проверь интернет и запусти снова." "The bot did not download. Check the connection and run it again."
  got=$(sha256sum "$dl/$asset" | cut -c1-64)
  if [ "$got" != "$want" ]; then
    rm -rf "$dl"
    die "Хеш архива не совпал с $SUMS: файл испорчен или подменён, ничего не распаковано." \
        "The archive's hash does not match $SUMS: the file is damaged or not the release's; nothing was unpacked."
  fi
  say "Хеш совпал ($(printf '%s' "$got" | cut -c1-12)...). Распаковываю..." "Hash matches ($(printf '%s' "$got" | cut -c1-12)...). Unpacking..."
  mkdir -p "$dl/x" && tar -xzf "$dl/$asset" -C "$dl/x" --exclude='ddnet-ai/app-linux' --exclude='ddnet-ai/app-linux/*' ||
    die "Архив не распаковался (мало места?)." "The archive did not unpack (out of space?)."
  [ -f "$dl/x/ddnet-ai/start.mjs" ] && [ -d "$dl/x/ddnet-ai/node_modules" ] ||
    die "В архиве нет бота (ddnet-ai/start.mjs)." "The archive holds no bot (ddnet-ai/start.mjs)."
  mkdir -p "$DIR" && cp -R "$dl/x/ddnet-ai/." "$DIR/" || die "Не записалось в $DIR." "Could not write to $DIR."
  rm -rf "$dl"
  say "Бот в $DIR." "The bot is in $DIR."
fi
[ -f "$DIR/termux.sh" ] || cp "$0" "$DIR/termux.sh" 2>/dev/null || true

bindir="${PREFIX:-$HOME}/bin"
shell="${PREFIX:-}/bin/sh"
[ -x "$shell" ] || shell=/bin/sh
if mkdir -p "$bindir" 2>/dev/null; then
  printf '#!%s\nexec sh "%s/termux.sh" "$@"\n' "$shell" "$DIR" > "$bindir/ddnet-ai" && chmod 755 "$bindir/ddnet-ai"
fi
if [ "$in_termux" = 1 ]; then
  mkdir -p "$HOME/.shortcuts" && printf '#!%s\nexec sh "%s/termux.sh"\n' "$shell" "$DIR" > "$HOME/.shortcuts/DDNet AI" && chmod 755 "$HOME/.shortcuts/DDNet AI"
fi

[ "$start" = 1 ] || exit 0

cd "$DIR" || exit 1
if [ ! -t 0 ] && (: </dev/tty) 2>/dev/null; then exec </dev/tty; fi
if [ -z "${DDNET_AI_LANG:-}" ] && ! grep -q '"lang"' settings.json 2>/dev/null; then
  case "$phone_locale" in ru*) DDNET_AI_LANG=ru; export DDNET_AI_LANG ;; esac
fi
opener=""
wake=0
stop_opener() { [ -n "$opener" ] && kill "$opener" 2>/dev/null; opener=""; return 0; }
on_exit() { stop_opener; [ "$wake" = 1 ] && termux-wake-unlock 2>/dev/null; return 0; }
trap on_exit EXIT
trap 'exit 130' INT TERM
if [ "$in_termux" = 1 ] && command -v termux-wake-lock >/dev/null 2>&1; then
  termux-wake-lock 2>/dev/null
  wake=1
fi
say "Бот запускается. Его страница откроется в браузере сама (снова: ddnet-ai --link). Остановить: Ctrl+C здесь, в Termux." \
    "The bot is starting. Its page opens in the browser by itself (again: ddnet-ai --link). To stop it: Ctrl+C here, in Termux."
[ "$search" = 1 ] && set -- --phone-search "$@"
DDNET_AI_LAUNCHER=termux
export DDNET_AI_LAUNCHER
while :; do
  DDNET_AI_PAGE_KEY=$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')
  case "$DDNET_AI_PAGE_KEY" in *[!0-9a-f]*|"") die "Не получил случайный ключ страницы (/dev/urandom)." "Could not make the page's random key (/dev/urandom)." ;; esac
  [ "${#DDNET_AI_PAGE_KEY}" = 64 ] || die "Не получил случайный ключ страницы (/dev/urandom)." "Could not make the page's random key (/dev/urandom)."
  export DDNET_AI_PAGE_KEY
  stop_opener
  if [ "$in_termux" = 1 ] && command -v termux-open-url >/dev/null 2>&1 && [ -f "$DIR/src/bot/pageKey.ts" ]; then
    if [ "$lang" = ru ]; then taken="Порт страницы ($PORT) занят другим приложением: страница не открыта. Закрой то приложение и запусти бота заново."
    else taken="The page's port ($PORT) is taken by another app: the page is not opened. Close that app and start the bot again."; fi
    node --input-type=module -e 'const { waitForPage, pageLink } = await import(process.argv[1]); const port = Number(process.argv[2]); const r = await waitForPage(port, process.env.DDNET_AI_PAGE_KEY ?? "", 120_000); if (r === "ours") (await import("node:child_process")).spawn("termux-open-url", [pageLink(`http://127.0.0.1:${port}`, process.env.DDNET_AI_PAGE_KEY ?? "")], { stdio: "ignore" }); else if (r === "other") console.log(process.argv[3])' \
      "$DIR/src/bot/pageKey.ts" "$PORT" "$taken" &
    opener=$!
  fi
  node start.mjs --no-open "$@"
  code=$?
  [ "$code" -eq 75 ] || exit "$code"
done

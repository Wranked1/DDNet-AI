#!/bin/sh
# Builds the DDNet AI APK (debug-signed) in Termux: on a phone, or in Termux's container on an aarch64 Linux
# (docker run termux/termux-docker:aarch64). No Gradle and no Android Studio: aapt2, javac, d8, zipalign and apksigner from Termux's
# packages, and the Node.js the APK carries is Termux's own nodejs-lts, made loadable from an app's native library folder.
#
#   sh android/build.sh <bot archive> <android.jar> <out.apk> [keystore]
#
#   <bot archive>  ddnet-ai-node.tar.gz or ddnet-ai-linux.tar.gz of a release (its window is left out)
#   <android.jar>  of API 34 (platform-34 of the Android SDK)
#   [keystore]     a keystore with the key "ddnetai" (password in DDNET_AI_KS_PASS); without one a debug key is made beside
#                  the APK, and that APK is for testing only: another key cannot update it
#
#   DDNET_AI_NO_UPDATE=1  puts no-update.txt beside the bot: it plays the APK's own code and does not update itself from the
#                  public main (a test build of code main does not have yet; the bot says so in its log)
#   DDNET_AI_APK_DEBUG=0  leaves the debuggable flag out of the APK: one that goes out to players, with no `adb shell run-as` into
#                  its files and no debugger. Without it the APK is debuggable, as a test build is.
#
# What the APK holds: lib/arm64-v8a/libnode.so (Termux's node, renamed: Android extracts and runs only lib*.so files of an APK) with
# the libraries it needs, renamed the same way (libssl.so.3 -> libssl_3.so) and their DT_NEEDED and SONAME rewritten to the new
# names; assets/ddnet-ai/ (the bot's tree, unpacked by BotService at the first start); the two Java classes in android/java.
set -eu
[ $# -ge 3 ] || { echo "usage: sh android/build.sh <bot archive> <android.jar> <out.apk> [keystore]" >&2; exit 2; }
ARCHIVE=$1
JAR=$2
OUT=$3
KS=${4:-}
HERE=$(cd "$(dirname "$0")" && pwd)
: "${PREFIX:?run it in Termux}"
VERSION_CODE=${DDNET_AI_VERSION_CODE:-1}
VERSION_NAME=${DDNET_AI_VERSION_NAME:-0.1-test}

for p in aapt2 aapt d8 apksigner patchelf zip nodejs-lts openjdk-21; do
  dpkg -s "$p" >/dev/null 2>&1 || pkg install -y "$p" </dev/null
done

W="${TMPDIR:-$PREFIX/tmp}/ddnet-ai-apk"
rm -rf "$W"
mkdir -p "$W/stage/lib/arm64-v8a" "$W/stage/assets" "$W/classes" "$W/dex"

# THE NODE: the executable and every library it needs that Android does not have, by name, from Termux's lib folder.
LIBDIR=$W/stage/lib/arm64-v8a
SYSTEM_LIBS=" libc.so libm.so libdl.so liblog.so libandroid.so libz.so "
newname() {
  case "$1" in
    *.so) printf '%s' "$1" ;;
    *) printf '%s' "$1" | sed -e 's/\.so\.\([0-9.]*\)$/_\1.so/' -e 's/\./_/g' -e 's/_so$/.so/' ;;
  esac
}
origins="$(readlink -f "$PREFIX/bin/node")"
cp "$origins" "$LIBDIR/libnode.so"
todo="libnode.so"
done_list=" "
while [ -n "$todo" ]; do
  set -- $todo
  f=$1
  shift
  todo="$*"
  case "$done_list" in *" $f "*) continue ;; esac
  done_list="$done_list$f "
  for dep in $(patchelf --print-needed "$LIBDIR/$f"); do
    case "$SYSTEM_LIBS" in *" $dep "*) continue ;; esac
    nn=$(newname "$dep")
    if [ ! -f "$LIBDIR/$nn" ]; then
      [ -f "$PREFIX/lib/$dep" ] || { echo "missing library $dep (needed by $f)" >&2; exit 1; }
      real=$(readlink -f "$PREFIX/lib/$dep")
      origins="$origins $real"
      cp "$real" "$LIBDIR/$nn"
      chmod 644 "$LIBDIR/$nn"
      [ "$nn" = "$dep" ] || patchelf --set-soname "$nn" "$LIBDIR/$nn"
      todo="$todo $nn"
    fi
    [ "$nn" = "$dep" ] || patchelf --replace-needed "$dep" "$nn" "$LIBDIR/$f"
  done
  # (its libraries beside it, in the APK's native library folder: $ORIGIN, and LD_LIBRARY_PATH from BotService as well)
  patchelf --set-rpath '$ORIGIN' "$LIBDIR/$f"
done
echo "native: $(ls "$LIBDIR" | tr '\n' ' ')"
echo "native size: $(du -sh "$LIBDIR" | cut -f1)"

# THEIR NOTICES: every Termux package one of those files came from, its version and its license texts (share/doc/<package>:
# Node's own LICENSE lists what it bundles), under assets/licenses in the APK. NOTICE says where they are.
LIC=$W/stage/assets/licenses
mkdir -p "$LIC"
pkgs=""
for o in $origins; do
  p=$(dpkg -S "$o" 2>/dev/null | head -1 | cut -d: -f1)
  [ -n "$p" ] || { echo "no Termux package owns $o" >&2; exit 1; }
  case " $pkgs " in *" $p "*) ;; *) pkgs="$pkgs $p" ;; esac
done
{
  echo "DDNet AI for Android carries Node.js and the libraries it needs as Termux builds them (https://github.com/termux/termux-packages)."
  echo "Each keeps its own license; the texts are in the folder of its package here."
  echo
  for p in $pkgs; do
    dpkg-query -W -f '${Package} ${Version}  ${Homepage}\n' "$p"
    mkdir -p "$LIC/$p"
    # (-L: Termux links a common license text, ../../LICENSES/<name>.txt, from the package's own folder)
    [ -d "$PREFIX/share/doc/$p" ] && cp -RL "$PREFIX/share/doc/$p/." "$LIC/$p/"
    # The upstream texts in android/licenses/<package> go with them: Termux's libicu has a "404: Not Found" for its LICENSE, and
    # its libc++ names the older NCSA license only (LLVM's own file has both).
    [ -d "$HERE/licenses/$p" ] && cp -R "$HERE/licenses/$p/." "$LIC/$p/"
    [ -n "$(ls -A "$LIC/$p")" ] || { echo "no license text for $p in $PREFIX/share/doc/$p" >&2; exit 1; }
    for t in "$LIC/$p"/*; do
      [ "$(wc -c < "$t")" -ge 200 ] || ! grep -q "Not Found" "$t" || { echo "$t is not a license text: $(cat "$t")" >&2; exit 1; }
    done
  done
} > "$LIC/README.txt"
cat "$LIC/README.txt"

# THE BOT: the release's tree, without the window, under assets/ddnet-ai.
tar -xzf "$ARCHIVE" -C "$W/stage/assets" --exclude='ddnet-ai/app-linux' --exclude='ddnet-ai/app-linux/*'
[ -f "$W/stage/assets/ddnet-ai/start.mjs" ] || { echo "no ddnet-ai/start.mjs in $ARCHIVE" >&2; exit 1; }
if [ "${DDNET_AI_NO_UPDATE:-}" = 1 ]; then
  echo "a test build of the APK: no updates from the public main" > "$W/stage/assets/ddnet-ai/no-update.txt"
  echo "no-update.txt: the bot keeps the APK's code"
fi
echo "bot: $(find "$W/stage/assets/ddnet-ai" -type f | wc -l) files, version $(cut -c1-12 "$W/stage/assets/ddnet-ai/.version" 2>/dev/null || echo '?')"

# THE APP: resources and manifest (aapt2), the two classes (javac, d8). The assets and the libraries go in with zip, not aapt2:
# aapt2 leaves out names that start with a dot (.version) or a folder that starts with "_".
aapt2 compile --dir "$HERE/res" -o "$W/res.zip"
# (--debug-mode: a test build, debuggable, so `adb shell run-as` reaches its files. DDNET_AI_APK_DEBUG=0 leaves it out, for an APK
# that goes out to players. Nothing in the app leans on the flag: the manifest does not set it and no class asks for it.)
DEBUG_FLAG=--debug-mode
if [ "${DDNET_AI_APK_DEBUG:-1}" = 0 ]; then DEBUG_FLAG=; fi
echo "debuggable: $([ -n "$DEBUG_FLAG" ] && echo yes || echo no)"
aapt2 link -o "$W/base.apk" -I "$JAR" --manifest "$HERE/AndroidManifest.xml" --min-sdk-version 26 --target-sdk-version 34 $DEBUG_FLAG --java "$W/gen" \
  --version-code "$VERSION_CODE" --version-name "$VERSION_NAME" "$W/res.zip"
javac -source 8 -target 8 -bootclasspath "$JAR" -classpath "$JAR" -nowarn -Xlint:-options -d "$W/classes" $(find "$HERE/java" "$W/gen" -name '*.java')
d8 --min-api 26 --lib "$JAR" --output "$W/dex" $(find "$W/classes" -name '*.class')
cp "$W/dex/classes.dex" "$W/stage/classes.dex"
(cd "$W/stage" && zip -q -r "$W/base.apk" classes.dex lib assets)
zipalign -p -f 4 "$W/base.apk" "$W/aligned.apk"

# THE KEY: the one given, or a debug key made beside the APK once.
if [ -z "$KS" ]; then
  KS="$(dirname "$OUT")/ddnet-ai-debug.keystore"
  DDNET_AI_KS_PASS=android
  [ -f "$KS" ] || keytool -genkeypair -keystore "$KS" -alias ddnetai -keyalg RSA -keysize 2048 -validity 10000 \
    -storepass android -keypass android -dname "CN=DDNet AI debug" >/dev/null
fi
apksigner sign --ks "$KS" --ks-key-alias ddnetai --ks-pass "pass:${DDNET_AI_KS_PASS:?the keystore password}" --out "$OUT" "$W/aligned.apk"
apksigner verify "$OUT"
echo "APK: $OUT ($(du -h "$OUT" | cut -f1))"
rm -rf "$W"

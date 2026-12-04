import { createHash } from "node:crypto";
import { createReadStream, writeFileSync } from "node:fs";
import path from "node:path";

export const DEFAULT_PLATFORM = "win32-x64";

export const PLATFORMS = {
  "win32-x64": { dir: "app-win", exe: "DDNet AI.exe", electronBin: "electron.exe", launcher: "DDNet AI.vbs" },
  "linux-x64": { dir: "app-linux", exe: "ddnet-ai", electronBin: "electron", launcher: "DDNet AI.sh" },

  "linux-arm64": { dir: "app-linux", exe: "ddnet-ai", electronBin: "electron", launcher: "DDNet AI.sh" },
};

const ALIASES = { win: "win32-x64", win32: "win32-x64", windows: "win32-x64", linux: "linux-x64", arm64: "linux-arm64" };

export const isLinux = (platform) => platform.startsWith("linux-");

export function resolvePlatform(value) {
  if (value === undefined) return DEFAULT_PLATFORM;
  if (value === "" || value === "true") return null;
  const v = String(value).toLowerCase();
  const key = ALIASES[v] ?? v;
  return Object.hasOwn(PLATFORMS, key) ? key : null;
}

export function electronZipName(version, platform) {
  return `electron-v${version}-${platform}.zip`;
}

export function partialPattern(platform) {
  const dir = PLATFORMS[platform].dir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^${dir}\\.(partial|old)-\\d+$`);
}

export function entryMode(platform, relName, zipMode) {
  if (!isLinux(platform)) return null;
  const perm = zipMode & 0o777;
  const base = relName.split("/").pop();
  if (base === "electron" || base === "chrome_crashpad_handler") return 0o755;

  return perm === 0 ? 0o644 : perm;
}

export const RELEASE_ARCHIVES = [
  { name: "ddnet-ai.zip", kind: "zip" },
  { name: "ddnet-ai-linux.tar.gz", kind: "tar.gz" },
  { name: "ddnet-ai-node.tar.gz", kind: "tar.gz" },
];
export const BOT_ARCHIVE = RELEASE_ARCHIVES[2].name;

export function botArchiveProblem(names) {
  const seen = new Set();
  for (const n of names) {
    if (!n.startsWith("ddnet-ai/")) return `${n}: not under ddnet-ai/`;
    if (n.split("/").some((part) => part === "" || part === "." || part === "..")) return `${n}: an empty, . or .. part`;
    if (seen.has(n)) return `${n} twice`;
    seen.add(n);
    if (/^ddnet-ai\/(app-win|app-linux)\//.test(n) || n === "ddnet-ai/DDNet AI.exe") return `${n}: a window's file`;
  }
  for (const need of ["ddnet-ai/start.mjs", "ddnet-ai/run.sh", "ddnet-ai/termux.sh", "ddnet-ai/.version", "ddnet-ai/package.json"]) {
    if (!seen.has(need)) return `no ${need}`;
  }
  if (![...seen].some((n) => n.startsWith("ddnet-ai/node_modules/"))) return "no ddnet-ai/node_modules/";
  return null;
}

export const INSTALLER_NAME = "DDNet-AI-Installer.exe";

export const INSTALLER_BUILD_NAME = "DDNet-AI-Installer.BUILD.txt";

export const RELEASE_BUILD_LINE = /^built by GitHub Actions run \d+ \(attempt \d+\), run by hand, no build cache, on .+$/m;

export const INSTALLER_SUM_NAME = `${INSTALLER_NAME}.sha256`;

export const SUMS_NAME = "SHA256SUMS.txt";

export function releaseAssetNames({ installer = false } = {}) {
  return [...RELEASE_ARCHIVES.map((a) => a.name), ...(installer ? [INSTALLER_NAME, INSTALLER_BUILD_NAME] : []), SUMS_NAME];
}

export function sha256SumsText(files) {
  const seen = new Set();
  for (const f of files) {
    if (!/^[0-9a-f]{64}$/.test(f.sha256)) throw new Error(`${f.name}: not a lowercase SHA-256 (${f.sha256})`);

    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(f.name)) throw new Error(`an asset name the checksum file cannot hold plainly: ${JSON.stringify(f.name)}`);
    if (f.name === SUMS_NAME) throw new Error(`${SUMS_NAME} does not list itself`);
    if (seen.has(f.name)) throw new Error(`${f.name} twice`);
    seen.add(f.name);
  }
  const sorted = [...files].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return sorted.map((f) => `${f.sha256}  ${f.name}\n`).join("");
}

export function sumFor(text, name) {
  let found = null;
  for (const raw of text.split("\n")) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (line.trim() === "" || line.startsWith("#")) continue;
    const hex = line.slice(0, 64);
    if (!/^[0-9a-fA-F]{64}$/.test(hex) || line[64] !== " ") continue;
    const rest = line.slice(65);
    const file = rest.startsWith(" ") || rest.startsWith("*") ? rest.slice(1) : rest;
    if (file !== name) continue;
    const sum = hex.toLowerCase();
    if (found !== null && found !== sum) throw new Error(`${name} has two different sums in the checksum file`);
    found = sum;
  }
  return found;
}

export function sha256File(file) {
  return new Promise((resolve, reject) => {
    const h = createHash("sha256");
    createReadStream(file)
      .on("error", reject)
      .on("data", (chunk) => h.update(chunk))
      .on("end", () => resolve(h.digest("hex")));
  });
}

export async function writeReleaseSums(files) {
  const dir = path.dirname(files[0]);
  if (files.some((f) => path.dirname(f) !== dir)) throw new Error("the release files are not all in one folder");
  const sums = [];
  for (const f of files) sums.push({ name: path.basename(f), sha256: await sha256File(f) });
  const text = sha256SumsText(sums);
  const file = path.join(dir, SUMS_NAME);
  writeFileSync(file, text);
  return { file, text };
}

export function installerProblem(buf) {
  if (buf.length === 0) return "the file is empty";
  if (buf.length < 2 || buf[0] !== 0x4d || buf[1] !== 0x5a) return "not a Windows program (no MZ header)";
  if (buf.length < 0x40) return "not a Windows program (too short)";
  const pe = buf.readUInt32LE(0x3c);

  if (pe + 24 + 70 > buf.length) return "not a Windows program (the PE header is outside the file)";
  if (buf.readUInt32LE(pe) !== 0x00004550) return "not a Windows program (no PE signature)";
  if (buf.readUInt16LE(pe + 4) !== 0x8664) return "not a 64-bit x86 program";
  const characteristics = buf.readUInt16LE(pe + 22);
  if (!(characteristics & 0x0002)) return "not an executable image";
  if (characteristics & 0x2000) return "a DLL, not a program";
  if (buf.readUInt16LE(pe + 24) !== 0x20b) return "not a PE32+ image";
  if (buf.readUInt16LE(pe + 24 + 68) !== 2) return "not a windowed program (a console or other subsystem)";
  return null;
}

export function ghReleaseArgs({ tag, assets, repo, target, notes }) {
  return ["release", "create", tag, ...assets, "--repo", repo, "--target", target, "--title", `DDNet AI ${tag}`, "--notes", notes];
}

export function windowReadme(platform) {
  if (isLinux(platform)) {
    return `DDNet AI -- окно для бота
=========================

Эту папку (app-linux) кладут ВНУТРЬ папки бота, рядом со start.mjs. Запускать
не её, а "DDNet AI.sh" в папке бота (он сам найдёт ddnet-ai в этой папке).

Окно само найдёт бота, запустит его и покажет. Node.js ставить не обязательно:
если его нет или он старше 24-го, бот запускается встроенным в окно Node.

DDNet AI -- the bot's window
============================

This folder (app-linux) goes INSIDE the bot folder, next to start.mjs. Run
"DDNet AI.sh" in the bot folder, not the file in here (it finds ddnet-ai in this
folder).

The window finds the bot, starts it and shows it. Node.js does not have to be
installed: without it, or with one older than 24, the bot runs on the Node
built into the window.
`;
  }
  return null;
}

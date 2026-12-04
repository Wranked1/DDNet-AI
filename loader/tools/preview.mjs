#!/usr/bin/env node
// Preview pictures of the loader's page, before anyone builds the exe:
// node loader/tools/preview.mjs <out-folder> [chrome-headless-shell]
// Copies the page (after tools/sync-ui.mjs) with tools/preview-bridge.js as
// a stand-in for the Rust side, serves it on 127.0.0.1 and takes window-size
// screenshots in both themes with Chrome's headless shell (the one puppeteer
// keeps in ~/.cache/puppeteer).
import { execFileSync, execFile } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, writeFileSync, readdirSync, existsSync, statSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const here = path.dirname(fileURLToPath(import.meta.url));
const loader = path.resolve(here, "..");
const out = path.resolve(process.argv[2] ?? path.join(os.tmpdir(), "loader-preview"));

function findShell() {
  if (process.argv[3]) return process.argv[3];
  const base = path.join(os.homedir(), ".cache", "puppeteer", "chrome-headless-shell");
  for (const v of existsSync(base) ? readdirSync(base).sort().reverse() : []) {
    for (const sub of readdirSync(path.join(base, v))) {
      const exe = path.join(base, v, sub, "chrome-headless-shell");
      if (existsSync(exe)) return exe;
    }
  }
  throw new Error("no chrome-headless-shell in ~/.cache/puppeteer; pass its path");
}

execFileSync(process.execPath, [path.join(here, "sync-ui.mjs")], { stdio: "inherit" });
const site = path.join(out, "site");
mkdirSync(site, { recursive: true });
cpSync(path.join(loader, "ui"), site, { recursive: true });
cpSync(path.join(here, "preview-bridge.js"), path.join(site, "preview-bridge.js"));
const page = readFileSync(path.join(site, "index.html"), "utf8").replace('<script src="theme.js"></script>', '<script src="preview-bridge.js"></script>\n<script src="theme.js"></script>');
writeFileSync(path.join(site, "preview.html"), page);

const types = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript", ".png": "image/png", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".txt": "text/plain" };
const server = http.createServer((req, res) => {
  const rel = decodeURIComponent(new URL(req.url, "http://x").pathname).replace(/^\/+/, "");
  const file = path.resolve(site, rel);
  if (!file.startsWith(site + path.sep) || !existsSync(file) || !statSync(file).isFile()) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, { "content-type": types[path.extname(file)] ?? "application/octet-stream" });
  res.end(readFileSync(file));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const port = server.address().port;

const shell = findShell();
const shots = [
  ["install", "light", "ru"],
  ["install", "dark", "ru"],
  ["download", "light", "ru"],
  ["download", "dark", "ru"],
  ["launch", "light", "en"],
  ["offline", "dark", "en"],
];
for (const [state, theme, lang] of shots) {
  const png = path.join(out, `loader-${state}-${theme}-${lang}.png`);
  await run(shell, [
    "--no-sandbox",
    "--hide-scrollbars",
    "--window-size=560,600",
    // the bar's width transition does not run on the headless shell's virtual clock
    "--force-prefers-reduced-motion",
    "--force-device-scale-factor=2",
    "--virtual-time-budget=5000",
    `--screenshot=${png}`,
    `http://127.0.0.1:${port}/preview.html?state=${state}&theme=${theme}&lang=${lang}`,
  ], { timeout: 60000 });
  console.log(png);
}
server.close();

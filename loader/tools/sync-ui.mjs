#!/usr/bin/env node
// Copies the window's look into the loader's page: app/ui/shell.css (the
// colour tokens, the title bar, buttons, cards, switches, the PLAY button),
// its fonts with OFL.txt, and the icons it masks (Lucide, ISC license) and
// the app's logo, into loader/ui/shared/ (not committed: it is a copy).
// Run before building the loader or rendering its preview; the paths inside
// shell.css (fonts/..., ../icons/...) stay valid in the copy.
import { cpSync, mkdirSync, rmSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "..", "..");
const out = path.resolve(here, "..", "ui", "shared");

const copies = [
  ["app/ui/shell.css", "ui/shell.css"],
  ["app/ui/fonts", "ui/fonts"],
  ["app/icons/lucide", "icons/lucide"],
  ["app/icons/star-fill.svg", "icons/star-fill.svg"],
  ["app/icons/app-32.png", "icons/app-32.png"],
  ["app/icons/app-128.png", "icons/app-128.png"],
];

rmSync(out, { recursive: true, force: true });
for (const [from, to] of copies) {
  const src = path.join(repo, from);
  if (!existsSync(src)) {
    console.error(`sync-ui: ${from} is missing`);
    process.exit(1);
  }
  const dest = path.join(out, to);
  mkdirSync(path.dirname(dest), { recursive: true });
  cpSync(src, dest, { recursive: true });
}
console.log(`sync-ui: ${copies.length} items -> ${path.relative(repo, out)}`);

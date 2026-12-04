"use strict";
const { createHash } = require("node:crypto");

const HELD = new Set(["109b7963a0f6d83731942789", "4e15e85a150794b4c69978a4", "dcefe07beb20180bc9358261", "87c2932e50a226b269eb51bf"]);

const heldKey = (s) => createHash("sha256").update(`ddnet-ai/${s}`).digest("hex").slice(0, 24);

function heldAddress(address, held = HELD) {
  const a = String(address).trim().replace(/^\[|\]$/g, "");
  const m = /^(\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?$/.exec(a.replace(/\]:/, ":"));
  return m !== null && held.has(heldKey(m[1]));
}

function heldName(name, held = HELD) {
  for (const m of String(name).toLowerCase().matchAll(/[a-z0-9-]+(?:\.[a-z0-9-]+)+/g)) {
    const labels = m[0].split(".");
    for (let i = 0; i + 2 <= labels.length; i++) if (held.has(heldKey(labels.slice(i).join(".")))) return true;
  }
  return false;
}

const heldRow = (r, held = HELD) => heldAddress(r.address, held) || heldName(r.name, held);

module.exports = { HELD, heldKey, heldAddress, heldName, heldRow };

import { createHash } from "node:crypto";

export const HELD = new Set(["109b7963a0f6d83731942789", "4e15e85a150794b4c69978a4", "dcefe07beb20180bc9358261", "87c2932e50a226b269eb51bf"]);

export const heldKey = (s: string): string => createHash("sha256").update(`ddnet-ai/${s}`).digest("hex").slice(0, 24);

export function heldAddress(address: string, held: ReadonlySet<string> = HELD): boolean {
  const a = address.trim().replace(/^\[|\]$/g, "");
  const m = /^(\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?$/.exec(a.replace(/\]:/, ":"));
  return m !== null && held.has(heldKey(m[1]));
}

export function heldName(name: string, held: ReadonlySet<string> = HELD): boolean {
  for (const m of name.toLowerCase().matchAll(/[a-z0-9-]+(?:\.[a-z0-9-]+)+/g)) {
    const labels = m[0].split(".");
    for (let i = 0; i + 2 <= labels.length; i++) if (held.has(heldKey(labels.slice(i).join(".")))) return true;
  }
  return false;
}

export const heldRow = (r: { address: string; name: string }, held: ReadonlySet<string> = HELD): boolean => heldAddress(r.address, held) || heldName(r.name, held);

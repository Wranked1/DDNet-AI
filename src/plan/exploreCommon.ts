export class Rng {
  private s: number;
  constructor(seed: number) {
    this.s = (seed >>> 0) ^ 0x9e3779b9;
  }

  state(): number {
    return this.s >>> 0;
  }
  next(): number {
    this.s = (Math.imul(this.s, 1664525) + 1013904223) >>> 0;
    return this.s / 4294967296;
  }
  int(n: number): number {
    return Math.floor(this.next() * n);
  }
}

export const CRIT_EARLIEST = 0;
export const CRIT_FAST = 1;
export const CRIT_SAFE = 2;

export function eliteWins(el: readonly ({ ticks: number; fast: number; safe: number } | null)[] | undefined, t: number, fast: number, safe: number, elites: number, margin: number): number {
  const E = Math.max(1, Math.min(3, elites));
  if (el === undefined) return (1 << E) - 1;
  let wins = 0;
  const e0 = el[CRIT_EARLIEST];
  if (e0 === null || t < e0.ticks) wins |= 1 << CRIT_EARLIEST;
  if (E > 1) {
    const e1 = el[CRIT_FAST];
    if (e1 === null || fast > e1.fast + margin) wins |= 1 << CRIT_FAST;
  }
  if (E > 2) {
    const e2 = el[CRIT_SAFE];
    if (e2 === null || safe < e2.safe || (safe === e2.safe && t < e2.ticks)) wins |= 1 << CRIT_SAFE;
  }
  return wins;
}

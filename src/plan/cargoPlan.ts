import type { Collision } from "../core/collision.ts";
import { emptyInput } from "../core/types.ts";
import type { PlayerInput } from "../core/types.ts";
import { CANTMOVE_DOWN, TILE_DUNFREEZE } from "../core/tuning.ts";
import { FLAT_ALIVE, FLAT_DEEP_FROZEN, FLAT_FREEZE_LEFT, FLAT_POS_X, FLAT_POS_Y } from "../core/world.ts";
import type { SimWorld } from "../core/world.ts";
import { jointFlagsOf, loadJoint } from "./duoReplay.ts";

const TILE = 32;

const HALF = 14;
const FOOT = HALF + 5;

const REST_V = 0.05;

export type CargoLedge = { id: number; row: number; x0: number; x1: number; undeep: boolean; stop?: true };

export function stopFloorAt(col: Collision, x: number, y: number): boolean {
  return (col.getMoveRestrictions({ x, y }) & CANTMOVE_DOWN) !== 0;
}

export type TileBox = { x0: number; y0: number; x1: number; y1: number };

export function cargoLedgesOf(col: Collision, box?: TileBox, stops = false): CargoLedge[] {
  const b = box ?? { x0: 0, y0: 0, x1: col.width - 1, y1: col.height - 1 };
  const x0 = Math.max(0, b.x0);
  const x1 = Math.min(col.width - 1, b.x1);
  const solid = (x: number, y: number): boolean => col.isSolid(x * TILE + TILE / 2, y * TILE + TILE / 2);
  const open = (x: number, y: number): boolean => !solid(x, y) && !col.isDeath(x * TILE + TILE / 2, y * TILE + TILE / 2);
  const undeepAt = (x: number, y: number): boolean => {
    const i = y * col.width + x;
    return col.tiles[i] === TILE_DUNFREEZE || (col.frontIndex !== undefined && col.frontIndex[i] === TILE_DUNFREEZE) || col.getSwitchType(i) === TILE_DUNFREEZE;
  };
  const out: CargoLedge[] = [];
  for (let y = Math.max(0, b.y0); y <= Math.min(col.height - 2, b.y1); y++) {
    let start = -1;
    let undeep = false;
    for (let x = x0; x <= x1 + 1; x++) {
      const ok = x <= x1 && open(x, y) && solid(x, y + 1);
      if (ok) {
        if (start < 0) {
          start = x;
          undeep = false;
        }
        if (undeepAt(x, y)) undeep = true;
      } else if (start >= 0) {
        out.push({ id: out.length, row: y, x0: start, x1: x - 1, undeep });
        start = -1;
      }
    }
    if (!stops) continue;

    let s0 = -1;
    for (let x = x0; x <= x1 + 1; x++) {
      const ok = x <= x1 && open(x, y) && !solid(x, y + 1) && stopFloorAt(col, x * TILE + TILE / 2, (y + 1) * TILE - 14);
      if (ok) {
        if (s0 < 0) s0 = x;
      } else if (s0 >= 0) {
        out.push({ id: out.length, row: y, x0: s0, x1: x - 1, undeep: false, stop: true });
        s0 = -1;
      }
    }
  }
  return out;
}

export type LedgeIndex = { ledges: readonly CargoLedge[]; byRow: Map<number, CargoLedge[]> };
export function ledgeIndexOf(ledges: readonly CargoLedge[]): LedgeIndex {
  const byRow = new Map<number, CargoLedge[]>();
  for (const l of ledges) {
    const r = byRow.get(l.row);
    if (r === undefined) byRow.set(l.row, [l]);
    else r.push(l);
  }
  return { ledges, byRow };
}

export function ledgeAt(ix: LedgeIndex, x: number, y: number): number {
  const row = Math.floor((y + FOOT) / TILE) - 1;
  const r = ix.byRow.get(row);
  if (r === undefined) return -1;
  for (const l of r) if (x >= l.x0 * TILE - HALF && x < (l.x1 + 1) * TILE + HALF) return l.id;
  return -1;
}

export function cargoPairOf(J: Float64Array, S: number): { cargo: 0 | 1; carrier: 0 | 1 } | null {
  for (const c of [0, 1] as const) {
    const o = c * S;
    const q = (1 - c) * S;
    if (J[o + FLAT_ALIVE] === 1 && J[o + FLAT_DEEP_FROZEN] === 1 && J[q + FLAT_ALIVE] === 1 && J[q + FLAT_DEEP_FROZEN] !== 1 && !(J[q + FLAT_FREEZE_LEFT] > 0)) return { cargo: c, carrier: (1 - c) as 0 | 1 };
  }
  return null;
}

export type ThrowProg = { aTicks: number; aDir: number; aJump: number; aJump2: number; aHook: number; pTicks: number; pDir: number; pJump: number; hArm: number; hRelease: number; dTicks: number; dDir: number; dHook: number };

export const HAMMER_PX = 56;

export const ANCHOR_AIMS = 8;
const anchorAim = (k: number): [number, number] => [Math.round(Math.sin((k * Math.PI) / 4) * 256) + 0, Math.round(-Math.cos((k * Math.PI) / 4) * 256) + 0];

export function throwSpans(p: ThrowProg): [number, number, number, number, number] {
  const aEnd = p.aTicks;
  const pStart = aEnd + (p.aHook >= 0 && p.aTicks > 0 && p.pTicks > 0 ? 2 : 0);
  const pEnd = pStart + p.pTicks;
  const dStart = pEnd + (p.pTicks > 0 && p.dHook >= 0 && p.dTicks > 0 ? 2 : 0);
  return [aEnd, pStart, pEnd, dStart, dStart + p.dTicks];
}

export function cargoRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pick = <T>(rng: () => number, a: readonly T[]): T => a[Math.floor(rng() * a.length)];
const even = (v: number): number => v - (v % 2);

export function randomThrow(rng: () => number): ThrowProg {
  const aTicks = pick(rng, [0, 0, 0, 8, 12, 16, 24, 32, 48]);
  const pTicks = pick(rng, [0, 4, 8, 12, 16, 20, 24, 32, 40, 48, 64]);
  const dTicks = pick(rng, [0, 0, 8, 16, 24, 32, 48]);
  const p: ThrowProg = {
    aTicks,
    aDir: pick(rng, [-1, 0, 1]),
    aJump: aTicks > 0 && rng() < 0.4 ? 1 : 0,
    aJump2: aTicks >= 8 && rng() < 0.3 ? 4 + even(Math.floor(rng() * (aTicks - 6))) : -1,
    aHook: aTicks > 0 && rng() < 0.5 ? Math.floor(rng() * ANCHOR_AIMS) : -1,
    pTicks,
    pDir: pick(rng, [-1, 0, 1]),
    pJump: pTicks > 0 && rng() < 0.4 ? even(Math.floor(rng() * pTicks)) : -1,
    hArm: -1,
    hRelease: rng() < 0.7 ? 1 : 0,
    dTicks,
    dDir: pick(rng, [-1, 0, 1]),
    dHook: dTicks > 0 && rng() < 0.4 ? Math.floor(rng() * ANCHOR_AIMS) : -1,
  };

  const [, pStart, , , total] = throwSpans(p);
  if (total > 0 && rng() < 0.67) p.hArm = p.pTicks > 0 && rng() < 0.6 ? pStart : even(Math.floor(rng() * total));
  return p;
}

export type ThrowPlay = { prog: ThrowProg; ticks: number; tape: PlayerInput[]; end: Float64Array; flags: number; ledge: number; cargo: [number, number]; carrier: [number, number]; carrierRest: boolean; met: [number, number] };

export type GoalTest = (st: Float64Array, S: number, tee: number) => boolean;

export function playThrow(col: Collision, w: SimWorld, J: Float64Array, flags: number, pair: { cargo: 0 | 1; carrier: 0 | 1 }, prog: ThrowProg, ix: LedgeIndex, maxRoll: number, carrierGrace: number, goal: GoalTest | null): ThrowPlay | null {
  const S = w.flatStride;
  loadJoint(w, J, 0, flags);
  const { cargo, carrier } = pair;
  const [aEnd, pStart, pEnd, dStart, total] = throwSpans(prog);
  const tape: PlayerInput[] = [];
  const idle = emptyInput();
  const st = new Float64Array(2 * S);
  const met: [number, number] = [-1, -1];
  const cc = w.coreOf(carrier)!;
  const cg = w.coreOf(cargo)!;
  const grounded = (x: number, y: number): boolean => col.isSolid(x + HALF, y + FOOT) || col.isSolid(x - HALF, y + FOOT);
  const resting = (c: { pos: { x: number; y: number }; vel: { x: number; y: number } }): boolean => Math.abs(c.vel.x) < REST_V && Math.abs(c.vel.y) < REST_V && grounded(c.pos.x, c.pos.y);
  const tick = (t: number, inp: PlayerInput): boolean => {
    w.setInput(carrier, inp);
    w.setInput(cargo, idle);
    w.step();
    if (!w.isAlive(0) || !w.isAlive(1)) return false;
    if (goal !== null && (met[0] < 0 || met[1] < 0)) {
      w.saveFlat(0, st, 0, S);
      w.saveFlat(1, st, S, S);
      for (let i = 0; i < 2; i++) if (met[i] < 0 && goal(st, S, i)) met[i] = t + 1;
    }
    return true;
  };
  let inp: PlayerInput = idle;

  let swung = -1;
  for (let t = 0; t < total; t++) {
    if (t % 2 === 0) {
      const x: PlayerInput = { ...idle, wantedWeapon: 1 };
      const toCargo = (): void => {
        x.targetX = Math.round(cg.pos.x - cc.pos.x) + 0;
        x.targetY = Math.round(cg.pos.y - cc.pos.y) + 0;
        if (x.targetX === 0 && x.targetY === 0) x.targetY = -1;
      };
      const anchor = (k: number): void => {
        [x.targetX, x.targetY] = anchorAim(k);
      };
      if (t < aEnd) {
        x.direction = prog.aDir;
        x.jump = (prog.aJump === 1 && t < 2) || (prog.aJump2 >= 0 && t >= prog.aJump2 && t < prog.aJump2 + 2) ? 1 : 0;
        x.hook = prog.aHook >= 0 ? 1 : 0;
        if (prog.aHook >= 0) anchor(prog.aHook);
        else toCargo();
      } else if (t < pStart) {
        x.direction = prog.aDir;
        toCargo();
      } else if (t < pEnd) {
        x.direction = prog.pDir;
        x.jump = prog.pJump >= 0 && t - pStart >= prog.pJump && t - pStart < prog.pJump + 2 ? 1 : 0;
        x.hook = 1;
        toCargo();
      } else if (t < dStart) {
        x.direction = prog.pDir;
        toCargo();
      } else if (t < dStart + prog.dTicks) {
        x.direction = prog.dDir;
        x.hook = prog.dHook >= 0 ? 1 : 0;
        if (prog.dHook >= 0) anchor(prog.dHook);
        else toCargo();
      } else toCargo();
      if (prog.hArm >= 0 && swung < 0 && t >= prog.hArm && w.reloadOf(carrier) === 0 && w.freezeTicksOf(carrier) === 0 && Math.hypot(cg.pos.x - cc.pos.x, cg.pos.y - cc.pos.y) < HAMMER_PX) swung = t;
      if (swung >= 0 && t < swung + 2) {
        toCargo();
        x.fire = 1;
      }
      if (swung >= 0 && prog.hRelease === 1 && t >= pStart && t < pEnd) x.hook = 0;
      inp = x;
    }
    tape.push(inp);
    if (!tick(t, inp)) return null;
  }

  let t = total;
  let cargoSince = -1;
  for (let r = 0; r < maxRoll; r++) {
    const cr = resting(cg);
    if (cr && cargoSince < 0) cargoSince = t;
    if (!cr) cargoSince = -1;
    if (cr && (resting(cc) || t - cargoSince >= carrierGrace) && t % 2 === 0) break;
    tape.push(idle);
    if (!tick(t, idle)) return null;
    t++;
  }
  if (t % 2 === 1) {
    tape.push(idle);
    if (!tick(t, idle)) return null;
    t++;
  }
  const end = new Float64Array(2 * S);
  w.saveFlat(0, end, 0, S);
  w.saveFlat(1, end, S, S);
  const ledge = resting(cg) ? ledgeAt(ix, cg.pos.x, cg.pos.y) : -1;
  return { prog, ticks: t, tape, end, flags: jointFlagsOf(w), ledge, cargo: [cg.pos.x, cg.pos.y], carrier: [cc.pos.x, cc.pos.y], carrierRest: resting(cc), met };
}

export type CargoPlanOpts = { samples: number; hops: number; perLedge: number; maxRoll: number; carrierGrace: number; maxTicks: number; seed: number; timeLimitMs: number; clock: () => number };
export const DEFAULT_CARGO_PLAN: CargoPlanOpts = { samples: 1500, hops: 4, perLedge: 3, maxRoll: 300, carrierGrace: 60, maxTicks: 30_000_000, seed: 1, timeLimitMs: Infinity, clock: () => performance.now() };

export type CargoNode = { J: Float64Array; flags: number; tape: PlayerInput[]; ticks: number; ledge: number; hops: number; met: [boolean, boolean]; cargo: [number, number]; carrier: [number, number]; carrierRest: boolean; parent: CargoNode | null };

export type CargoEdge = { from: number; to: number; n: number; minTicks: number };

export type CargoPlanResult = {
  found: { tapes: [PlayerInput[], PlayerInput[]]; ticks: number; node: CargoNode } | null;
  counters: { plays: number; simTicks: number; expanded: number; nodes: number; rested: number; died: number; accepted: number; rejected: number; metBoth: number; hopsMax: number };
  edges: CargoEdge[];

  nodes: CargoNode[];
};

export function planCargo(col: Collision, w: SimWorld, J0: Float64Array, flags0: number, ix: LedgeIndex, goal: GoalTest, accept: (tapes: [PlayerInput[], PlayerInput[]], ticks: number, node: CargoNode) => boolean, score: (x: number, y: number) => number, opts: Partial<CargoPlanOpts> = {}): CargoPlanResult {
  const o: CargoPlanOpts = { ...DEFAULT_CARGO_PLAN, ...opts };
  const S = w.flatStride;
  const counters = { plays: 0, simTicks: 0, expanded: 0, nodes: 0, rested: 0, died: 0, accepted: 0, rejected: 0, metBoth: 0, hopsMax: 0 };
  const edges = new Map<string, CargoEdge>();
  const pair = cargoPairOf(J0, S);
  const nodes: CargoNode[] = [];
  if (pair === null) return { found: null, counters, edges: [], nodes };
  const rng = cargoRng(o.seed);
  const t0 = o.clock();
  const root: CargoNode = { J: J0.slice(), flags: flags0, tape: [], ticks: 0, ledge: -1, hops: 0, met: [false, false], cargo: [J0[pair.cargo * S + FLAT_POS_X], J0[pair.cargo * S + FLAT_POS_Y]], carrier: [J0[pair.carrier * S + FLAT_POS_X], J0[pair.carrier * S + FLAT_POS_Y]], carrierRest: false, parent: null };

  const keyOf = (n: { ledge: number; cargo: [number, number]; carrier: [number, number]; carrierRest: boolean }): string =>
    `${n.ledge}:${Math.floor(n.cargo[0] / 64)}:${Math.floor(n.carrier[0] / 64)},${Math.floor(n.carrier[1] / 64)}:${n.carrierRest ? 1 : 0}`;
  const seen = new Set<string>([keyOf(root)]);
  const expandedPerLedge = new Map<number, number>();
  const tapesOf = (n: CargoNode): [PlayerInput[], PlayerInput[]] => {
    const idle = Array.from({ length: n.ticks }, () => emptyInput());
    return pair.carrier === 0 ? [n.tape, idle] : [idle, n.tape];
  };
  let frontier: CargoNode[] = [root];
  for (let hop = 0; hop < o.hops && frontier.length > 0; hop++) {
    const next: CargoNode[] = [];

    frontier.sort((a, b) => score(a.cargo[0], a.cargo[1]) - score(b.cargo[0], b.cargo[1]) || a.ticks - b.ticks);
    for (const n of frontier) {
      const done = expandedPerLedge.get(n.ledge) ?? 0;
      if (done >= o.perLedge) continue;
      expandedPerLedge.set(n.ledge, done + 1);
      counters.expanded++;
      for (let s = 0; s < o.samples; s++) {
        if (counters.simTicks >= o.maxTicks || o.clock() - t0 > o.timeLimitMs) return { found: null, counters, edges: [...edges.values()], nodes };
        const prog = randomThrow(rng);
        const r = playThrow(col, w, n.J, n.flags, pair, prog, ix, o.maxRoll, o.carrierGrace, goal);
        counters.plays++;

        counters.simTicks += r === null ? throwSpans(prog)[4] : r.ticks;
        if (r === null) {
          counters.died++;
          continue;
        }
        if (r.ledge < 0) continue;
        counters.rested++;
        const ek = `${n.ledge}>${r.ledge}`;
        const e = edges.get(ek);
        if (e === undefined) edges.set(ek, { from: n.ledge, to: r.ledge, n: 1, minTicks: r.ticks });
        else {
          e.n++;
          e.minTicks = Math.min(e.minTicks, r.ticks);
        }
        const child: CargoNode = { J: r.end, flags: r.flags, tape: n.tape.concat(r.tape), ticks: n.ticks + r.ticks, ledge: r.ledge, hops: n.hops + 1, met: [n.met[0] || r.met[0] >= 0, n.met[1] || r.met[1] >= 0], cargo: r.cargo, carrier: r.carrier, carrierRest: r.carrierRest, parent: n };
        const k = keyOf(child);
        if (seen.has(k)) continue;
        seen.add(k);
        counters.nodes++;
        counters.hopsMax = Math.max(counters.hopsMax, child.hops);
        nodes.push(child);
        if (child.met[0] && child.met[1]) {
          counters.metBoth++;
          if (accept(tapesOf(child), child.ticks, child)) {
            counters.accepted++;
            return { found: { tapes: tapesOf(child), ticks: child.ticks, node: child }, counters, edges: [...edges.values()], nodes };
          }
          counters.rejected++;
        }
        next.push(child);
      }
    }
    frontier = next;
  }
  return { found: null, counters, edges: [...edges.values()], nodes };
}

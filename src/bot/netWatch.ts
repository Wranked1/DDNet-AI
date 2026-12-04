import dgram from "node:dgram";
import { isIP } from "node:net";

export const SILENT_MS = 3000;
export const PROBE_EVERY_MS = 1000;
export const PROBE_GRACE_MS = 600;

export const PROBE_MAX = 16;

export function infoRequest(token: number): Buffer {
  return Buffer.concat([Buffer.alloc(6, 0xff), Buffer.from([0xff, 0xff, 0xff, 0xff]), Buffer.from("gie3", "latin1"), Buffer.from([token & 0xff])]);
}

export type ProbeSocket = {
  send(msg: Buffer, port: number, host: string): void;
  onMessage(fn: (fromAddress: string, fromPort: number) => void): void;
  close(): void;
};

export function udpProbeSocket(family: 4 | 6): ProbeSocket {
  const s = dgram.createSocket(family === 6 ? "udp6" : "udp4");

  s.on("error", () => {});
  s.unref();
  return {
    send: (msg, port, host) => {
      try {
        s.send(msg, port, host, () => {});
      } catch {

      }
    },
    onMessage: (fn) => {
      s.on("message", (_m, from) => fn(from.address, from.port));
    },
    close: () => {
      try {
        s.close();
      } catch {

      }
    },
  };
}

export type NetWatchOptions = {
  now: () => number;

  lastRecv: () => number | null;

  target: () => { host: string; port: number } | null;

  dead: (silentMs: number) => void;
  socket?: (family: 4 | 6) => ProbeSocket;
};

export class NetWatch {
  private readonly o: NetWatchOptions;
  private sock: ProbeSocket | null = null;
  private probes = 0;
  private probeAt = -Infinity;
  private answeredAt: number | null = null;
  private fired = false;

  constructor(o: NetWatchOptions) {
    this.o = o;
  }

  get asked(): number {
    return this.probes;
  }

  private reset(): void {
    this.sock?.close();
    this.sock = null;
    this.probes = 0;
    this.probeAt = -Infinity;
    this.answeredAt = null;
    this.fired = false;
  }

  tick(): void {
    const last = this.o.lastRecv();
    const now = this.o.now();
    if (last === null || now - last < SILENT_MS) {
      if (this.sock !== null || this.fired) this.reset();
      return;
    }

    if (this.fired) return;
    if (this.answeredAt !== null) {
      if (now - this.answeredAt < PROBE_GRACE_MS) return;
      this.fired = true;
      this.sock?.close();
      this.sock = null;
      this.o.dead(now - last);
      return;
    }
    if (this.probes >= PROBE_MAX || now - this.probeAt < PROBE_EVERY_MS) return;
    const to = this.o.target();
    if (to === null) return;
    const family = isIP(to.host);
    if (family === 0) return;
    if (this.sock === null) {
      const s = (this.o.socket ?? udpProbeSocket)(family === 6 ? 6 : 4);
      this.sock = s;
      s.onMessage((address, port) => {

        if (this.sock !== s || this.answeredAt !== null || port !== to.port || (family === 4 && address !== to.host)) return;
        this.answeredAt = this.o.now();
      });
    }
    this.probes++;
    this.probeAt = now;
    this.sock.send(infoRequest(this.probes), to.port, to.host);
  }

  stop(): void {
    this.reset();
  }
}

import { spawn } from "node:child_process";
import { accessSync, constants } from "node:fs";
import path from "node:path";

export function onPath(cmd: string, envPath: string | undefined, isExe: (file: string) => boolean = executable): boolean {
  for (const dir of (envPath ?? "").split(path.delimiter)) {
    if (dir !== "" && isExe(path.join(dir, cmd))) return true;
  }
  return false;
}

function executable(file: string): boolean {
  try {
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function pageOpener(platform: string, url: string, has: (cmd: string) => boolean): [string, string[]] {
  if (platform === "win32") return ["cmd", ["/c", "start", "", url]];
  if (platform === "darwin") return ["open", [url]];

  if (platform === "android" && has("termux-open-url")) return ["termux-open-url", [url]];
  return ["xdg-open", [url]];
}

export function openPage(platform: string, url: string, envPath: string | undefined, spawnFn: typeof spawn = spawn): void {
  const [cmd, args] = pageOpener(platform, url, (c) => onPath(c, envPath));
  const child = spawnFn(cmd, args, { stdio: "ignore", detached: true });
  child.on("error", () => {});
  child.unref();
}

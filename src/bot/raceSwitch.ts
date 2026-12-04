export function raceSwitchOn(v: unknown): boolean {
  if (v === false || v === 0) return false;
  return !(typeof v === "string" && ["off", "false", "no", "0"].includes(v.trim().toLowerCase()));
}

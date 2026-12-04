function isSpace(c: string | undefined): boolean {
  return c === " " || c === "\n" || c === "\r" || c === "\t";
}

function isCSpace(c: string | undefined): boolean {
  return isSpace(c) || c === "\v" || c === "\f";
}

export function consoleCommands(line: string): string[] {
  let s = line;
  if (s.startsWith("mc;")) s = s.slice(3);
  const out: string[] = [];
  let start = 0;
  while (start < s.length) {
    let end = start;
    let next = -1;
    let inString = false;
    let escaping = false;
    while (end < s.length) {
      const c = s[end];
      if (escaping) escaping = false;
      else if (c === '"') inString = !inString;
      else if (inString && c === "\\") escaping = true;
      if (!inString) {
        if (c === ";") {
          next = end + 1;
          break;
        } else if (c === "#") break;
      }
      end++;
    }
    out.push(s.slice(start, end));
    if (next < 0) break;
    start = next;
  }
  return out;
}

export function consoleCommandName(command: string): { name: string; args: string } {
  let i = 0;
  while (i < command.length && isSpace(command[i])) i++;
  const from = i;
  while (i < command.length && !isSpace(command[i])) i++;
  const name = command.slice(from, i);

  return { name: name.toLowerCase(), args: i < command.length ? command.slice(i + 1) : "" };
}

function paramLetters(format: string): string[] {
  const out: string[] = [];
  let p = 0;
  let c = format[p];
  while (c !== undefined && c !== "") {
    out.push(c);
    p++;
    if (format[p] === "[") {
      while (p < format.length && format[p] !== "]") p++;
      if (p >= format.length) break;
      p++;
      if (format[p] === " ") p++;
    }
    c = format[p];
  }
  return out;
}

export function parseConsoleArgs(args: string, format: string): string[] | null {
  const out: string[] = [];
  let optional = false;
  let p = 0;
  for (const letter of paramLetters(format)) {
    if (letter === "?") {
      optional = true;
      continue;
    }
    while (p < args.length && isSpace(args[p])) p++;
    if (p >= args.length) return optional ? out : null;
    let arg: string;
    if (args[p] === '"') {
      p++;
      let value = "";
      for (;;) {
        if (p >= args.length) return null;
        let c = args[p];
        if (c === '"') break;
        if (c === "\\" && (args[p + 1] === "\\" || args[p + 1] === '"')) {
          p++;
          c = args[p];
        }
        value += c;
        p++;
      }
      p++;
      arg = value;
    } else {
      const from = p;
      if (letter === "r") {
        out.push(args.slice(from));
        return out;
      }
      while (p < args.length && !isSpace(args[p])) p++;
      arg = args.slice(from, p);

      if (p < args.length) p++;
    }
    out.push(arg);
    if (letter === "i") {
      const v = strToInt(arg);
      if (v === null || v === 2147483647 || v === -2147483648) return null;
    } else if (letter === "f") {
      const v = strToFloat(arg);
      if (v === null || v === FLT_MAX || v === FLT_MIN) return null;
    }
  }
  return out;
}

const FLT_MAX = Math.fround(3.4028234663852886e38);
const FLT_MIN = Math.fround(1.1754943508222875e-38);

export function strToInt(s: string): number | null {
  let i = 0;
  while (i < s.length && isCSpace(s[i])) i++;
  let neg = false;
  if (s[i] === "+" || s[i] === "-") {
    neg = s[i] === "-";
    i++;
  }
  const from = i;
  while (i < s.length && s.charCodeAt(i) >= 48 && s.charCodeAt(i) <= 57) i++;
  if (i === from) return s.length === 0 ? 0 : null;
  if (i !== s.length) return null;
  let v = BigInt(s.slice(from, i));
  if (neg) v = -v;
  const LONG_MAX = (1n << 63n) - 1n;
  const LONG_MIN = -(1n << 63n);
  if (v > LONG_MAX) v = LONG_MAX;
  if (v < LONG_MIN) v = LONG_MIN;
  return Number(BigInt.asIntN(32, v));
}

export function strToFloat(s: string): number | null {
  const d = strToDouble(s);
  return d === null ? null : Math.fround(d);
}

export function strToDouble(s: string): number | null {
  let i = 0;
  while (i < s.length && isCSpace(s[i])) i++;
  const rest = s.slice(i);
  if (rest.length === 0) return s.length === 0 ? 0 : null;
  let m = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?/.exec(rest);
  let value: number;

  const hex = /^([+-]?)0[xX]([0-9a-fA-F]*)(?:\.([0-9a-fA-F]*))?(?:[pP]([+-]?\d+))?/.exec(rest);
  if (hex !== null && (hex[2].length > 0 || (hex[3] ?? "").length > 0)) {
    const intDigits = hex[2];
    const fracDigits = hex[3] ?? "";
    let mant = 0;
    for (const d of intDigits + fracDigits) mant = mant * 16 + Number.parseInt(d, 16);

    const e = Number(hex[4] ?? "0") - 4 * fracDigits.length;
    const half = Math.trunc(e / 2);
    value = mant === 0 ? 0 : mant * 2 ** half * 2 ** (e - half);
    if (hex[1] === "-") value = -value;
    m = hex;
  } else if (m !== null) {
    value = Number(m[0]);
  } else {
    const word = /^([+-]?)(infinity|inf|nan(\([0-9A-Za-z_]*\))?)/i.exec(rest);
    if (word === null) return null;
    value = word[2].toLowerCase().startsWith("nan") ? Number.NaN : word[1] === "-" ? -Infinity : Infinity;
    m = word;
  }
  if (m[0].length !== rest.length) return null;
  return value;
}

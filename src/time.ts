/** Časy ve výstupu: ISO 8601 v pražském čase s posunem, např. 2026-11-30T17:43:00+01:00. */

const FORMAT = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Prague",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

export function doPrahy(d: Date): string {
  const c: Record<string, string> = {};
  for (const p of FORMAT.formatToParts(d)) c[p.type] = p.value;
  const mistni = Date.UTC(Number(c.year), Number(c.month) - 1, Number(c.day), Number(c.hour), Number(c.minute), Number(c.second));
  const posunMin = Math.round((mistni - Math.floor(d.getTime() / 1000) * 1000) / 60000);
  const znamenko = posunMin >= 0 ? "+" : "-";
  const a = Math.abs(posunMin);
  const posun = `${znamenko}${String(Math.floor(a / 60)).padStart(2, "0")}:${String(a % 60).padStart(2, "0")}`;
  return `${c.year}-${c.month}-${c.day}T${c.hour}:${c.minute}:${c.second}${posun}`;
}

/** Libovolný ISO řetězec (UTC i s posunem) nebo unixové sekundy na pražský čas; neplatné = null. */
export function casNaPrahu(v: string | number | null | undefined): string | null {
  if (v === null || v === undefined || v === "") return null;
  const d = typeof v === "number" ? new Date(v * 1000) : new Date(v);
  return Number.isNaN(d.getTime()) ? null : doPrahy(d);
}

export function naMs(v: string | null | undefined): number | null {
  if (!v) return null;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : t;
}

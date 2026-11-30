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

function casti(d: Date): Record<string, string> {
  const c: Record<string, string> = {};
  for (const p of FORMAT.formatToParts(d)) c[p.type] = p.value;
  return c;
}

/** Posun Prahy proti UTC v ms v daném okamžiku (+3 600 000 v zimě, +7 200 000 v létě). */
export function posunPrahyMs(d: Date): number {
  const c = casti(d);
  const mistni = Date.UTC(Number(c.year), Number(c.month) - 1, Number(c.day), Number(c.hour), Number(c.minute), Number(c.second));
  return mistni - Math.floor(d.getTime() / 1000) * 1000;
}

/** Pražské datum YYYYMMDD v daném okamžiku. */
export function datumPrahy(d: Date): string {
  const c = casti(d);
  return `${c.year}${c.month}${c.day}`;
}

/**
 * Začátek provozního dne podle GTFS: poledne místního času minus 12 hodin (v den změny času se liší
 * od půlnoci o hodinu). Časy v jízdním řádu jsou sekundy od tohoto okamžiku.
 */
export function zacatekDneGtfs(datum: string): number {
  const odhad = Date.UTC(Number(datum.slice(0, 4)), Number(datum.slice(4, 6)) - 1, Number(datum.slice(6, 8)), 12);
  const poledne = odhad - posunPrahyMs(new Date(odhad));
  return poledne - 12 * 3600_000;
}

export function naMs(v: string | null | undefined): number | null {
  if (!v) return null;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : t;
}

import { XMLParser, XMLValidator } from "fast-xml-parser";
import { DppError } from "../errors.js";

/**
 * RSS PID (ROPID, CC BY 4.0), bez klíče. Záložní zdroj mimořádností a výluk, když nejde Golemio JIS.
 *   https://pid.cz/feed/rss-mimoradnosti/  (operativní mimořádnosti)
 *   https://pid.cz/feed/rss-vyluky/        (plánované výluky)
 * Linky jsou strukturovaně v <lines><line>, zastávky jen v textu. dateFrom/dateTo jsou unixové sekundy.
 */

export interface RssPolozka {
  guid: string;
  nadpis: string;
  odkaz: string | null;
  od: number | null;
  do: number | null;
  linky: string[];
  priorita: number | null;
  /** HTML nebo prostý text, čistí se až při výstupu. */
  obsah: string;
}

const parser = new XMLParser({
  ignoreAttributes: true,
  processEntities: true,
  htmlEntities: false,
  parseTagValue: false,
  trimValues: true,
  isArray: (jmeno) => jmeno === "item" || jmeno === "line",
});

function retezec(v: unknown): string {
  if (typeof v === "string") return v;
  if (typeof v === "number") return String(v);
  if (v && typeof v === "object" && "#text" in v) return retezec((v as Record<string, unknown>)["#text"]);
  return "";
}

function cislo(v: unknown): number | null {
  const s = retezec(v).trim();
  if (!/^\d{1,12}$/.test(s)) return null;
  return Number(s);
}

export function parsovatRss(data: Buffer): RssPolozka[] {
  let doc: unknown;
  try {
    const xml = data.toString("utf8");
    // Parser je benevolentní (přijme i neuzavřené značky), proto nejdřív přísná kontrola.
    if (XMLValidator.validate(xml) !== true) throw new Error("neplatne");
    doc = parser.parse(xml);
  } catch {
    throw new DppError("neplatna_odpoved", "RSS PID: neplatné XML.");
  }
  const kanal = (doc as { rss?: { channel?: { item?: unknown[] } } })?.rss?.channel;
  if (!kanal || typeof kanal !== "object") throw new DppError("neplatna_odpoved", "RSS PID: chybí kanál.");
  const polozky = Array.isArray(kanal.item) ? kanal.item : [];
  const out: RssPolozka[] = [];
  for (const raw of polozky) {
    if (!raw || typeof raw !== "object") continue;
    const it = raw as Record<string, unknown>;
    const lines = (it.lines as { line?: unknown[] } | undefined)?.line;
    const linky = (Array.isArray(lines) ? lines : [])
      .map((l) => retezec(l).trim())
      .filter((l) => /^[A-Za-z0-9]{1,10}$/.test(l));
    const guid = retezec(it.guid).trim();
    const nadpis = retezec(it.title);
    if (!guid && !nadpis) continue;
    out.push({
      guid: guid || nadpis.slice(0, 80),
      nadpis,
      odkaz: retezec(it.link).trim() || null,
      od: cislo(it.dateFrom),
      do: cislo(it.dateTo),
      linky,
      priorita: cislo(it.priority),
      obsah: retezec(it["content:encoded"]) || retezec(it.description),
    });
  }
  return out;
}

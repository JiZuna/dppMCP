import type { Kontext } from "./context.js";
import { bezpecnaChyba, DppError } from "./errors.js";
import type { Infotext, JisUdalost } from "./sources/golemio.js";
import { dekodovatAlerts, type GtfsRtAlert } from "./sources/gtfsrt.js";
import { parsovatRss, type RssPolozka } from "./sources/rss.js";
import { bezpecnyOdkazPid, odstranitHtml, seraditLinky, vycistit, zkratit } from "./text.js";
import { casNaPrahu, naMs } from "./time.js";

/**
 * Mimořádnosti a výluky z více zdrojů v jednom tvaru.
 * Hlavní zdroj (s klíčem): Golemio JIS (linky strukturovaně) + infotexty (zastávky strukturovaně).
 * Záloha (bez klíče nebo při výpadku JIS): GTFS-RT alerts (linky, bez klíče) + RSS PID (linky).
 * Zastávky strukturovaně nemá žádný zdroj mimořádností, jen infotexty; filtr zastávek se proto rozšíří
 * i na linky, které zastávkou projíždějí (shoda "linka").
 */

export type Druh = "mimoradnost" | "vyluka" | "zmena" | "infotext";
export type Zavaznost = "info" | "varovani" | "vazne";
export type Zdroj = "jis" | "infotext" | "gtfsrt" | "rss";
export type StavZdroje = "ok" | "chyba" | "nepouzito";

export interface Polozka {
  id: string;
  druh: Druh;
  linky: string[];
  zastavky: { id: string; nazev: string | null }[];
  od: string | null;
  do: string | null;
  zavaznost: Zavaznost;
  zdroj: Zdroj;
  shoda: "linka" | "zastavka" | "bez_filtru";
  nadpis: string;
  text: string;
  zkraceno: boolean;
  url: string | null;
}

interface Interni extends Omit<Polozka, "shoda"> {
  odMs: number | null;
  doMs: number | null;
}

export interface Dotaz {
  linky?: string[];
  zastavky?: string[];
  druh: "current" | "planned" | "all";
  limit: number;
}

export interface Vysledek {
  mimoradnosti: Polozka[];
  celkem: number;
  zdroje: Record<Zdroj, StavZdroje>;
  /** Kód chyby zdroje (např. neplatny_klic, timeout), bez textu. null = bez chyby. */
  chyby_zdroju: Record<Zdroj, string | null>;
  zalozni_rezim: boolean;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PORADI: Record<Zavaznost, number> = { vazne: 0, varovani: 1, info: 2 };
const HORIZONT_MS = 14 * 86400_000;

function texty(ctx: Kontext, nadpis: string | null | undefined, popis: string | null | undefined) {
  const n = zkratit(vycistit(odstranitHtml(nadpis ?? "")), ctx.text.max_title);
  const t = zkratit(vycistit(odstranitHtml(popis ?? "")), ctx.text.max_text);
  return { nadpis: n.text, text: t.text, zkraceno: n.zkraceno || t.zkraceno };
}

export function zJis(ctx: Kontext, u: JisUdalost): Interni {
  const druh: Druh = u.type === "INCIDENT" ? "mimoradnost" : u.type === "DISRUPTION" ? "vyluka" : "zmena";
  const zav: Zavaznost = u.severity_level === "SEVERE" ? "vazne" : u.severity_level === "WARNING" ? "varovani" : "info";
  const linky = (u.informed_entity?.routes ?? [])
    .map((r) => r.route_short_name ?? (r.route_id ? ctx.zastavky.nazevLinky(r.route_id) : ""))
    .filter((l) => l.length > 0);
  return {
    id: u.id,
    druh,
    linky: seraditLinky(linky),
    zastavky: [],
    od: casNaPrahu(u.active_period.start),
    do: casNaPrahu(u.active_period.end),
    odMs: naMs(u.active_period.start),
    doMs: naMs(u.active_period.end),
    zavaznost: zav,
    zdroj: "jis",
    ...texty(ctx, u.header_text?.cs, u.description_text?.cs),
    url: UUID.test(u.id) ? `https://pid.cz/mimoradnost/?uuid=${u.id.toLowerCase()}` : null,
  };
}

export function zInfotextu(ctx: Kontext, i: Infotext): Interni {
  const t = zkratit(vycistit(odstranitHtml(i.text)), ctx.text.max_text);
  const nadpis = zkratit(t.text, ctx.text.max_title);
  return {
    id: i.id,
    druh: "infotext",
    linky: [],
    zastavky: i.related_stops.map((s) => ({ id: s.id, nazev: s.name ?? ctx.zastavky.skupinaPodleGtfs(s.id)?.nazev ?? null })),
    od: casNaPrahu(i.valid_from),
    do: casNaPrahu(i.valid_to),
    odMs: naMs(i.valid_from),
    doMs: naMs(i.valid_to),
    zavaznost: i.priority === "high" ? "varovani" : "info",
    zdroj: "infotext",
    nadpis: nadpis.text,
    text: t.text,
    zkraceno: t.zkraceno,
    url: null,
  };
}

export function zGtfsRt(ctx: Kontext, a: GtfsRtAlert): Interni {
  const starty = a.obdobi.map((o) => o.start).filter((x): x is number => x !== null);
  const konce = a.obdobi.map((o) => o.end);
  const od = starty.length ? Math.min(...starty) : null;
  const doS = konce.length && konce.every((x) => x !== null) ? Math.max(...(konce as number[])) : null;
  const id = a.id.replace(/^alert-/, "");
  return {
    id,
    druh: "mimoradnost",
    linky: seraditLinky(a.routeIds.map((r) => ctx.zastavky.nazevLinky(r))),
    zastavky: a.stopIds.map((s) => ({ id: s, nazev: ctx.zastavky.skupinaPodleGtfs(s)?.nazev ?? null })),
    od: od !== null ? casNaPrahu(od) : null,
    do: doS !== null ? casNaPrahu(doS) : null,
    odMs: od !== null ? od * 1000 : null,
    doMs: doS !== null ? doS * 1000 : null,
    zavaznost: a.zavaznost === 4 ? "vazne" : a.zavaznost === 3 ? "varovani" : "info",
    zdroj: "gtfsrt",
    ...texty(ctx, a.nadpis, a.popis),
    url: bezpecnyOdkazPid(a.url) ?? (UUID.test(id) ? `https://pid.cz/mimoradnost/?uuid=${id.toLowerCase()}` : null),
  };
}

export function zRss(ctx: Kontext, p: RssPolozka, vyluka: boolean): Interni {
  return {
    id: `rss-${p.guid}`,
    druh: vyluka ? "vyluka" : "mimoradnost",
    linky: seraditLinky(p.linky),
    zastavky: [],
    od: p.od !== null ? casNaPrahu(p.od) : null,
    do: p.do !== null ? casNaPrahu(p.do) : null,
    odMs: p.od !== null ? p.od * 1000 : null,
    doMs: p.do !== null ? p.do * 1000 : null,
    // RSS výluk: priorita 1 = nejvyšší.
    zavaznost: p.priorita === 1 ? "vazne" : p.priorita === 3 ? "info" : "varovani",
    zdroj: "rss",
    ...texty(ctx, p.nadpis, p.obsah),
    url: bezpecnyOdkazPid(p.odkaz),
  };
}

function aktivni(p: Interni, now: number): boolean {
  return (p.odMs === null || p.odMs <= now) && (p.doMs === null || p.doMs > now);
}
function planovana(p: Interni, now: number): boolean {
  return p.odMs !== null && p.odMs > now;
}

/** RSS mimořádnost je duplicitní ke GTFS-RT, když má stejné linky a začátek do 5 minut. */
function duplicitniRss(r: Interni, gtfsrt: Interni[]): boolean {
  const klic = r.linky.join(",");
  return gtfsrt.some((g) => g.linky.join(",") === klic && g.odMs !== null && r.odMs !== null && Math.abs(g.odMs - r.odMs) <= 5 * 60_000);
}

async function nacistHlavni(ctx: Kontext, druh: Dotaz["druh"]) {
  const now = ctx.now();
  const konec = druh === "current" ? new Date(now.getTime() + 60_000) : new Date(now.getTime() + HORIZONT_MS);
  const ttl = ctx.cacheS.disruptions * 1000;
  const [jis, info] = await Promise.allSettled([
    ctx.cache.ziskat(`jis:${druh}`, ttl, () => ctx.golemio.jisUdalosti(now, konec)),
    ctx.cache.ziskat(`infotexty:${druh !== "current"}`, ttl, () => ctx.golemio.infotexty(druh !== "current")),
  ]);
  return { jis, info };
}

async function nacistZalohu(ctx: Kontext) {
  const ttl = ctx.cacheS.disruptions * 1000;
  const [rt, rssM, rssV] = await Promise.allSettled([
    ctx.cache.ziskat("gtfsrt", ttl, async () => dekodovatAlerts(await ctx.golemio.alertsPb())),
    ctx.cache.ziskat("rss:m", ttl, async () => parsovatRss((await ctx.http.get(ctx.pid.rss_mimoradnosti)).telo)),
    ctx.cache.ziskat("rss:v", ttl, async () => parsovatRss((await ctx.http.get(ctx.pid.rss_vyluky)).telo)),
  ]);
  return { rt, rssM, rssV };
}

export async function ziskatMimoradnosti(ctx: Kontext, dotaz: Dotaz): Promise<Vysledek> {
  const zdroje: Record<Zdroj, StavZdroje> = { jis: "nepouzito", infotext: "nepouzito", gtfsrt: "nepouzito", rss: "nepouzito" };

  // Filtr zastávek: GTFS id a linky, které zastávkou projíždějí. Potřebuje seznam zastávek.
  let zastavkyIds: Set<string> | null = null;
  let linkyZastavek: Set<string> | null = null;
  // Seznam zastávek se načte vždy kvůli převodu route_id na označení linky; bez filtru zastávek nevadí, když selže.
  const pripraveno = await ctx.zastavky.pripravit().then(
    () => null,
    (e: unknown) => e,
  );
  if (dotaz.zastavky?.length) {
    if (pripraveno !== null) throw pripraveno;
    zastavkyIds = new Set();
    linkyZastavek = new Set();
    for (const [i, vstup] of dotaz.zastavky.entries()) {
      const r = ctx.zastavky.rozpoznat(vstup);
      if (!r) throw new DppError("nenalezeno", `Zastávka č. ${i + 1} ze seznamu stops nebyla nalezena. Zkus search_stops.`);
      for (const id of r.gtfsIds) zastavkyIds.add(id);
      for (const l of r.skupina?.linky ?? []) linkyZastavek.add(l.toUpperCase());
    }
  }
  const filtrLinek = dotaz.linky?.length
    ? new Set(dotaz.linky.map((l) => (/^L\d+$/i.test(l) ? ctx.zastavky.nazevLinky(l.toUpperCase()) : l).toUpperCase()))
    : null;

  let polozky: Interni[] = [];
  let zalozni = false;
  let posledniChyba: unknown = null;
  const chyby: Record<Zdroj, string | null> = { jis: null, infotext: null, gtfsrt: null, rss: null };
  const kod = (e: unknown) => bezpecnaChyba(e).kod;

  if (ctx.golemio.maKlic) {
    const { jis, info } = await nacistHlavni(ctx, dotaz.druh);
    if (jis.status === "fulfilled") {
      zdroje.jis = "ok";
      const videno = new Set<string>();
      for (const u of jis.value) {
        if (videno.has(u.id)) continue;
        videno.add(u.id);
        polozky.push(zJis(ctx, u));
      }
    } else {
      zdroje.jis = "chyba";
      chyby.jis = kod(jis.reason);
      posledniChyba = jis.reason;
    }
    if (info.status === "fulfilled") {
      zdroje.infotext = "ok";
      polozky.push(...info.value.map((i) => zInfotextu(ctx, i)));
    } else {
      zdroje.infotext = "chyba";
      chyby.infotext = kod(info.reason);
      posledniChyba ??= info.reason;
    }
  }

  if (!ctx.golemio.maKlic || zdroje.jis === "chyba") {
    zalozni = true;
    const { rt, rssM, rssV } = await nacistZalohu(ctx);
    const rtPolozky = rt.status === "fulfilled" ? rt.value.map((a) => zGtfsRt(ctx, a)) : [];
    zdroje.gtfsrt = rt.status === "fulfilled" ? "ok" : "chyba";
    if (rt.status === "rejected") {
      chyby.gtfsrt = kod(rt.reason);
      posledniChyba = rt.reason;
    }
    polozky.push(...rtPolozky);
    const rssOk = rssM.status === "fulfilled" || rssV.status === "fulfilled";
    zdroje.rss = rssOk ? "ok" : "chyba";
    if (rssM.status === "fulfilled") polozky.push(...rssM.value.map((p) => zRss(ctx, p, false)).filter((p) => !duplicitniRss(p, rtPolozky)));
    else {
      chyby.rss = kod(rssM.reason);
      posledniChyba = rssM.reason;
    }
    if (rssV.status === "fulfilled") polozky.push(...rssV.value.map((p) => zRss(ctx, p, true)));
    else {
      chyby.rss ??= kod(rssV.reason);
      posledniChyba = rssV.reason;
    }
  }

  if (!Object.values(zdroje).includes("ok")) {
    const c = bezpecnaChyba(posledniChyba);
    throw new DppError(c.kod === "interni" ? "neplatna_odpoved" : c.kod, `Žádný zdroj mimořádností není dostupný. ${c.zprava}`);
  }

  const now = ctx.now().getTime();
  polozky = polozky.filter((p) => (p.doMs === null || p.doMs > now) && (dotaz.druh === "all" || (dotaz.druh === "current" ? aktivni(p, now) : planovana(p, now))));

  const filtrovano: Polozka[] = [];
  for (const p of polozky) {
    let shoda: Polozka["shoda"] | null = "bez_filtru";
    if (filtrLinek || zastavkyIds) {
      shoda = null;
      if (zastavkyIds && p.zastavky.some((z) => zastavkyIds!.has(z.id))) shoda = "zastavka";
      else if (filtrLinek && p.linky.some((l) => filtrLinek.has(l.toUpperCase()))) shoda = "linka";
      else if (linkyZastavek && p.linky.some((l) => linkyZastavek!.has(l.toUpperCase()))) shoda = "linka";
    }
    if (shoda === null) continue;
    const { odMs: _o, doMs: _d, ...ven } = p;
    filtrovano.push({ ...ven, shoda });
  }
  filtrovano.sort((a, b) => PORADI[a.zavaznost] - PORADI[b.zavaznost] || (a.od ?? "9").localeCompare(b.od ?? "9") || a.id.localeCompare(b.id));

  return { mimoradnosti: filtrovano.slice(0, dotaz.limit), celkem: filtrovano.length, zdroje, chyby_zdroju: chyby, zalozni_rezim: zalozni };
}

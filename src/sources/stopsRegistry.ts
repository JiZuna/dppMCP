import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { DppError } from "../errors.js";
import type { HttpClient } from "../http/fetcher.js";
import { normalizovat, seraditLinky } from "../text.js";

/**
 * Seznam zastávek PID (https://data.pid.cz/stops/json/stops.json, ROPID, CC BY 4.0), bez klíče.
 * Stahuje se nejvýš jednou za platnost cache (výchozí den) s podmíněným dotazem (ETag), kopie leží v datové složce.
 * Když stažení selže, použije se starší kopie z disku.
 */

const LinkaSchema = z.object({
  id: z.number(),
  name: z.string().min(1).max(20),
  type: z.string().max(30),
  isNight: z.boolean().optional(),
  exitOnly: z.boolean().optional(),
});
const StopSchema = z.object({
  id: z.string(),
  platform: z.string().optional(),
  lat: z.number(),
  lon: z.number(),
  zone: z.string().optional(),
  gtfsIds: z.array(z.string()).default([]),
  lines: z.array(LinkaSchema).default([]),
});
const SkupinaSchema = z.object({
  name: z.string().min(1).max(200),
  uniqueName: z.string().max(200).optional(),
  municipality: z.string().max(200).optional(),
  node: z.number(),
  cis: z.number().optional(),
  avgLat: z.number(),
  avgLon: z.number(),
  stops: z.array(StopSchema),
});
const SouborSchema = z.object({ generatedAt: z.string().optional(), stopGroups: z.array(z.unknown()) });

export interface Skupina {
  nazev: string;
  obec: string | null;
  uzel: number;
  /** Číslo CIS (celostátní informační systém); přestupní tablo podle něj hledá vlaky */
  cis: number | null;
  lat: number;
  lon: number;
  gtfsIds: string[];
  linky: string[];
  pasma: string[];
  /** klíče pro hledání bez diakritiky */
  klice: string[];
}

export interface Rozpoznani {
  skupina: Skupina | null;
  gtfsIds: string[];
}

/** GTFS id zastávky PID, např. U957Z1P, U1072Z101P nebo s datem platnosti U957Z1P_20261201. */
export const GTFS_ID = /^U\d{1,5}(Z\d{1,4}[A-Z]?)?(_\d{1,8})?$/;

interface Meta {
  etag?: string;
  lastModified?: string;
  stazeno: number;
}

export class StopsRegistry {
  private skupiny: Skupina[] = [];
  private podleGtfs = new Map<string, Skupina>();
  private mapaLinek = new Map<string, string>();
  private generovano: string | null = null;
  private nactenoV = 0;
  private nacitani: Promise<void> | null = null;

  constructor(
    private readonly http: HttpClient,
    private readonly url: string,
    private readonly dataDir: string,
    private readonly ttlMs: number,
    private readonly maxBytes: number,
    private readonly now: () => number = Date.now,
  ) {}

  get datumDat(): string | null {
    return this.generovano;
  }

  /** Načte seznam, pokud chybí nebo je starší než platnost. Souběžná volání sdílejí jedno načtení. */
  async pripravit(): Promise<void> {
    if (this.skupiny.length > 0 && this.now() - this.nactenoV < this.ttlMs) return;
    this.nacitani ??= this.nacist().finally(() => {
      this.nacitani = null;
    });
    return this.nacitani;
  }

  private async nacist(): Promise<void> {
    const souborDat = join(this.dataDir, "stops.json");
    const souborMeta = join(this.dataDir, "stops.meta.json");
    let meta: Meta | null = null;
    try {
      meta = JSON.parse(await readFile(souborMeta, "utf8")) as Meta;
    } catch {
      meta = null;
    }
    const naDisku = async (): Promise<Buffer | null> => readFile(souborDat).catch(() => null);

    // Čerstvá kopie na disku (např. po restartu serveru): bez sítě.
    if (meta && this.now() - meta.stazeno < this.ttlMs) {
      const data = await naDisku();
      if (data && this.zpracovat(data)) {
        this.nactenoV = meta.stazeno;
        return;
      }
    }

    try {
      const res = await this.http.get(this.url, { maxBytes: this.maxBytes, etag: meta?.etag, lastModified: meta?.lastModified });
      let data: Buffer | null = res.nezmeneno ? await naDisku() : res.telo;
      if (!data) {
        // 304 bez kopie na disku: stáhnout znovu bez podmínky.
        data = (await this.http.get(this.url, { maxBytes: this.maxBytes })).telo;
      }
      if (!this.zpracovat(data)) throw new DppError("neplatna_odpoved", "Seznam zastávek má neočekávaný formát.");
      this.nactenoV = this.now();
      await mkdir(this.dataDir, { recursive: true });
      if (!res.nezmeneno) await zapsatAtomicky(souborDat, data);
      const novaMeta: Meta = {
        etag: res.hlavicky.get("etag") ?? meta?.etag,
        lastModified: res.hlavicky.get("last-modified") ?? meta?.lastModified,
        stazeno: this.nactenoV,
      };
      await zapsatAtomicky(souborMeta, Buffer.from(JSON.stringify(novaMeta)));
    } catch (e) {
      // Záloha: starší kopie z disku (nebo už načtená data v paměti).
      if (this.skupiny.length > 0) return;
      const data = await naDisku();
      if (data && this.zpracovat(data)) {
        this.nactenoV = this.now() - this.ttlMs + 15 * 60_000; // zkusit stáhnout znovu za 15 minut
        return;
      }
      throw e;
    }
  }

  /** Zpracuje JSON; vrací false, když nemá očekávaný tvar. Neplatné skupiny přeskočí. */
  zpracovat(data: Buffer): boolean {
    let surovy: unknown;
    try {
      surovy = JSON.parse(data.toString("utf8"));
    } catch {
      return false;
    }
    const soubor = SouborSchema.safeParse(surovy);
    if (!soubor.success) return false;

    const skupiny: Skupina[] = [];
    const podleGtfs = new Map<string, Skupina>();
    const nazevLinky = new Map<string, string>();
    for (const raw of soubor.data.stopGroups) {
      const g = SkupinaSchema.safeParse(raw);
      if (!g.success) continue;
      const s = g.data;
      const gtfsIds = s.stops.flatMap((x) => x.gtfsIds);
      const linky = s.stops.flatMap((x) => x.lines.map((l) => l.name));
      for (const st of s.stops) for (const l of st.lines) nazevLinky.set(`L${l.id}`, l.name);
      const nazev = s.uniqueName || s.name;
      const skupina: Skupina = {
        nazev,
        obec: s.municipality ?? null,
        uzel: s.node,
        cis: s.cis ?? null,
        lat: s.avgLat,
        lon: s.avgLon,
        gtfsIds,
        linky: seraditLinky(linky),
        pasma: [...new Set(s.stops.map((x) => x.zone).filter((z): z is string => !!z))].sort(),
        klice: [...new Set([normalizovat(s.name), normalizovat(nazev)])],
      };
      skupiny.push(skupina);
      for (const id of gtfsIds) podleGtfs.set(id, skupina);
    }
    if (skupiny.length === 0) return false;
    this.skupiny = skupiny;
    this.podleGtfs = podleGtfs;
    this.mapaLinek = nazevLinky;
    this.generovano = soubor.data.generatedAt ?? null;
    return true;
  }

  /** Hledání bez diakritiky: přesná shoda, začátek názvu, začátky slov, podřetězec. */
  hledat(dotaz: string, limit: number): Skupina[] {
    const q = normalizovat(dotaz);
    if (!q) return [];
    const slova = q.split(" ");
    const vysledky: { s: Skupina; skore: number }[] = [];
    for (const s of this.skupiny) {
      let skore = Infinity;
      for (const k of s.klice) {
        if (k === q) skore = Math.min(skore, 0);
        else if (k.startsWith(q)) skore = Math.min(skore, 1);
        else {
          const slovaKlice = k.split(" ");
          if (slova.every((w) => slovaKlice.some((x) => x.startsWith(w)))) skore = Math.min(skore, 2);
          else if (k.includes(q)) skore = Math.min(skore, 3);
        }
      }
      if (skore !== Infinity) vysledky.push({ s, skore });
    }
    vysledky.sort(
      (a, b) =>
        a.skore - b.skore ||
        Number(b.s.obec === "Praha") - Number(a.s.obec === "Praha") ||
        a.s.nazev.length - b.s.nazev.length ||
        a.s.nazev.localeCompare(b.s.nazev, "cs"),
    );
    return vysledky.slice(0, limit).map((v) => v.s);
  }

  /** Zastávka podle GTFS id (zastávky nebo uzlu) nebo názvu. Neznámé GTFS id projde dál bez skupiny. */
  rozpoznat(vstup: string): Rozpoznani | null {
    const v = vstup.trim();
    if (GTFS_ID.test(v)) {
      const skupina = this.podleGtfs.get(v) ?? null;
      if (skupina) return { skupina, gtfsIds: [v] };
      // Celý uzel (např. U957) = všechny zastávky uzlu.
      const uzel = /^U(\d+)$/.exec(v);
      if (uzel) {
        const s = this.skupiny.find((x) => x.uzel === Number(uzel[1]));
        if (s) return { skupina: s, gtfsIds: s.gtfsIds };
      }
      return { skupina: null, gtfsIds: [v] };
    }
    const [nejlepsi] = this.hledat(v, 1);
    return nejlepsi ? { skupina: nejlepsi, gtfsIds: nejlepsi.gtfsIds } : null;
  }

  skupinaPodleGtfs(id: string): Skupina | null {
    return this.podleGtfs.get(id) ?? this.podleGtfs.get(id.replace(/_\d+$/, "")) ?? null;
  }

  /** GTFS route_id (např. L992) na označení linky (B); neznámé L<číslo> na číslo. */
  nazevLinky(routeId: string): string {
    const n = this.mapaLinek.get(routeId);
    if (n) return n;
    const m = /^L(\d+)$/.exec(routeId);
    return m ? m[1]! : routeId;
  }

  get pocet(): number {
    return this.skupiny.length;
  }
}

async function zapsatAtomicky(cesta: string, data: Buffer): Promise<void> {
  const tmp = `${cesta}.${process.pid}.tmp`;
  await writeFile(tmp, data);
  await rename(tmp, cesta);
}

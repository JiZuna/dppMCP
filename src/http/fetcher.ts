import { open, rename, rm } from "node:fs/promises";
import { DppError } from "../errors.js";
import type { RateLimiter } from "./rateLimiter.js";

export interface HttpOdpoved {
  status: number;
  hlavicky: Headers;
  telo: Buffer;
  /** 304 Not Modified při podmíněném dotazu. */
  nezmeneno: boolean;
}

export interface HttpVolby {
  /** Povolené hosty (přesná shoda). Produkční kód předává POVOLENE_DOMENY. */
  povoleneDomeny: ReadonlySet<string>;
  timeoutMs: number;
  maxBytes: number;
  /** Omezovač počtu dotazů podle hostu (jen Golemio). */
  omezovac?: (host: string) => RateLimiter | undefined;
  /** Jen pro testy: povolí http:// na 127.0.0.1 (lokální testovací server). */
  povolitLokalniHttp?: boolean;
  fetchImpl?: typeof fetch;
}

export interface DotazVolby {
  hlavicky?: Record<string, string>;
  maxBytes?: number;
  /** Jiný časový limit pro tento dotaz (např. stažení GTFS). */
  timeoutMs?: number;
  etag?: string;
  lastModified?: string;
}

const USER_AGENT = "dpp-mcp/0.1.0";

/**
 * HTTP klient s pojistkami pro každého uživatele serveru:
 * jen povolené domény a https, žádné přesměrování, časový limit na celý dotaz včetně těla,
 * limit velikosti odpovědi, omezení počtu dotazů. Chybové zprávy obsahují jen host a stavový kód.
 */
export class HttpClient {
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly volby: HttpVolby) {
    this.fetchImpl = volby.fetchImpl ?? fetch;
  }

  private overAdresu(url: string): URL {
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      throw new DppError("domena", "Neplatná adresa.");
    }
    const lokalni = this.volby.povolitLokalniHttp === true && u.protocol === "http:" && u.hostname === "127.0.0.1";
    if (u.protocol !== "https:" && !lokalni) throw new DppError("domena", "Povolené je jen https.");
    if (!this.volby.povoleneDomeny.has(u.hostname)) throw new DppError("domena", `Host ${u.hostname} není na seznamu povolených.`);
    if (u.username || u.password) throw new DppError("domena", "Adresa nesmí obsahovat přihlášení.");
    return u;
  }

  async get(url: string, dotaz: DotazVolby = {}): Promise<HttpOdpoved> {
    const { res, host, maxBytes } = await this.pozadavek(url, dotaz);
    if (res.status === 304) return { status: 304, hlavicky: res.headers, telo: Buffer.alloc(0), nezmeneno: true };
    try {
      const telo = await prectiSLimitem(res, maxBytes, host);
      return { status: res.status, hlavicky: res.headers, telo, nezmeneno: false };
    } catch (e) {
      throw prevedChybu(e, host);
    }
  }

  /**
   * Stáhne odpověď proudově do souboru (dočasný soubor, pak přejmenování). Při chybě zůstane původní soubor.
   * Vrací hlavičky pro podmíněný dotaz příště; při 304 se soubor nemění.
   */
  async stahnoutDoSouboru(url: string, cil: string, dotaz: DotazVolby = {}): Promise<{ nezmeneno: boolean; etag: string | null; lastModified: string | null; velikost: number }> {
    const { res, host, maxBytes } = await this.pozadavek(url, dotaz);
    const etag = res.headers.get("etag");
    const lastModified = res.headers.get("last-modified");
    if (res.status === 304) return { nezmeneno: true, etag, lastModified, velikost: 0 };
    const tmp = `${cil}.${process.pid}.stahovani`;
    let celkem = 0;
    try {
      const fh = await open(tmp, "w");
      try {
        if (res.body) {
          const reader = res.body.getReader();
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            celkem += value.byteLength;
            if (celkem > maxBytes) {
              await reader.cancel().catch(() => undefined);
              throw new DppError("prilis_velke", `Odpověď z ${host} je větší než povolený limit.`);
            }
            await fh.write(value);
          }
        }
      } finally {
        await fh.close();
      }
      await rename(tmp, cil);
    } catch (e) {
      await rm(tmp, { force: true }).catch(() => undefined);
      throw prevedChybu(e, host);
    }
    return { nezmeneno: false, etag, lastModified, velikost: celkem };
  }

  /** Společná část: kontrola adresy, omezovač, dotaz, kontrola stavu a délky. Při 304 vrací odpověď bez těla. */
  private async pozadavek(url: string, dotaz: DotazVolby): Promise<{ res: Response; host: string; maxBytes: number }> {
    const u = this.overAdresu(url);
    const host = u.hostname;
    const maxBytes = dotaz.maxBytes ?? this.volby.maxBytes;
    const omezovac = this.volby.omezovac?.(host);
    if (omezovac) await omezovac.ziskat(this.volby.timeoutMs);

    const hlavicky: Record<string, string> = { "User-Agent": USER_AGENT, ...dotaz.hlavicky };
    if (dotaz.etag) hlavicky["If-None-Match"] = dotaz.etag;
    if (dotaz.lastModified) hlavicky["If-Modified-Since"] = dotaz.lastModified;

    const signal = AbortSignal.timeout(dotaz.timeoutMs ?? this.volby.timeoutMs);
    let res: Response;
    try {
      res = await this.fetchImpl(u, { headers: hlavicky, redirect: "manual", signal });
    } catch (e) {
      throw prevedChybu(e, host);
    }

    if (res.status === 304) {
      await zahodTelo(res);
      return { res, host, maxBytes };
    }
    if (res.status >= 300 && res.status < 400) {
      await zahodTelo(res);
      throw new DppError("presmerovani", `Přesměrování z ${host} odmítnuto.`);
    }
    if (res.status === 429) {
      await zahodTelo(res);
      omezovac?.blokovat(retryAfterMs(res.headers.get("retry-after")));
      throw new DppError("limit_dotazu", `Server ${host} hlásí příliš mnoho dotazů (429), zkus to za chvíli.`);
    }
    if (res.status === 401 || res.status === 403) {
      await zahodTelo(res);
      throw new DppError("neplatny_klic", `Server ${host} odmítl přístup (${res.status}): chybí nebo je neplatný klíč.`);
    }
    if (res.status === 404) {
      await zahodTelo(res);
      throw new DppError("nenalezeno", `Server ${host} vrátil 404.`);
    }
    if (res.status < 200 || res.status >= 300) {
      await zahodTelo(res);
      throw new DppError("http", `Server ${host} vrátil chybu ${res.status}.`);
    }

    const delka = Number(res.headers.get("content-length"));
    if (Number.isFinite(delka) && delka > maxBytes) {
      await zahodTelo(res);
      throw new DppError("prilis_velke", `Odpověď z ${host} je větší než povolený limit.`);
    }
    return { res, host, maxBytes };
  }
}

async function zahodTelo(res: Response): Promise<void> {
  try {
    await res.body?.cancel();
  } catch {
    /* tělo nás nezajímá */
  }
}

async function prectiSLimitem(res: Response, maxBytes: number, host: string): Promise<Buffer> {
  if (!res.body) return Buffer.alloc(0);
  const reader = res.body.getReader();
  const casti: Uint8Array[] = [];
  let celkem = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    celkem += value.byteLength;
    if (celkem > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new DppError("prilis_velke", `Odpověď z ${host} je větší než povolený limit.`);
    }
    casti.push(value);
  }
  return Buffer.concat(casti);
}

function prevedChybu(e: unknown, host: string): DppError {
  if (e instanceof DppError) return e;
  const jmeno = (e as { name?: string } | null)?.name;
  if (jmeno === "TimeoutError" || jmeno === "AbortError") return new DppError("timeout", `Server ${host} neodpověděl v časovém limitu.`);
  return new DppError("sit", `Spojení se serverem ${host} selhalo.`);
}

/** Retry-After v sekundách nebo jako datum; rozumné meze 1 s až 5 min, výchozí 8 s. */
export function retryAfterMs(hodnota: string | null, now: number = Date.now()): number {
  if (!hodnota) return 8000;
  const s = Number(hodnota);
  let ms = Number.isFinite(s) ? s * 1000 : Date.parse(hodnota) - now;
  if (!Number.isFinite(ms)) ms = 8000;
  return Math.min(Math.max(ms, 1000), 300_000);
}

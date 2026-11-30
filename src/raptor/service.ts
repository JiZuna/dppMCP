import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { deserialize, serialize } from "node:v8";
import { DppError } from "../errors.js";
import type { HttpClient } from "../http/fetcher.js";
import { sestavitJizdniRad, type VolbyPesky } from "./build.js";
import { VERZE_FORMATU, type JizdniRad } from "./model.js";
import { Router } from "./router.js";

/**
 * Správa jízdního řádu: stažení GTFS PID (podmíněně, nejvýš jednou za `kontrolaMs`), sestavení dne
 * a jeho uložení do datové složky (tt-<datum>-<otisk>.bin). V paměti nejvýš dva dny.
 * Když stažení selže, použije se starší zip z disku.
 */

export interface VolbySluzby {
  url: string;
  dataDir: string;
  kontrolaMs: number;
  maxBytes: number;
  timeoutMs: number;
  pesky: VolbyPesky;
  now?: () => number;
  log?: (zprava: string) => void;
}

interface MetaZipu {
  etag?: string | null;
  lastModified?: string | null;
  kontrola: number;
}

export interface PripravenyDen {
  jr: JizdniRad;
  router: Router;
}

export class SluzbaJizdnihoRadu {
  private readonly dny = new Map<string, Promise<PripravenyDen>>();
  private zipPromise: Promise<{ cesta: string; otisk: string }> | null = null;
  private readonly now: () => number;
  private readonly log: (z: string) => void;

  constructor(
    private readonly http: HttpClient,
    private readonly v: VolbySluzby,
  ) {
    this.now = v.now ?? Date.now;
    this.log = v.log ?? ((z) => process.stderr.write(`[dpp] ${z}\n`));
  }

  private get slozka(): string {
    return join(this.v.dataDir, "gtfs");
  }

  /** Zip GTFS na disku; podle potřeby ho podmíněně stáhne. Souběžná volání sdílejí jedno stažení. */
  async zip(): Promise<{ cesta: string; otisk: string }> {
    this.zipPromise ??= this.zajistitZip().finally(() => {
      this.zipPromise = null;
    });
    return this.zipPromise;
  }

  private async zajistitZip(): Promise<{ cesta: string; otisk: string }> {
    await mkdir(this.slozka, { recursive: true });
    const cesta = join(this.slozka, "PID_GTFS.zip");
    const cestaMeta = join(this.slozka, "PID_GTFS.meta.json");
    let meta: MetaZipu | null = null;
    try {
      meta = JSON.parse(await readFile(cestaMeta, "utf8")) as MetaZipu;
    } catch {
      meta = null;
    }
    const existuje = await stat(cesta).then(
      (s) => s.size > 0,
      () => false,
    );
    if (!existuje || !meta || this.now() - meta.kontrola >= this.v.kontrolaMs) {
      try {
        const r = await this.http.stahnoutDoSouboru(this.v.url, cesta, {
          maxBytes: this.v.maxBytes,
          timeoutMs: this.v.timeoutMs,
          etag: existuje ? (meta?.etag ?? undefined) : undefined,
          lastModified: existuje ? (meta?.lastModified ?? undefined) : undefined,
        });
        meta = {
          etag: r.nezmeneno ? meta?.etag : r.etag,
          lastModified: r.nezmeneno ? meta?.lastModified : r.lastModified,
          kontrola: this.now(),
        };
        await writeFile(cestaMeta, JSON.stringify(meta));
        if (!r.nezmeneno) this.log(`GTFS PID staženo (${Math.round(r.velikost / 1e6)} MB).`);
      } catch (e) {
        if (!existuje) throw e;
        this.log("GTFS PID: stažení selhalo, použije se uložená verze.");
      }
    }
    const s = await stat(cesta);
    const otisk = createHash("sha256")
      .update(`${meta?.etag ?? ""}|${meta?.lastModified ?? ""}|${s.size}|${s.mtimeMs}`)
      .digest("hex")
      .slice(0, 12);
    return { cesta, otisk };
  }

  /** Připravený den (z paměti, z disku, nebo nově sestavený). */
  async den(datum: string): Promise<PripravenyDen> {
    const { cesta, otisk } = await this.zip();
    const klic = `${datum}-${otisk}`;
    let p = this.dny.get(klic);
    if (!p) {
      p = this.nacistDen(cesta, datum, otisk);
      this.dny.set(klic, p);
      p.catch(() => this.dny.delete(klic));
      while (this.dny.size > 2) {
        const nejstarsi = this.dny.keys().next().value;
        if (nejstarsi === undefined) break;
        this.dny.delete(nejstarsi);
      }
    }
    return p;
  }

  private async nacistDen(zip: string, datum: string, otisk: string): Promise<PripravenyDen> {
    const soubor = join(this.slozka, `tt-${datum}-${otisk}-v${VERZE_FORMATU}.bin`);
    try {
      const jr = deserialize(await readFile(soubor)) as JizdniRad;
      if (jr.verzeFormatu === VERZE_FORMATU && jr.datum === datum) return { jr, router: new Router(jr) };
    } catch {
      /* není nebo je neplatný: sestaví se znovu */
    }
    const t0 = this.now();
    const jr = await sestavitJizdniRad(zip, datum, otisk, this.v.pesky);
    if (jr.vzorLinka.length === 0) {
      throw new DppError("nenalezeno", "Pro toto datum nejsou v jízdním řádu PID žádné spoje (mimo platnost dat?).");
    }
    this.log(`Jízdní řád ${datum} sestaven za ${((this.now() - t0) / 1000).toFixed(1)} s.`);
    const tmp = `${soubor}.${process.pid}.tmp`;
    await writeFile(tmp, serialize(jr));
    await rename(tmp, soubor);
    await this.uklidit(otisk);
    return { jr, router: new Router(jr) };
  }

  /** Smaže uložené dny ze starších verzí dat a dny starší než včerejšek. */
  private async uklidit(otisk: string): Promise<void> {
    const vcera = new Date(this.now() - 86400_000).toISOString().slice(0, 10).replace(/-/g, "");
    for (const f of await readdir(this.slozka).catch(() => [] as string[])) {
      const m = /^tt-(\d{8})-([0-9a-f]+)-v\d+\.bin$/.exec(f);
      if (m && (m[2] !== otisk || m[1]! < vcera)) await rm(join(this.slozka, f), { force: true }).catch(() => undefined);
    }
  }

  /** Na pozadí připraví den (při startu serveru), chyby jen zaloguje. */
  zahrat(datum: string): void {
    this.den(datum).catch(() => this.log("Příprava jízdního řádu na pozadí selhala, zkusí se při prvním dotazu."));
  }
}

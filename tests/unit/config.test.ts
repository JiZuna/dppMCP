import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspect } from "node:util";
import { KOREN_BALICKU, loadConfig, POVOLENE_DOMENY } from "../../src/config";
import { DppError } from "../../src/errors";

const PROD = "prod-klic-111";
const TEST = "test-klic-222";

function upravenaKonfigurace(uprava: (c: Record<string, any>) => void): string {
  const c = JSON.parse(readFileSync(join(KOREN_BALICKU, "config", "dpp.json"), "utf8"));
  uprava(c);
  const p = join(mkdtempSync(join(tmpdir(), "dppcfg-")), "dpp.json");
  writeFileSync(p, JSON.stringify(c));
  return p;
}

function chybaKonfigurace(fn: () => unknown): DppError {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(DppError);
    expect((e as DppError).kod).toBe("konfigurace");
    return e as DppError;
  }
  throw new Error("čekala se chyba konfigurace");
}

describe("loadConfig", () => {
  test("výchozí prostředí je produkce s klíčem GOLEMIO_API_KEY", () => {
    const c = loadConfig({ GOLEMIO_API_KEY: PROD, GOLEMIO_API_KEY_TEST: TEST });
    expect(c.prostredi).toBe("production");
    expect(c.golemioBaseUrl).toBe("https://api.golemio.cz");
    expect(c.golemioKey?.value()).toBe(PROD);
  });

  test("DPP_ENV=test: rabin a GOLEMIO_API_KEY_TEST, produkční klíč se nepoužije", () => {
    const c = loadConfig({ DPP_ENV: "test", GOLEMIO_API_KEY: PROD, GOLEMIO_API_KEY_TEST: TEST });
    expect(c.golemioBaseUrl).toBe("https://rabin.golemio.cz");
    expect(c.golemioKey?.value()).toBe(TEST);
  });

  test("v režimu test bez testovacího klíče žádný klíč (ani produkční)", () => {
    const c = loadConfig({ DPP_ENV: "test", GOLEMIO_API_KEY: PROD });
    expect(c.golemioKey).toBeUndefined();
  });

  test("klíč s mezerami se ořízne, prázdný = chybí", () => {
    expect(loadConfig({ GOLEMIO_API_KEY: `  ${PROD}  ` }).golemioKey?.value()).toBe(PROD);
    expect(loadConfig({ GOLEMIO_API_KEY: "   " }).golemioKey).toBeUndefined();
  });

  test("klíč se neobjeví v JSON, String ani util.inspect", () => {
    const c = loadConfig({ GOLEMIO_API_KEY: PROD });
    expect(JSON.stringify(c)).not.toContain(PROD);
    expect(inspect(c, { depth: 10 })).not.toContain(PROD);
    expect(String(c.golemioKey)).toBe("***");
  });

  test("neplatné DPP_ENV", () => {
    chybaKonfigurace(() => loadConfig({ DPP_ENV: "staging" }));
  });

  test("RSS adresy mají vždy koncové lomítko (jinak 301)", () => {
    const c = loadConfig({});
    expect(c.pid.rss_mimoradnosti).toBe("https://pid.cz/feed/rss-mimoradnosti/");
    expect(c.pid.rss_vyluky).toBe("https://pid.cz/feed/rss-vyluky/");
  });

  test("cizí doména v konfiguraci = start selže", () => {
    const p = upravenaKonfigurace((c) => (c.pid.stops_json = "https://evil.example/stops.json"));
    expect(chybaKonfigurace(() => loadConfig({ DPP_CONFIG: p })).message).toContain("evil.example");
  });

  test("produkce nesmí mířit na testovací host a naopak", () => {
    const p1 = upravenaKonfigurace((c) => (c.golemio.production = "https://rabin.golemio.cz"));
    chybaKonfigurace(() => loadConfig({ DPP_CONFIG: p1 }));
    const p2 = upravenaKonfigurace((c) => (c.golemio.test = "https://api.golemio.cz"));
    chybaKonfigurace(() => loadConfig({ DPP_CONFIG: p2, DPP_ENV: "test" }));
  });

  test("http:// a parametry v adrese odmítnuty", () => {
    chybaKonfigurace(() => loadConfig({ DPP_CONFIG: upravenaKonfigurace((c) => (c.golemio.production = "http://api.golemio.cz")) }));
    chybaKonfigurace(() => loadConfig({ DPP_CONFIG: upravenaKonfigurace((c) => (c.pid.stops_json = "https://data.pid.cz/stops.json?x=1")) }));
  });

  test("neznámý klíč v konfiguraci odmítnut (překlep se neztratí)", () => {
    chybaKonfigurace(() => loadConfig({ DPP_CONFIG: upravenaKonfigurace((c) => (c.http.timout_ms = 5)) }));
  });

  test("DPP_DATA_DIR přebije konfiguraci", () => {
    expect(loadConfig({ DPP_DATA_DIR: "/tmp/dpp" }).dataDir).toBe("/tmp/dpp");
  });

  test("povolené domény jsou jen ty ověřené ve fázi A", () => {
    expect([...POVOLENE_DOMENY].sort()).toEqual(["api.golemio.cz", "data.pid.cz", "pid.cz", "rabin.golemio.cz"]);
  });
});

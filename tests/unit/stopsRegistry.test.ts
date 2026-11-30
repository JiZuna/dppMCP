import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HttpClient } from "../../src/http/fetcher";
import { StopsRegistry } from "../../src/sources/stopsRegistry";
import { fixture, ReplayServer } from "../helpers/replayServer";

const server = new ReplayServer();
let stav: "ok" | "chyba" = "ok";

beforeAll(async () => {
  server.nastavit("/stops.json", (q, r) => {
    if (stav === "chyba") {
      r.writeHead(503);
      r.end();
      return;
    }
    if (q.headers["if-none-match"] === '"v1"') {
      r.writeHead(304);
      r.end();
      return;
    }
    r.writeHead(200, { etag: '"v1"', "content-type": "application/json" });
    r.end(fixture("pid/stops.json"));
  });
  await server.start();
});
afterAll(() => server.stop());
beforeEach(() => {
  stav = "ok";
  server.zaznamy.length = 0;
});

const http = new HttpClient({ povoleneDomeny: new Set(["127.0.0.1"]), povolitLokalniHttp: true, timeoutMs: 3000, maxBytes: 1000 });

function registr(dataDir = mkdtempSync(join(tmpdir(), "dppst-")), now: () => number = Date.now): StopsRegistry {
  return new StopsRegistry(http, `${server.base}/stops.json`, dataDir, 86400_000, 40_000_000, now);
}

describe("StopsRegistry", () => {
  test("hledání bez diakritiky: přesná shoda první", async () => {
    const r = registr();
    await r.pripravit();
    expect(r.hledat("radlicka", 5)[0]?.nazev).toBe("Radlická");
    expect(r.hledat("MUSTEK", 5)[0]?.nazev).toBe("Můstek");
    expect(r.hledat("poliklinika barr", 5)[0]?.nazev).toBe("Poliklinika Barrandov");
    expect(r.hledat("karlovo nam", 5)[0]?.nazev).toBe("Karlovo náměstí");
  });

  test("začátky slov v libovolném pořadí", async () => {
    const r = registr();
    await r.pripravit();
    expect(r.hledat("barrandov polik", 5).map((s) => s.nazev)).toContain("Poliklinika Barrandov");
  });

  test("skupina má GTFS id, linky a pásmo", async () => {
    const r = registr();
    await r.pripravit();
    const s = r.hledat("Radlická", 1)[0]!;
    expect(s.gtfsIds).toEqual(expect.arrayContaining(["U957Z1P", "U957Z3P"]));
    expect(s.linky).toEqual(expect.arrayContaining(["4", "153", "B"]));
    expect(s.pasma).toContain("P");
  });

  test("rozpoznání GTFS id zastávky, uzlu i neznámého id", async () => {
    const r = registr();
    await r.pripravit();
    expect(r.rozpoznat("U957Z3P")).toMatchObject({ gtfsIds: ["U957Z3P"], skupina: { nazev: "Radlická" } });
    expect(r.rozpoznat("U957")?.gtfsIds.length).toBeGreaterThan(2);
    expect(r.rozpoznat("U99999Z1P")).toEqual({ skupina: null, gtfsIds: ["U99999Z1P"] });
    expect(r.rozpoznat("neexistujici zastavka xyz")).toBeNull();
  });

  test("route_id na označení linky (metro z číselníku)", async () => {
    const r = registr();
    await r.pripravit();
    expect(r.nazevLinky("L992")).toBe("B");
    expect(r.nazevLinky("L4")).toBe("4");
    expect(r.nazevLinky("L77777")).toBe("77777");
  });

  test("kopie na disku: druhé spuštění bez sítě, pak podmíněný dotaz (304)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "dppst-"));
    await registr(dir).pripravit();
    expect(existsSync(join(dir, "stops.json"))).toBe(true);
    expect(server.zaznamy).toHaveLength(1);

    await registr(dir).pripravit(); // čerstvá kopie: žádný dotaz
    expect(server.zaznamy).toHaveLength(1);

    const pozdeji = () => Date.now() + 2 * 86400_000;
    const r3 = registr(dir, pozdeji);
    await r3.pripravit(); // stará kopie: dotaz s If-None-Match, 304
    expect(server.zaznamy).toHaveLength(2);
    expect(server.zaznamy[1]!.hlavicky["if-none-match"]).toBe('"v1"');
    expect(r3.pocet).toBeGreaterThan(0);
  });

  test("výpadek zdroje: použije se starší kopie z disku", async () => {
    const dir = mkdtempSync(join(tmpdir(), "dppst-"));
    await registr(dir).pripravit();
    stav = "chyba";
    const r = registr(dir, () => Date.now() + 3 * 86400_000);
    await r.pripravit();
    expect(r.hledat("radlicka", 1)[0]?.nazev).toBe("Radlická");
  });

  test("výpadek bez kopie = chyba", async () => {
    stav = "chyba";
    await expect(registr().pripravit()).rejects.toMatchObject({ kod: "http" });
  });

  test("neplatný soubor zastávek = chyba, neplatné skupiny se přeskočí", () => {
    const r = registr();
    expect(r.zpracovat(Buffer.from("nesmysl"))).toBe(false);
    expect(r.zpracovat(Buffer.from('{"stopGroups":[]}'))).toBe(false);
    const data = JSON.parse(readFileSync(join(__dirname, "..", "fixtures", "pid", "stops.json"), "utf8"));
    data.stopGroups.push({ name: 123 }, null);
    expect(r.zpracovat(Buffer.from(JSON.stringify(data)))).toBe(true);
    expect(r.pocet).toBe(data.stopGroups.length - 2);
  });

  test("souběžná volání stáhnou seznam jen jednou", async () => {
    const r = registr();
    await Promise.all([r.pripravit(), r.pripravit(), r.pripravit()]);
    expect(server.zaznamy).toHaveLength(1);
  });

  test("zastaralý soubor meta na disku nevadí", async () => {
    const dir = mkdtempSync(join(tmpdir(), "dppst-"));
    writeFileSync(join(dir, "stops.meta.json"), "{rozbite");
    await registr(dir).pripravit();
    expect(server.zaznamy).toHaveLength(1);
  });
});

import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { VYCHOZI_PESKY } from "../../src/raptor/build";
import { SluzbaJizdnihoRadu } from "../../src/raptor/service";
import { planJourney } from "../../src/tools/planJourney";
import { json, testKontext, type TestKontext } from "../helpers/kontext";
import { protobuf, TRIP_UPDATES, zivySpoj } from "../helpers/zive";

let t: TestKontext;
afterEach(() => t.server.stop());

const spustit = (args: Record<string, unknown>) => planJourney.spustit(planJourney.vstup.parse(args), t.ctx);
const UTERY_1730 = "2026-12-01T17:30:00+01:00";
const stazeni = () => t.server.zaznamy.filter((z) => z.cesta === "/pid/PID_GTFS.zip");
const linkyJizd = (s: { useky: { typ: string; linka?: string }[] }) => s.useky.flatMap((u) => (u.typ === "jizda" ? [u.linka!] : []));

describe("plan_journey", () => {
  test("Radlická → Poliklinika Barrandov: varianty, úseky, časy v Praze, bez realtime", async () => {
    t = await testKontext();
    const out = await spustit({ from: "radlicka", to: "Poliklinika Barrandov", depart_at: UTERY_1730 });
    expect(planJourney.vystup.parse(out)).toBeTruthy();
    expect(out.realtime).toBe(false);
    expect(out.datum_jizdniho_radu).toBe("20261201");
    expect(out.verze_dat).toMatch(/^20261130-20261213\//);
    expect(out.z.nazev).toBe("Radlická");
    expect(out.spojeni.length).toBe(3);
    const s = out.spojeni[0]!;
    expect(linkyJizd(s)[0]).toBe("B");
    expect(s.prestupu).toBe(1);
    expect(s.odjezd >= "2026-12-01T17:30:00+01:00").toBe(true);
    expect(s.odjezd).toMatch(/\+01:00$/);
    const pesky = s.useky.find((u) => u.typ === "pesky");
    expect(pesky).toMatchObject({ typ: "pesky", z: { nazev: "Smíchovské nádraží" }, do: { nazev: "Smíchovské nádraží" } });
    // varianty seřazené podle odjezdu
    const odjezdy = out.spojeni.map((x) => x.odjezd);
    expect(odjezdy).toEqual([...odjezdy].sort());
  });

  test("avoid_lines: B (i jako route_id L992) se nepoužije", async () => {
    t = await testKontext();
    for (const avoid of [["B"], ["l992"]]) {
      const out = await spustit({ from: "Radlická", to: "Poliklinika Barrandov", depart_at: UTERY_1730, avoid_lines: avoid });
      expect(out.vyloucene_linky).toEqual(["B"]);
      expect(out.spojeni.length).toBeGreaterThan(0);
      for (const s of out.spojeni) expect(linkyJizd(s)).not.toContain("B");
      expect(linkyJizd(out.spojeni[0]!)).toEqual(["4", "12"]);
    }
  });

  test("scénář cesty: z Karlova náměstí bez tramvají 4, 5, 12, 15 jede 21", async () => {
    t = await testKontext();
    const out = await spustit({ from: "Karlovo náměstí", to: "Poliklinika Barrandov", depart_at: UTERY_1730, avoid_lines: ["4", "5", "12", "15"], max_results: 1 });
    expect(out.spojeni).toHaveLength(1);
    expect(linkyJizd(out.spojeni[0]!)).toEqual(["21"]);
    expect(out.spojeni[0]!.prestupu).toBe(0);
  });

  test("avoid_stops: Smíchovské nádraží se nepoužije, výchozí a cílová zastávka se vyloučit nedají", async () => {
    t = await testKontext();
    const out = await spustit({ from: "Radlická", to: "Poliklinika Barrandov", depart_at: UTERY_1730, avoid_stops: ["Smíchovské nádraží", "Radlická"] });
    expect(out.spojeni.length).toBeGreaterThan(0);
    for (const s of out.spojeni) for (const u of s.useky) {
      expect(u.z.nazev).not.toBe("Smíchovské nádraží");
      expect(u.do.nazev).not.toBe("Smíchovské nádraží");
    }
    expect(out.vyloucene_zastavky.some((id) => out.z.gtfs_ids.includes(id))).toBe(false);
  });

  test("žádné spojení = prázdný seznam, ne chyba", async () => {
    t = await testKontext();
    const out = await spustit({ from: "Radlická", to: "Poliklinika Barrandov", depart_at: UTERY_1730, avoid_lines: ["B", "4", "5", "12", "15", "21", "130"] });
    expect(out.spojeni).toEqual([]);
  });

  test("max_transfers 0: jen přímé spoje", async () => {
    t = await testKontext();
    const out = await spustit({ from: "Karlovo náměstí", to: "Poliklinika Barrandov", depart_at: UTERY_1730, max_transfers: 0 });
    for (const s of out.spojeni) expect(s.prestupu).toBe(0);
    expect(out.spojeni.length).toBeGreaterThan(0);
  });

  test("datum mimo platnost dat = nenalezeno", async () => {
    t = await testKontext();
    await expect(spustit({ from: "Radlická", to: "Anděl", depart_at: "2027-01-15T08:00:00+01:00" })).rejects.toMatchObject({ kod: "nenalezeno" });
  });

  test("neznámá zastávka = nenalezeno", async () => {
    t = await testKontext();
    await expect(spustit({ from: "Neexistující Xyz", to: "Anděl", depart_at: UTERY_1730 })).rejects.toMatchObject({ kod: "nenalezeno" });
  });

  test("výstup neobsahuje volný text: jen názvy zastávek, linek a cílů z jízdního řádu", async () => {
    t = await testKontext();
    const out = await spustit({ from: "Radlická", to: "Poliklinika Barrandov", depart_at: UTERY_1730 });
    const klice = new Set<string>();
    const projit = (o: unknown) => {
      if (Array.isArray(o)) o.forEach(projit);
      else if (o && typeof o === "object") for (const [k, v] of Object.entries(o)) (klice.add(k), projit(v));
    };
    projit(out);
    const povolene = ["z", "do", "nazev", "gtfs_ids", "spojeni", "odjezd", "prijezd", "doba_min", "prestupu", "useky", "typ", "linka", "typ_vozidla", "cil", "id", "zastavek", "minut", "vyloucene_linky", "vyloucene_zastavky", "datum_jizdniho_radu", "verze_dat", "realtime"];
    povolene.push("trip_id", "prijezd_odhad", "odjezd_odhad", "zpozdeni_odjezd_s", "zpozdeni_prijezd_s", "zruseno", "ohrozene_prestupy", "zastavka", "rezerva_s");
    for (const k of klice) expect(povolene).toContain(k);
  });

  test("vstup: meze a neplatný čas", () => {
    expect(planJourney.vstup.safeParse({ from: "a", to: "b", max_transfers: 6 }).success).toBe(false);
    expect(planJourney.vstup.safeParse({ from: "a", to: "b", max_results: 6 }).success).toBe(false);
    expect(planJourney.vstup.safeParse({ from: "a", to: "b", depart_at: "zítra" }).success).toBe(false);
    expect(planJourney.vstup.safeParse({ from: "a", to: "b", depart_at: "2026-12-01T17:30:00" }).success).toBe(false); // bez posunu
  });
});

describe("služba jízdního řádu", () => {
  test("stáhne GTFS jednou, další dotaz bez sítě, den uložený na disk", async () => {
    t = await testKontext();
    await spustit({ from: "Radlická", to: "Anděl", depart_at: UTERY_1730 });
    await spustit({ from: "Karlovo náměstí", to: "Anděl", depart_at: UTERY_1730 });
    expect(stazeni()).toHaveLength(1);
    const soubory = readdirSync(join(t.dataDir, "gtfs"));
    expect(soubory).toContain("PID_GTFS.zip");
    expect(soubory.some((f) => /^tt-20261201-[0-9a-f]{12}-v1\.bin$/.test(f))).toBe(true);
  });

  test("nová instance (restart serveru) načte den z disku a nestahuje", async () => {
    t = await testKontext();
    await spustit({ from: "Radlická", to: "Anděl", depart_at: UTERY_1730 });
    const zpravy: string[] = [];
    const druha = new SluzbaJizdnihoRadu(t.ctx.http, {
      url: t.ctx.pid.gtfs_zip,
      dataDir: t.dataDir,
      kontrolaMs: 6 * 3600_000,
      maxBytes: 50_000_000,
      timeoutMs: 10_000,
      pesky: VYCHOZI_PESKY,
      now: () => t.ctx.now().getTime() + 60_000,
      log: (z) => zpravy.push(z),
    });
    const den = await druha.den("20261201");
    expect(den.jr.datum).toBe("20261201");
    expect(stazeni()).toHaveLength(1);
    expect(zpravy.some((z) => z.includes("sestaven"))).toBe(false);
  });

  test("po intervalu kontroly podmíněný dotaz (ETag), 304 = beze změny", async () => {
    t = await testKontext();
    await t.ctx.jizdniRad.zip();
    const pozdeji = new SluzbaJizdnihoRadu(t.ctx.http, {
      url: t.ctx.pid.gtfs_zip,
      dataDir: t.dataDir,
      kontrolaMs: 6 * 3600_000,
      maxBytes: 50_000_000,
      timeoutMs: 10_000,
      pesky: VYCHOZI_PESKY,
      now: () => t.ctx.now().getTime() + 7 * 3600_000,
      log: () => undefined,
    });
    t.server.nastavit("/pid/PID_GTFS.zip", (q, r) => {
      r.writeHead(q.headers["if-none-match"] === '"gtfs1"' ? 304 : 500);
      r.end();
    });
    await pozdeji.zip();
    expect(stazeni()).toHaveLength(2);
    expect(stazeni()[1]!.hlavicky["if-none-match"]).toBe('"gtfs1"');
  });

  test("výpadek zdroje: použije se uložený zip; bez uloženého zipu chyba", async () => {
    t = await testKontext();
    await t.ctx.jizdniRad.zip();
    t.server.nastavit("/pid/PID_GTFS.zip", json({}, 503));
    const pozdeji = new SluzbaJizdnihoRadu(t.ctx.http, {
      url: t.ctx.pid.gtfs_zip,
      dataDir: t.dataDir,
      kontrolaMs: 1,
      maxBytes: 50_000_000,
      timeoutMs: 10_000,
      pesky: VYCHOZI_PESKY,
      now: () => t.ctx.now().getTime() + 10_000,
      log: () => undefined,
    });
    expect((await pozdeji.den("20261201")).jr.vzorLinka.length).toBeGreaterThan(0);

    const t2 = await testKontext();
    t2.server.nastavit("/pid/PID_GTFS.zip", json({}, 503));
    await expect(t2.ctx.jizdniRad.zip()).rejects.toMatchObject({ kod: "http" });
    await t2.server.stop();
  });

  test("příliš velký GTFS = chyba, rozpracovaný soubor se smaže", async () => {
    t = await testKontext();
    const mala = new SluzbaJizdnihoRadu(t.ctx.http, {
      url: t.ctx.pid.gtfs_zip,
      dataDir: t.dataDir,
      kontrolaMs: 1,
      maxBytes: 1000,
      timeoutMs: 10_000,
      pesky: VYCHOZI_PESKY,
      log: () => undefined,
    });
    await expect(mala.zip()).rejects.toMatchObject({ kod: "prilis_velke" });
    expect(readdirSync(join(t.dataDir, "gtfs")).filter((f) => f.includes("stahovani"))).toEqual([]);
    expect(existsSync(join(t.dataDir, "gtfs", "PID_GTFS.zip"))).toBe(false);
  });

  test("poškozený uložený den se sestaví znovu", async () => {
    t = await testKontext();
    await t.ctx.jizdniRad.den("20261201");
    const dir = join(t.dataDir, "gtfs");
    const bin = readdirSync(dir).find((f) => f.startsWith("tt-"))!;
    writeFileSync(join(dir, bin), "poskozeno");
    const zpravy: string[] = [];
    const druha = new SluzbaJizdnihoRadu(t.ctx.http, {
      url: t.ctx.pid.gtfs_zip,
      dataDir: t.dataDir,
      kontrolaMs: 6 * 3600_000,
      maxBytes: 50_000_000,
      timeoutMs: 10_000,
      pesky: VYCHOZI_PESKY,
      now: () => t.ctx.now().getTime(),
      log: (z) => zpravy.push(z),
    });
    expect((await druha.den("20261201")).jr.vzorLinka.length).toBeGreaterThan(0);
    expect(zpravy.some((z) => z.includes("sestaven"))).toBe(true);
  });
});

describe("plan_journey: živá data", () => {
  // TED = 30. 11. 2026 21:00, dotazy bez depart_at = teď.
  const DATUM = "20261130";
  type Spojeni = Awaited<ReturnType<typeof spustit>>["spojeni"][number];
  type Jizda = Extract<Spojeni["useky"][number], { typ: "jizda" }>;
  const jizdy = (s: Spojeni) => s.useky.filter((u): u is Jizda => u.typ === "jizda");
  const posun = (iso: string, s: number) => new Date(Date.parse(iso) + s * 1000).toISOString();
  const KARLAK = { from: "Karlovo náměstí", to: "Poliklinika Barrandov", avoid_lines: ["4", "5", "12", "15"], max_results: 1 };

  test("zpoždění: odhady odjezdu a příjezdu, trip_id úseku, realtime true", async () => {
    t = await testKontext();
    const bez = await spustit(KARLAK);
    expect(bez.realtime).toBe(true); // feed je dostupný (prázdný)
    const [j] = jizdy(bez.spojeni[0]!);
    expect(j).toMatchObject({ odjezd_odhad: null, prijezd_odhad: null, zruseno: false });
    expect(bez.spojeni[0]!.prijezd_odhad).toBeNull();

    t.server.nastavit(TRIP_UPDATES, protobuf([await zivySpoj(t.ctx, DATUM, j!.trip_id, { zpozdeni: () => 180 })]));
    t.ctx.cache.vymazat();
    const out = await spustit(KARLAK);
    const [z] = jizdy(out.spojeni[0]!);
    expect(z!.trip_id).toBe(j!.trip_id);
    expect(z!.zpozdeni_odjezd_s).toBe(180);
    expect(new Date(z!.odjezd_odhad!).toISOString()).toBe(posun(z!.odjezd, 180));
    expect(new Date(z!.prijezd_odhad!).toISOString()).toBe(posun(z!.prijezd, 180));
    expect(new Date(out.spojeni[0]!.prijezd_odhad!).toISOString()).toBe(posun(out.spojeni[0]!.prijezd, 180));
    expect(out.spojeni[0]!.ohrozene_prestupy).toEqual([]);
  });

  test("zrušená jízda: zruseno u úseku i spojení", async () => {
    t = await testKontext();
    const [j] = jizdy((await spustit(KARLAK)).spojeni[0]!);
    t.server.nastavit(TRIP_UPDATES, protobuf([await zivySpoj(t.ctx, DATUM, j!.trip_id, { zruseno: true })]));
    t.ctx.cache.vymazat();
    const out = await spustit(KARLAK);
    expect(out.spojeni[0]!.zruseno).toBe(true);
    expect(jizdy(out.spojeni[0]!)[0]!.zruseno).toBe(true);
  });

  test("zpoždění první jízdy: přestup se nestihne", async () => {
    t = await testKontext();
    const dotaz = { from: "Radlická", to: "Poliklinika Barrandov" };
    const bez = await spustit(dotaz);
    const s = bez.spojeni.find((x) => x.prestupu >= 1)!;
    expect(s).toBeDefined();
    expect(s.ohrozene_prestupy).toEqual([]);
    const [prvni, druha] = jizdy(s);
    t.server.nastavit(TRIP_UPDATES, protobuf([await zivySpoj(t.ctx, DATUM, prvni!.trip_id, { zpozdeni: () => 20 * 60 })]));
    t.ctx.cache.vymazat();
    const out = await spustit(dotaz);
    const stejne = out.spojeni.find((x) => jizdy(x).map((u) => u.trip_id).join() === jizdy(s).map((u) => u.trip_id).join())!;
    expect(stejne.ohrozene_prestupy).toHaveLength(1);
    expect(stejne.ohrozene_prestupy[0]!.zastavka).toBe(druha!.z.nazev);
    expect(stejne.ohrozene_prestupy[0]!.rezerva_s).toBeLessThan(0);
  });

  test("cesta daleko od současnosti: živá data se nestahují, realtime false", async () => {
    t = await testKontext();
    const out = await spustit({ from: "Radlická", to: "Poliklinika Barrandov", depart_at: UTERY_1730 });
    expect(out.realtime).toBe(false);
    expect(t.server.zaznamy.some((z) => z.cesta === TRIP_UPDATES)).toBe(false);
  });

  test("výpadek živých dat: spojení podle jízdního řádu, realtime false", async () => {
    t = await testKontext();
    t.server.nastavit(TRIP_UPDATES, json("chyba", 503));
    const out = await spustit(KARLAK);
    expect(out.realtime).toBe(false);
    expect(out.spojeni).toHaveLength(1);
  });
});

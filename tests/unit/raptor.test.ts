import { join } from "node:path";
import { sestavitJizdniRad, VYCHOZI_PESKY } from "../../src/raptor/build";
import type { JizdniRad } from "../../src/raptor/model";
import { Router, type Spojeni } from "../../src/raptor/router";
import { normalizovat } from "../../src/text";
import { hledatVarianty } from "../../src/tools/planJourney";
import { KAL_VSEDNI, miniZip, PRIMKA } from "../helpers/miniGtfs";
import { chybaSpojeni, prijezdyRouteru, referencniPrijezdy } from "../helpers/referencniRaptor";

const VYREZ = join(__dirname, "..", "fixtures", "gtfs", "pid-vyrez.zip");
const UTERY = "20261201";
const SOBOTA = "20261205";
const H = 3600;

const zast = (jr: JizdniRad, nazev: string) => jr.zastNazev.flatMap((n, i) => (normalizovat(n) === normalizovat(nazev) ? [i] : []));
const linky = (jr: JizdniRad, nazvy: string[]) => new Set(jr.linkaNazev.flatMap((n, i) => (nazvy.includes(n) ? [i] : [])));
const jizdy = (jr: JizdniRad, s: Spojeni) => s.useky.flatMap((u) => (u.typ === "jizda" ? [jr.linkaNazev[u.linka]] : []));

describe("výřez PID: sestavení", () => {
  let utery: JizdniRad;
  let sobota: JizdniRad;
  beforeAll(async () => {
    utery = await sestavitJizdniRad(VYREZ, UTERY, "test");
    sobota = await sestavitJizdniRad(VYREZ, SOBOTA, "test");
  });

  test("základní struktura", () => {
    expect(utery.datum).toBe(UTERY);
    expect(utery.verzeDat).toBe("20261130-20261213/test");
    expect(utery.vzorLinka.length).toBeGreaterThan(10);
    expect(utery.zastVzorStart[utery.zastId.length]).toBe(utery.vzorZast.length);
    expect(utery.spojCasStart.length).toBe(utery.spojId.length);
  });

  test("kalendář: sobota má jiné spoje než úterý", () => {
    expect(sobota.spojId.length).not.toBe(utery.spojId.length);
    expect(new Set(sobota.spojId)).not.toEqual(new Set(utery.spojId));
  });

  test("FIFO: spoje ve vzoru se nepředjíždějí", () => {
    for (let p = 0; p < utery.vzorLinka.length; p++) {
      const n = utery.vzorZastStart[p + 1]! - utery.vzorZastStart[p]!;
      for (let t = utery.vzorSpojStart[p]! + 1; t < utery.vzorSpojStart[p + 1]!; t++) {
        for (let i = 0; i < n; i++) {
          expect(utery.odjezd[utery.spojCasStart[t]! + i]).toBeGreaterThanOrEqual(utery.odjezd[utery.spojCasStart[t - 1]! + i]!);
        }
      }
    }
  });

  test("pěší přesuny: oba směry, doba s přirážkou, přestupy v uzlu", () => {
    const smichov = zast(utery, "Smíchovské nádraží");
    expect(smichov.length).toBeGreaterThan(1);
    let prestupu = 0;
    for (const s of smichov) for (let f = utery.pesStart[s]!; f < utery.pesStart[s + 1]!; f++) {
      prestupu++;
      expect(utery.pesDoba[f]).toBeGreaterThanOrEqual(VYCHOZI_PESKY.minPeskyS + VYCHOZI_PESKY.prirazkaS);
    }
    expect(prestupu).toBeGreaterThan(0);
  });
});

describe("výřez PID: spojení", () => {
  let jr: JizdniRad;
  let router: Router;
  beforeAll(async () => {
    jr = await sestavitJizdniRad(VYREZ, UTERY, "test");
    router = new Router(jr);
  });
  const dotaz = (z: string, k: string, cas: number, bez: string[] = [], bezZast: string[] = []) => ({
    zdroje: zast(jr, z),
    cile: zast(jr, k),
    cas,
    maxJizd: 4,
    vyloucitLinky: linky(jr, bez),
    vyloucitZastavky: new Set(bezZast.flatMap((n) => zast(jr, n))),
  });

  test("Radlická → Poliklinika Barrandov v 17:30: metro B a tramvaj, přestup na Smíchovském nádraží", () => {
    const v = hledatVarianty(router, dotaz("Radlická", "Poliklinika Barrandov", 17.5 * H));
    expect(v.length).toBeGreaterThanOrEqual(3);
    const prvni = v[0]!;
    expect(jizdy(jr, prvni)[0]).toBe("B");
    expect(prvni.useky.some((u) => u.typ === "pesky")).toBe(true);
    expect(prvni.prijezd - prvni.odjezd).toBeLessThan(30 * 60);
    for (const s of v) expect(s.odjezd).toBeGreaterThanOrEqual(17.5 * H);
  });

  test("bez B: tramvaj 4 a 12 přes Křížovou a Plzeňku", () => {
    const v = hledatVarianty(router, dotaz("Radlická", "Poliklinika Barrandov", 17.5 * H, ["B"]));
    expect(v.length).toBeGreaterThan(0);
    for (const s of v) expect(jizdy(jr, s)).not.toContain("B");
    expect(jizdy(jr, v[0]!)).toEqual(["4", "12"]);
  });

  test("z Karlova náměstí bez 4, 5, 12, 15: přímo tramvají 21", () => {
    const v = hledatVarianty(router, dotaz("Karlovo náměstí", "Poliklinika Barrandov", 17.5 * H, ["4", "5", "12", "15"]));
    expect(jizdy(jr, v[0]!)).toEqual(["21"]);
  });

  test("bez všech linek z Radlické = žádné spojení (výřez má jen B a 4 z Radlické)", () => {
    expect(router.hledat(dotaz("Radlická", "Poliklinika Barrandov", 17.5 * H, ["B", "4", "5", "12", "15", "21", "130"]))).toEqual([]);
  });

  test("vyloučená zastávka se nepoužije ani k přestupu, ani pěšky", () => {
    const v = hledatVarianty(router, dotaz("Radlická", "Poliklinika Barrandov", 17.5 * H, [], ["Smíchovské nádraží"]));
    const smichov = new Set(zast(jr, "Smíchovské nádraží"));
    expect(v.length).toBeGreaterThan(0);
    for (const s of v) for (const u of s.useky) {
      expect(smichov.has(u.z)).toBe(false);
      expect(smichov.has(u.do)).toBe(false);
    }
  });

  test("noc: spojení přes půlnoc má časy přes 24:00", () => {
    const v = hledatVarianty(router, dotaz("Karlovo náměstí", "Poliklinika Barrandov", 23 * H + 50 * 60));
    expect(v.some((s) => s.prijezd > 24 * H)).toBe(true);
  });

  test("ráno po půlnoci: spoje předchozího dne s časy přes 24:00 se použijí", async () => {
    const streda = await sestavitJizdniRad(VYREZ, "20261202", "test");
    // spoj z úterka (časy přes 24:00) posunutý do středy: odjezd z první zastávky mezi 0:00 a 2:00
    let t = -1;
    let vzor = -1;
    for (let p = 0; p < streda.vzorLinka.length && t < 0; p++) {
      for (let s = streda.vzorSpojStart[p]!; s < streda.vzorSpojStart[p + 1]!; s++) {
        const o = streda.odjezd[streda.spojCasStart[s]!]!;
        if (o >= 0 && o < 2 * H) {
          t = s;
          vzor = p;
          break;
        }
      }
    }
    expect(t).toBeGreaterThanOrEqual(0);
    const zs = streda.vzorZastStart[vzor]!;
    const n = streda.vzorZastStart[vzor + 1]! - zs;
    const odjezd = streda.odjezd[streda.spojCasStart[t]!]!;
    const v = new Router(streda).hledat({ zdroje: [streda.vzorZast[zs]!], cile: [streda.vzorZast[zs + n - 1]!], cas: odjezd - 60, maxJizd: 1 });
    expect(v[0]!.odjezd).toBe(odjezd);
    expect(v[0]!.prijezd).toBeLessThanOrEqual(streda.prijezd[streda.spojCasStart[t]! + n - 1]!);
  });

  test("shoda s referenčním výpočtem a projízdnost: 150 náhodných dotazů", () => {
    const pouzite = jr.zastId.map((_, i) => i).filter((i) => jr.zastVzorStart[i + 1]! > jr.zastVzorStart[i]!);
    let nahoda = 3;
    const rnd = () => ((nahoda = (nahoda * 1103515245 + 12345) % 2 ** 31), nahoda / 2 ** 31);
    const vsechnyLinky = [...new Set(jr.linkaNazev)];
    for (let n = 0; n < 150; n++) {
      const a = pouzite[Math.floor(rnd() * pouzite.length)]!;
      const b = pouzite[Math.floor(rnd() * pouzite.length)]!;
      const bez = rnd() < 0.3 ? [vsechnyLinky[Math.floor(rnd() * vsechnyLinky.length)]!] : [];
      const d = { zdroje: [a], cile: [b], cas: 14 * H + Math.floor(rnd() * 10 * H), maxJizd: 3, vyloucitLinky: linky(jr, bez) };
      const r = router.hledat(d);
      const ref = referencniPrijezdy(jr, d);
      expect(prijezdyRouteru(r, 3, ref[0]!)).toEqual(ref);
      for (const s of r) expect(chybaSpojeni(jr, s, d.zdroje, d.cile, d.cas)).toBeNull();
    }
  });
});

describe("okrajové případy (ruční GTFS)", () => {
  test("pickup_type / drop_off_type = 1: tam nejde nastoupit / vystoupit", async () => {
    const z = miniZip({
      zastavky: PRIMKA,
      linky: [["L1", "1", 3]],
      spoje: [["t1", "L1", "VSEDNI", "D", [["A", "08:00:00", "08:00:00"], ["B", "08:05:00", "08:05:00", "1", "1"], ["C", "08:10:00", "08:10:00"], ["D", "08:15:00", "08:15:00"]]]],
    });
    const jr = await sestavitJizdniRad(z, UTERY, "t");
    const r = new Router(jr);
    const i = (id: string) => jr.zastId.indexOf(id);
    expect(r.hledat({ zdroje: [i("A")], cile: [i("B")], cas: 7 * H, maxJizd: 2 })).toEqual([]);
    expect(r.hledat({ zdroje: [i("B")], cile: [i("D")], cas: 7 * H, maxJizd: 2 })).toEqual([]);
    expect(r.hledat({ zdroje: [i("A")], cile: [i("D")], cas: 7 * H, maxJizd: 2 })[0]!.prijezd).toBe(8 * H + 15 * 60);
  });

  test("předjíždění: rychlík předjede osobní spoj, oba se použijí správně", async () => {
    const z = miniZip({
      zastavky: PRIMKA,
      linky: [["L1", "1", 2]],
      spoje: [
        ["pomaly", "L1", "VSEDNI", "D", [["A", "08:00:00", "08:00:00"], ["B", "08:20:00", "08:20:00"], ["C", "08:40:00", "08:40:00"], ["D", "09:00:00", "09:00:00"]]],
        ["rychly", "L1", "VSEDNI", "D", [["A", "08:05:00", "08:05:00"], ["B", "08:10:00", "08:10:00"], ["C", "08:15:00", "08:15:00"], ["D", "08:20:00", "08:20:00"]]],
      ],
    });
    const jr = await sestavitJizdniRad(z, UTERY, "t");
    expect(jr.vzorLinka.length).toBe(2); // vzor rozdělen
    const r = new Router(jr);
    const i = (id: string) => jr.zastId.indexOf(id);
    expect(r.hledat({ zdroje: [i("A")], cile: [i("D")], cas: 8 * H, maxJizd: 1 })[0]!.prijezd).toBe(8 * H + 20 * 60);
  });

  test("přestup: čas na přestup na stejné zastávce a transfers.txt typ 2", async () => {
    const spoje: Parameters<typeof miniZip>[0]["spoje"] = [
      ["t1", "L1", "VSEDNI", "C", [["A", "08:00:00", "08:00:00"], ["B", "08:10:00", "08:10:00"]]],
      ["t2", "L2", "VSEDNI", "C", [["B", "08:11:00", "08:11:00"], ["C", "08:20:00", "08:20:00"]]],
      ["t3", "L2", "VSEDNI", "C", [["B", "08:15:00", "08:15:00"], ["C", "08:24:00", "08:24:00"]]],
    ];
    const linky_: [string, string, number][] = [
      ["L1", "1", 3],
      ["L2", "2", 3],
    ];
    const jr1 = await sestavitJizdniRad(miniZip({ zastavky: PRIMKA, linky: linky_, spoje }), UTERY, "t");
    const i1 = (id: string) => jr1.zastId.indexOf(id);
    // výchozí přestup 60 s: 08:10 + 1 min → stihne 08:11
    expect(new Router(jr1).hledat({ zdroje: [i1("A")], cile: [i1("C")], cas: 8 * H, maxJizd: 2 })[0]!.prijezd).toBe(8 * H + 20 * 60);
    // transfers.txt: na zastávce B nejméně 3 min → až 08:15
    const jr2 = await sestavitJizdniRad(miniZip({ zastavky: PRIMKA, linky: linky_, spoje, prestupy: ["B,B,2,180,,"] }), UTERY, "t");
    const i2 = (id: string) => jr2.zastId.indexOf(id);
    expect(new Router(jr2).hledat({ zdroje: [i2("A")], cile: [i2("C")], cas: 8 * H, maxJizd: 2 })[0]!.prijezd).toBe(8 * H + 24 * 60);
  });

  test("calendar_dates: výjimka zruší službu (svátek)", async () => {
    const g = {
      zastavky: PRIMKA,
      linky: [["L1", "1", 3]] as [string, string, number][],
      spoje: [["t1", "L1", "VSEDNI", "B", [["A", "08:00:00", "08:00:00"], ["B", "08:10:00", "08:10:00"]]]] as Parameters<typeof miniZip>[0]["spoje"],
      kalendar: [KAL_VSEDNI],
    };
    expect((await sestavitJizdniRad(miniZip(g), UTERY, "t")).spojId).toEqual(["t1"]);
    expect((await sestavitJizdniRad(miniZip({ ...g, vyjimky: ["VSEDNI,20261201,2"] }), UTERY, "t")).spojId).toEqual([]);
  });

  test("pěší přesun jen do okruhu a v uzlu dál", async () => {
    const zastavky: Parameters<typeof miniZip>[0]["zastavky"] = [
      ["A", "A", 50, 14.4],
      ["B", "B", 50.003, 14.4], // ~330 m
      ["C", "C", 50.006, 14.4], // ~670 m od A, jiný uzel
      ["D", "D", 50.006, 14.4001, 7], // ~670 m od A
      ["E", "E", 50, 14.4001, 7], // stejný uzel jako D
    ];
    const jr = await sestavitJizdniRad(
      miniZip({ zastavky, linky: [["L1", "1", 3]], spoje: [["t", "L1", "VSEDNI", "x", zastavky.map(([z], i) => [z, `08:0${i}:00`, `08:0${i}:00`])]] }),
      UTERY,
      "t",
    );
    const i = (id: string) => jr.zastId.indexOf(id);
    const sousede = (s: string) => Array.from(jr.pesCil.subarray(jr.pesStart[i(s)]!, jr.pesStart[i(s) + 1]!)).map((n) => jr.zastId[n]);
    expect(sousede("A")).toContain("B");
    expect(sousede("A")).not.toContain("C");
    expect(sousede("E")).toContain("D"); // stejný uzel, 670 m < 800 m
  });
});

import { getTrip } from "../../src/tools/trip";
import { fixture, json, testKontext, type TestKontext } from "../helpers/kontext";
import { protobuf, TRIP_UPDATES, zivySpoj, type VolbyZivehoSpoje } from "../helpers/zive";

let t: TestKontext;
afterEach(() => t.server.stop());

const spustit = (args: Record<string, unknown>) => getTrip.spustit(getTrip.vstup.parse(args), t.ctx);

/** Tramvaj 21 Kubánské náměstí 20:47 → Slivenec 21:27 (30. 11. 2026). Ve 21:00 (TED) je mezi I. P. Pavlova a Štěpánskou. */
const TRIP = "21_6014_261019";
const DATUM = "20261130";

/** Nahraný detail spoje (tramvaj 9 z testovacího prostředí) upravený na spoj z výřezu GTFS. */
function detail(zmena: (lp: Record<string, unknown>) => void = () => undefined): unknown {
  const d = JSON.parse(fixture("golemio/trip-detail.json").toString());
  const p = d.properties;
  Object.assign(p.trip.gtfs, { route_id: "L21", route_short_name: "21", trip_id: TRIP, trip_headsign: "Slivenec" });
  p.trip.start_timestamp = "2026-11-30T20:47:00+01:00";
  Object.assign(p.last_position, {
    last_stop: { id: "U190Z1P", sequence: 10 },
    next_stop: { id: "U739Z1P", sequence: 11 },
    delay: { actual: 120 },
    state_position: "on_track",
    tracking: true,
    origin_timestamp: "2026-11-30T20:59:30+01:00",
  });
  zmena(p.last_position);
  return d;
}

async function nastavitZive(v: VolbyZivehoSpoje & { tripId?: string } = {}): Promise<void> {
  const s = await zivySpoj(t.ctx, DATUM, v.tripId ?? TRIP, { zpozdeni: (i) => (i <= 10 ? 60 : 120), vozidlo: "8568", ...v });
  t.server.nastavit(TRIP_UPDATES, protobuf([s]));
}

describe("get_trip", () => {
  test("jedoucí spoj: poloha, zpoždění, zbývající zastávky a odhad příjezdu na hledanou zastávku", async () => {
    t = await testKontext();
    t.server.nastavit(`/golemio/v2/vehiclepositions/${TRIP}`, json(detail()));
    await nastavitZive();
    const out = await spustit({ trip_id: TRIP, stop: "Poliklinika Barrandov" });
    expect(getTrip.vystup.parse(out)).toBeTruthy();
    expect(out).toMatchObject({ linka: "21", typ: "tram", cil: "Slivenec", zacatek: "2026-11-30T20:47:00+01:00", zruseno: false, zpozdeni_s: 120, realtime: true });
    expect(out.vozidlo).toEqual({ cislo: "8568", bezbarierove: false, klimatizace: null });
    expect(out.poloha).toMatchObject({ posledni_zastavka: { id: "U190Z1P", nazev: "I. P. Pavlova" }, dalsi_zastavka: { nazev: "Štěpánská" }, ve_stanici: false, sledovano: true });
    // jen zbývající zastávky: od Štěpánské (11.) do Slivence (29.)
    expect(out.zastavky[0]).toMatchObject({ poradi: 11, nazev: "Štěpánská", projeto: false, zpozdeni_s: 120 });
    expect(out.zastavky).toHaveLength(19);
    expect(out.hledana_zastavka).toMatchObject({
      nazev: "Poliklinika Barrandov",
      prijezd_plan: "2026-11-30T21:21:00+01:00",
      prijezd_odhad: "2026-11-30T21:23:00+01:00",
      projeto: false,
    });
    expect(out.chyby_zdroju).toEqual({ poloha: null, zive_udaje: null, jizdni_rad: null });
    expect(t.server.zaznamy.find((z) => z.cesta === `/golemio/v2/vehiclepositions/${TRIP}`)!.query).not.toContain("includePositions");
  });

  test("include_passed: všechna zastavení, projeté podle poslední zastávky vozidla; ve stanici = zastávka ještě neprojetá", async () => {
    t = await testKontext();
    t.server.nastavit(`/golemio/v2/vehiclepositions/${TRIP}`, json(detail((lp) => (lp.state_position = "at_stop"))));
    const out = await spustit({ trip_id: TRIP, include_passed: true });
    expect(out.zastavky).toHaveLength(29);
    expect(out.zastavky.filter((s) => s.projeto).map((s) => s.poradi)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(out.poloha?.ve_stanici).toBe(true);
  });

  test("bez polohy a živých dat: zastávky z jízdního řádu, projeté podle času, realtime false", async () => {
    t = await testKontext();
    const out = await spustit({ trip_id: TRIP, include_passed: true });
    expect(out.poloha).toBeNull();
    expect(out.realtime).toBe(false);
    expect(out.zpozdeni_s).toBeNull();
    expect(out.zastavky.every((s) => s.prijezd_odhad === null)).toBe(true);
    // 21:00: projeté jsou zastávky s odjezdem do 20:59 (I. P. Pavlova)
    expect(out.zastavky.filter((s) => s.projeto).at(-1)!.nazev).toBe("I. P. Pavlova");
    expect(out.chyby_zdroju).toEqual({ poloha: null, zive_udaje: null, jizdni_rad: null });
  });

  test("bez klíče: poloha chybí s kódem chyby, zbytek z jízdního řádu a GTFS-RT (bez klíče)", async () => {
    t = await testKontext({ klic: false });
    await nastavitZive();
    const out = await spustit({ trip_id: TRIP });
    expect(out.chyby_zdroju.poloha).toBe("chybi_klic");
    expect(out.poloha).toBeNull();
    expect(out.realtime).toBe(true);
    // bez polohy vozu: zpoždění na první neprojeté zastávce (I. P. Pavlova, odhad odjezdu 21:00)
    expect(out.zastavky[0]).toMatchObject({ nazev: "I. P. Pavlova", zpozdeni_s: 60 });
    expect(out.zpozdeni_s).toBe(60);
    expect(out.vozidlo?.cislo).toBe("8568");
  });

  test("zrušený spoj a vynechaná zastávka", async () => {
    t = await testKontext();
    await nastavitZive({ zruseno: true, preskocit: [25] });
    const out = await spustit({ trip_id: TRIP, stop: "Poliklinika Barrandov" });
    expect(out.zruseno).toBe(true);
    expect(out.hledana_zastavka?.vynechano).toBe(true);
  });

  test("náskok (záporné zpoždění) se šíří na další zastávky", async () => {
    t = await testKontext();
    await nastavitZive({ zpozdeni: (i) => (i === 11 ? -45 : undefined) });
    const out = await spustit({ trip_id: TRIP, stop: "U2711Z2P" }) // Slivenec (není ve výřezu stops.json);
    expect(out.zastavky.find((s) => s.poradi === 11)!.zpozdeni_s).toBe(-45);
    expect(out.hledana_zastavka).toMatchObject({ prijezd_plan: "2026-11-30T21:27:00+01:00", prijezd_odhad: "2026-11-30T21:26:15+01:00" });
  });

  test("živá data jiného dne se nepoužijí", async () => {
    t = await testKontext();
    await nastavitZive({ startDatum: "20261123" });
    const out = await spustit({ trip_id: TRIP });
    expect(out.realtime).toBe(false);
    expect(out.zastavky.every((s) => s.zpozdeni_s === null)).toBe(true);
  });

  test("zastávka, kudy spoj nejede = hledana_zastavka null", async () => {
    t = await testKontext();
    const out = await spustit({ trip_id: TRIP, stop: "Radlická" });
    expect(out.hledana_zastavka).toBeNull();
  });

  test("neznámý spoj = nenalezeno; vstup: neplatné trip_id", async () => {
    t = await testKontext();
    await expect(spustit({ trip_id: "999_1_260101" })).rejects.toMatchObject({ kod: "nenalezeno" });
    expect(getTrip.vstup.safeParse({ trip_id: "a/b" }).success).toBe(false);
    expect(getTrip.vstup.safeParse({ trip_id: "x".repeat(81) }).success).toBe(false);
  });

  test("všechny zdroje nedostupné = chyba zdroje", async () => {
    t = await testKontext({ klic: false });
    t.server.nastavit(TRIP_UPDATES, json("chyba", 500));
    t.server.nastavit("/pid/PID_GTFS.zip", json("chyba", 500));
    await expect(spustit({ trip_id: TRIP })).rejects.toMatchObject({ kod: "chybi_klic" });
  });
});

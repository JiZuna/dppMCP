import { odhadySpoje, RealtimeData, startSpojeMs } from "../../src/realtime";
import { dekodovatTripUpdates, type GtfsRtSpoj } from "../../src/sources/gtfsrt";
import { tripUpdatesPb } from "../helpers/gtfsrtZapis";

describe("dekodovatTripUpdates", () => {
  test("spoje, zastavení, záporná zpoždění, zrušení, vozidlo, čas feedu", () => {
    const f = dekodovatTripUpdates(
      tripUpdatesPb(
        [
          {
            tripId: "21_1_1",
            startDatum: "20261130",
            startCas: "20:47:00",
            vozidlo: "8568",
            zastaveni: [
              { poradi: 1, stopId: "U1Z1P", prijezd: -411, odjezd: 2 },
              { poradi: 2, stopId: "U2Z1P", prijezd: 2_000_000, preskoceno: true },
              { poradi: 3, stopId: "U3Z1P", prijezdCas: 1_796_069_000 },
            ],
          },
          { tripId: "368_1_1", zruseno: true },
          { tripId: "smazany", smazano: true },
          { tripId: "", zpozdeni: 5 },
          { tripId: "jen_spoj", zpozdeni: -30 },
        ],
        1_796_068_800,
      ),
    );
    expect(f.cas).toBe(1_796_068_800);
    expect(f.spoje.map((s) => s.tripId)).toEqual(["21_1_1", "368_1_1", "jen_spoj"]);
    const [a, b, c] = f.spoje;
    expect(a).toMatchObject({ startDatum: "20261130", startCas: "20:47:00", zruseno: false, vozidlo: "8568" });
    expect(a!.zastaveni[0]).toEqual({ poradi: 1, stopId: "U1Z1P", prijezdZpozdeni: -411, odjezdZpozdeni: 2, prijezdCas: null, odjezdCas: null, preskoceno: false });
    expect(a!.zastaveni[1]).toMatchObject({ prijezdZpozdeni: 2_000_000, odjezdZpozdeni: null, preskoceno: true });
    expect(a!.zastaveni[2]).toMatchObject({ prijezdZpozdeni: null, prijezdCas: 1_796_069_000 });
    expect(b!.zruseno).toBe(true);
    expect(c!.zpozdeni).toBe(-30);
  });

  test("vadná data = neplatna_odpoved", () => {
    const ok = tripUpdatesPb([{ tripId: "x", zastaveni: [{ poradi: 1, stopId: "U1Z1P", prijezd: 10 }] }]);
    expect(() => dekodovatTripUpdates(ok.subarray(0, ok.length - 3))).toThrow(expect.objectContaining({ kod: "neplatna_odpoved" }));
    expect(() => dekodovatTripUpdates(Buffer.from([0xff, 0xff, 0xff]))).toThrow(expect.objectContaining({ kod: "neplatna_odpoved" }));
    expect(dekodovatTripUpdates(Buffer.alloc(0))).toEqual({ cas: null, spoje: [] });
  });
});

const spoj = (zastaveni: GtfsRtSpoj["zastaveni"], navic: Partial<GtfsRtSpoj> = {}): GtfsRtSpoj => ({
  tripId: "t",
  startDatum: "20261130",
  startCas: "20:00:00",
  zruseno: false,
  vozidlo: null,
  zpozdeni: null,
  zastaveni,
  ...navic,
});
const z = (poradi: number | null, stopId: string | null, prijezd: number | null, odjezd: number | null = prijezd) => ({
  poradi,
  stopId,
  prijezdZpozdeni: prijezd,
  odjezdZpozdeni: odjezd,
  prijezdCas: null,
  odjezdCas: null,
  preskoceno: false,
});
const PLAN = [0, 60_000, 120_000, 180_000, 240_000];

describe("odhadySpoje", () => {
  test("zpoždění se šíří po trase dál, před prvním záznamem odhad není", () => {
    const ids = ["A", "B", "C", "D", "E"];
    const o = odhadySpoje(spoj([z(2, "B", 30, 40), z(4, "D", -20)]), ids, PLAN, PLAN);
    expect(o.map((x) => [x.prijezd, x.odjezd])).toEqual([
      [null, null],
      [30, 40],
      [40, 40],
      [-20, -20],
      [-20, -20],
    ]);
  });

  test("párování podle stop_id i u okružní linky a pořadí, které nezačíná od 1", () => {
    const ids = ["A", "B", "C", "A"];
    const o = odhadySpoje(spoj([z(5, "A", 10), z(6, "B", 20), z(7, "C", 30), z(8, "A", 40)]), ids, PLAN, PLAN);
    expect(o.map((x) => x.prijezd)).toEqual([10, 20, 30, 40]);
  });

  test("verze v GTFS id (U1Z1P_20261201) nevadí; záznam bez stop_id podle pořadí", () => {
    const o = odhadySpoje(spoj([z(1, "U1Z1P", 15), z(2, null, 25)]), ["U1Z1P_20261201", "U2Z1P"], PLAN, PLAN);
    expect(o.map((x) => x.odjezd)).toEqual([15, 25]);
  });

  test("absolutní čas se převede na zpoždění; chybějící příjezd = odjezd", () => {
    const s = spoj([{ ...z(1, "A", null, null), prijezdCas: 1_000_090 }, z(2, "B", null, 50)]);
    const o = odhadySpoje(s, ["A", "B"], [1_000_000_000, 1_000_060_000], [1_000_000_000, 1_000_060_000]);
    expect(o[0]).toMatchObject({ prijezd: 90, odjezd: 90 });
    expect(o[1]).toMatchObject({ prijezd: 50, odjezd: 50 });
  });

  test("spoj bez zastavení: zpoždění celého spoje pro všechny zastávky", () => {
    const o = odhadySpoje(spoj([], { zpozdeni: 75 }), ["A", "B"], PLAN, PLAN);
    expect(o.map((x) => x.odjezd)).toEqual([75, 75]);
  });
});

describe("RealtimeData.najit", () => {
  const start = (datum: string, cas: string) => startSpojeMs(spoj([], { startDatum: datum, startCas: cas }))!;

  test("vybere jízdu nejbližší začátku, nejvýš 3 h; přes půlnoc (25:10) jako čas předchozího dne", () => {
    const rt = new RealtimeData(null, [spoj([], { startDatum: "20261129", startCas: "25:10:00" }), spoj([], { startDatum: "20261130", startCas: "25:10:00" })]);
    expect(start("20261129", "25:10:00")).toBe(Date.parse("2026-11-30T01:10:00+01:00"));
    expect(rt.najit("t", Date.parse("2026-11-30T01:10:00+01:00"))!.startDatum).toBe("20261129");
    expect(rt.najit("t", Date.parse("2026-12-01T01:00:00+01:00"))!.startDatum).toBe("20261130");
    expect(rt.najit("t", Date.parse("2026-11-30T12:00:00+01:00"))).toBeNull();
    expect(rt.najit("jiny", Date.parse("2026-11-30T01:10:00+01:00"))).toBeNull();
  });

  test("bez času začátku jen jednoznačná shoda", () => {
    const jedna = new RealtimeData(null, [spoj([], { startDatum: null, startCas: null })]);
    expect(jedna.najit("t", null)).not.toBeNull();
    expect(jedna.najit("t", Date.parse("2026-11-30T20:00:00+01:00"))).not.toBeNull();
    const dve = new RealtimeData(null, [spoj([]), spoj([], { startDatum: "20261201" })]);
    expect(dve.najit("t", null)).toBeNull();
  });
});

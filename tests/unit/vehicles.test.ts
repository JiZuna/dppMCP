import { getVehiclePositions, vzdalenostM } from "../../src/tools/vehicles";
import { fixture, json, testKontext, type TestKontext } from "../helpers/kontext";

let t: TestKontext;
afterEach(() => t.server.stop());

const spustit = (args: Record<string, unknown>) => getVehiclePositions.spustit(getVehiclePositions.vstup.parse(args), t.ctx);
const data = () => JSON.parse(fixture("golemio/vehicles.json").toString());

describe("get_vehicle_positions", () => {
  test("polohy linky: zpoždění, poslední a další zastávka, výstup podle schématu", async () => {
    t = await testKontext();
    const d = data();
    const out = await spustit({ line: d.linka });
    expect(getVehiclePositions.vystup.parse(out)).toBeTruthy();
    expect(out.vozidla.length).toBe(d.features.length);
    const f = d.features[0].properties;
    expect(out.vozidla[0]).toMatchObject({
      linka: d.linka,
      trip_id: f.trip.gtfs.trip_id,
      zpozdeni_s: f.last_position.delay.actual,
      posledni_zastavka: { id: f.last_position.last_stop.id },
      dalsi_zastavka: { id: f.last_position.next_stop.id },
      vzdalenost_m: null,
    });
    expect(t.server.zaznamy.find((z) => z.cesta.endsWith("/vehiclepositions"))!.query).toContain(`routeShortName=${d.linka}`);
  });

  test("near_stop: řazení podle vzdálenosti od zastávky", async () => {
    t = await testKontext();
    const out = await spustit({ line: data().linka, near_stop: "Anděl" });
    expect(out.zastavka?.nazev).toBe("Anděl");
    const vzd = out.vozidla.map((v) => v.vzdalenost_m!);
    expect(vzd).toEqual([...vzd].sort((a, b) => a - b));
  });

  test("vozidla jiné linky se odfiltrují", async () => {
    t = await testKontext();
    const d = data();
    d.features[0].properties.trip.gtfs.route_short_name = "999";
    t.server.nastavit("/golemio/v2/vehiclepositions", json(d));
    const out = await spustit({ line: d.linka });
    expect(out.vozidla).toHaveLength(d.features.length - 1);
  });

  test("žádné vozidlo = prázdný seznam", async () => {
    t = await testKontext();
    t.server.nastavit("/golemio/v2/vehiclepositions", json({ type: "FeatureCollection", features: [] }));
    expect((await spustit({ line: "130" })).vozidla).toEqual([]);
  });

  test("bez klíče = chybi_klic", async () => {
    t = await testKontext({ klic: false });
    await expect(spustit({ line: "130" })).rejects.toMatchObject({ kod: "chybi_klic" });
  });
});

test("vzdalenostM: Radlická – Anděl zhruba 1,8 km", () => {
  const d = vzdalenostM(50.0585, 14.3888, 50.0706, 14.4036);
  expect(d).toBeGreaterThan(1500);
  expect(d).toBeLessThan(2100);
});

import { aswId, getTransfers, minuty } from "../../src/tools/transfers";
import { fixture, json, testKontext, type TestKontext } from "../helpers/kontext";
import { soubor } from "../helpers/replayServer";

let t: TestKontext;
afterEach(() => t.server.stop());

const spustit = (args: Record<string, unknown>) => getTransfers.spustit(getTransfers.vstup.parse(args), t.ctx);

/** Nahraný detail: tramvaj 9, vůz 8568. */
const detail = (zmena: (trip: Record<string, any>) => void = () => undefined) => {
  const d = JSON.parse(fixture("golemio/trip-detail.json").toString());
  zmena(d.properties.trip);
  return d;
};
const TRIP = "9_30575_261019";
const DETAIL = `/golemio/v2/vehiclepositions/${TRIP}`;
const TABLO = "/golemio/v4/pid/transferboards";
const dotazTabla = () => t.server.zaznamy.filter((z) => z.cesta === TABLO).map((z) => new URLSearchParams(z.query));

async function kontext(d: unknown = detail()): Promise<void> {
  t = await testKontext();
  t.server.nastavit(DETAIL, json(d)).nastavit(TABLO, soubor("golemio/transferboards.json", "application/json"));
}

describe("get_transfers", () => {
  test("tramvaj: tablo podle vozu a uzlu, garantované přestupy, bez volného textu", async () => {
    await kontext();
    const out = await spustit({ trip_id: TRIP, stop: "Anděl" });
    expect(getTransfers.vystup.parse(out)).toBeTruthy();
    const tablo = JSON.parse(fixture("golemio/transferboards.json").toString());
    expect(out.spoj).toEqual({ trip_id: TRIP, linka: "9", vozidlo: "8568" });
    expect(out.zastavka).toEqual({ nazev: tablo.stop_name, nastupiste: tablo.platform_code });
    expect(out.prestupy).toHaveLength(tablo.departures.length);
    const d0 = tablo.departures[0];
    expect(out.prestupy[0]).toEqual({
      linka: d0.route.short_name,
      typ: "tram",
      cil: d0.trip.headsign,
      za_minut: Number(d0.departure_timestamp.minutes[0]),
      nastupiste: d0.stop.platform_code,
      garantovany: false,
      bezbarierove: d0.trip.is_wheelchair_accessible,
      nahradni_doprava: false,
      trip_id: d0.trip.id,
    });
    expect(out.ma_infotexty).toBe(tablo.infotexts.length > 0);
    for (const it of tablo.infotexts) expect(JSON.stringify(out)).not.toContain(it.text.cs);
    const q = dotazTabla()[0]!;
    expect(Object.fromEntries(q)).toEqual({ aswId: "1040", vehicleRegistrationNumber: "8568", routeType: "0", limit: "8" });
  });

  test("zastávka jako GTFS id = konkrétní sloupek uzlu", async () => {
    await kontext();
    await spustit({ trip_id: TRIP, stop: "U1040Z1P", limit: 3 });
    expect(dotazTabla()[0]!.get("aswId")).toBe("1040_1");
    expect(dotazTabla()[0]!.get("limit")).toBe("3");
  });

  test("vlak: podle CIS zastávky a čísla vlaku", async () => {
    await kontext(
      detail((trip) => {
        trip.gtfs.route_type = 2;
        trip.cis = { trip_number: 2547 };
        trip.vehicle_registration_number = null;
      }),
    );
    await spustit({ trip_id: TRIP, stop: "Smíchovské nádraží" });
    expect(Object.fromEntries(dotazTabla()[0]!)).toEqual({ cisId: "28004", tripNumber: "2547", routeType: "2", limit: "8" });
  });

  test("metro: tablo není, bez dotazu na Golemio", async () => {
    await kontext(detail((trip) => (trip.gtfs.route_type = 1)));
    await expect(spustit({ trip_id: TRIP, stop: "Anděl" })).rejects.toMatchObject({ kod: "nenalezeno" });
    expect(dotazTabla()).toHaveLength(0);
  });

  test("spoj, který nejede (404), a vůz bez čísla = nenalezeno", async () => {
    t = await testKontext();
    await expect(spustit({ trip_id: TRIP, stop: "Anděl" })).rejects.toMatchObject({ kod: "nenalezeno" });
    t.server.nastavit(DETAIL, json(detail((trip) => (trip.vehicle_registration_number = null))));
    t.ctx.cache.vymazat();
    await expect(spustit({ trip_id: TRIP, stop: "Anděl" })).rejects.toMatchObject({ kod: "nenalezeno" });
  });

  test("bez klíče = chybi_klic", async () => {
    t = await testKontext({ klic: false });
    await expect(spustit({ trip_id: TRIP, stop: "Anděl" })).rejects.toMatchObject({ kod: "chybi_klic" });
  });

  test("neočekávaný formát tabla = neplatna_odpoved", async () => {
    await kontext();
    t.server.nastavit(TABLO, json({ departures: "ne" }));
    await expect(spustit({ trip_id: TRIP, stop: "Anděl" })).rejects.toMatchObject({ kod: "neplatna_odpoved" });
  });
});

test("minuty: čísla, <1 a neplatné hodnoty", () => {
  expect(minuty("4")).toBe(4);
  expect(minuty("<1")).toBe(0);
  expect(minuty("")).toBeNull();
  expect(minuty("asi 3")).toBeNull();
  expect(minuty(undefined)).toBeNull();
});

test("aswId: sloupek z GTFS id, jinak uzel", () => {
  expect(aswId(1040, ["U1040Z1P"])).toBe("1040_1");
  expect(aswId(1040, ["U1040Z1P", "U1040Z2P"])).toBe("1040");
  expect(aswId(null, ["U957Z101P", "U957Z102P"])).toBe("957");
  expect(aswId(null, [])).toBeNull();
});

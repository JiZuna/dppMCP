/**
 * Výřez GTFS PID pro testy (tests/fixtures/gtfs/pid-vyrez.zip):
 *   npm run build:gtfs-slice -- <cesta k PID_GTFS.zip>
 * Linky B, 4, 5, 12, 15, 21, 130; služby aktivní 30. 11.–6. 12. 2026; spoje s prvním odjezdem 14:00–26:00.
 * Zastávky jen použité, přestupy jen mezi nimi. Data © ROPID, CC BY 4.0.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { cistTabulku } from "../src/gtfs/csv";
import { cistAdresar, otevritPolozku } from "../src/gtfs/zip";
import { casNaSekundy } from "../src/raptor/build";
import { vytvoritZip } from "../tests/helpers/zipZapis";

const LINKY = new Set(["B", "4", "5", "12", "15", "21", "130"]);
const OD = "20261130";
const DO = "20261206";

function csvPole(v: string): string {
  return /[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

async function main(): Promise<void> {
  const zip = process.argv[2];
  if (!zip) throw new Error("Zadej cestu k PID_GTFS.zip.");
  const adresar = await cistAdresar(zip);
  const cist = async (jmeno: string) => {
    const p = adresar.get(jmeno);
    if (!p) throw new Error(`chybí ${jmeno}`);
    const radky: Record<string, string>[] = [];
    let hlavicka: string[] = [];
    for await (const r of cistTabulku(await otevritPolozku(zip, p))) {
      if (hlavicka.length === 0) hlavicka = SLOUPCE[jmeno]!;
      radky.push(Object.fromEntries(hlavicka.map((h) => [h, r(h)])));
    }
    return radky;
  };
  const zapsat = (jmeno: string, radky: Record<string, string>[]) =>
    [SLOUPCE[jmeno]!.join(","), ...radky.map((r) => SLOUPCE[jmeno]!.map((h) => csvPole(r[h] ?? "")).join(","))].join("\n") + "\n";

  const routes = (await cist("routes.txt")).filter((r) => LINKY.has(r.route_short_name!));
  const routeIds = new Set(routes.map((r) => r.route_id!));
  const calendar = (await cist("calendar.txt")).filter((r) => r.start_date! <= DO && r.end_date! >= OD);
  const calDates = (await cist("calendar_dates.txt")).filter((r) => r.date! >= OD && r.date! <= DO);
  const sluzby = new Set([...calendar.map((r) => r.service_id!), ...calDates.map((r) => r.service_id!)]);
  const tripsVse = (await cist("trips.txt")).filter((r) => routeIds.has(r.route_id!) && sluzby.has(r.service_id!));
  const tripIds = new Set(tripsVse.map((r) => r.trip_id!));
  const stVse = (await cist("stop_times.txt")).filter((r) => tripIds.has(r.trip_id!));
  const prvni = new Map<string, number>();
  for (const r of stVse) if (r.stop_sequence === "1" || !prvni.has(r.trip_id!)) prvni.set(r.trip_id!, Math.min(prvni.get(r.trip_id!) ?? Infinity, casNaSekundy(r.departure_time!)));
  const ponechat = new Set([...prvni].filter(([, t]) => t >= 14 * 3600 && t <= 26 * 3600).map(([id]) => id));
  const trips = tripsVse.filter((r) => ponechat.has(r.trip_id!));
  const stopTimes = stVse.filter((r) => ponechat.has(r.trip_id!));
  const pouziteSluzby = new Set(trips.map((r) => r.service_id!));
  const stopIds = new Set(stopTimes.map((r) => r.stop_id!));
  const stops = (await cist("stops.txt")).filter((r) => stopIds.has(r.stop_id!));
  const transfers = (await cist("transfers.txt")).filter((r) => !r.from_trip_id && stopIds.has(r.from_stop_id!) && stopIds.has(r.to_stop_id!));
  const feedInfo = await cist("feed_info.txt");

  const vystup = vytvoritZip({
    "feed_info.txt": zapsat("feed_info.txt", feedInfo),
    "routes.txt": zapsat("routes.txt", routes),
    "calendar.txt": zapsat("calendar.txt", calendar.filter((r) => pouziteSluzby.has(r.service_id!))),
    "calendar_dates.txt": zapsat("calendar_dates.txt", calDates.filter((r) => pouziteSluzby.has(r.service_id!))),
    "trips.txt": zapsat("trips.txt", trips),
    "stop_times.txt": zapsat("stop_times.txt", stopTimes),
    "stops.txt": zapsat("stops.txt", stops),
    "transfers.txt": zapsat("transfers.txt", transfers),
  });
  const cil = join(__dirname, "..", "tests", "fixtures", "gtfs", "pid-vyrez.zip");
  writeFileSync(cil, vystup);
  console.log(`${cil}: ${Math.round(vystup.length / 1024)} kB, linek ${routes.length}, spojů ${trips.length}, zastavení ${stopTimes.length}, zastávek ${stops.length}`);
}

const SLOUPCE: Record<string, string[]> = {
  "feed_info.txt": ["feed_publisher_name", "feed_publisher_url", "feed_lang", "feed_start_date", "feed_end_date"],
  "routes.txt": ["route_id", "agency_id", "route_short_name", "route_long_name", "route_type"],
  "calendar.txt": ["service_id", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday", "start_date", "end_date"],
  "calendar_dates.txt": ["service_id", "date", "exception_type"],
  "trips.txt": ["route_id", "service_id", "trip_id", "trip_headsign", "direction_id"],
  "stop_times.txt": ["trip_id", "arrival_time", "departure_time", "stop_id", "stop_sequence", "pickup_type", "drop_off_type"],
  "stops.txt": ["stop_id", "stop_name", "stop_lat", "stop_lon", "location_type", "parent_station", "platform_code", "asw_node_id", "asw_stop_id"],
  "transfers.txt": ["from_stop_id", "to_stop_id", "transfer_type", "min_transfer_time", "from_trip_id", "to_trip_id"],
};

main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});

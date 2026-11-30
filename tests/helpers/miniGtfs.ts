import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vytvoritZip } from "./zipZapis";

/**
 * Malé ručně psané GTFS pro testy okrajových případů. Zastávky leží na přímce po ~1 km
 * (pěšky mezi nimi nejde, okruh je 400 m), pokud test neurčí jinak.
 */
export interface MiniGtfs {
  zastavky: [id: string, nazev: string, lat: number, lon: number, uzel?: number][];
  linky: [id: string, nazev: string, typ: number][];
  /** spoj: [trip_id, route_id, service_id, cíl, [[stop_id, příjezd, odjezd, pickup?, dropoff?], …]] */
  spoje: [string, string, string, string, [string, string, string, string?, string?][]][];
  kalendar?: string[];
  vyjimky?: string[];
  prestupy?: string[];
}

export const KAL_VSEDNI = "VSEDNI,1,1,1,1,1,0,0,20261130,20261213";
export const KAL_VIKEND = "VIKEND,0,0,0,0,0,1,1,20261130,20261213";

export function miniZip(g: MiniGtfs): string {
  const csv = (h: string, radky: string[]) => [h, ...radky].join("\n") + "\n";
  const soubory = {
    "feed_info.txt": csv("feed_publisher_name,feed_start_date,feed_end_date", ["test,20261130,20261213"]),
    "routes.txt": csv("route_id,route_short_name,route_type", g.linky.map((l) => l.join(","))),
    "stops.txt": csv(
      "stop_id,stop_name,stop_lat,stop_lon,location_type,asw_node_id",
      g.zastavky.map(([id, n, lat, lon, uzel]) => `${id},"${n}",${lat},${lon},0,${uzel ?? ""}`),
    ),
    "calendar.txt": csv("service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date", g.kalendar ?? [KAL_VSEDNI, KAL_VIKEND]),
    "calendar_dates.txt": csv("service_id,date,exception_type", g.vyjimky ?? []),
    "trips.txt": csv("route_id,service_id,trip_id,trip_headsign", g.spoje.map(([t, r, s, cil]) => `${r},${s},${t},"${cil}"`)),
    "stop_times.txt": csv(
      "trip_id,arrival_time,departure_time,stop_id,stop_sequence,pickup_type,drop_off_type",
      g.spoje.flatMap(([t, , , , st]) => st.map(([z, a, d, p, o], i) => `${t},${a},${d},${z},${i + 1},${p ?? 0},${o ?? 0}`)),
    ),
    "transfers.txt": csv("from_stop_id,to_stop_id,transfer_type,min_transfer_time,from_trip_id,to_trip_id", g.prestupy ?? []),
  };
  const dir = mkdtempSync(join(tmpdir(), "dpp-gtfs-"));
  const cesta = join(dir, "mini.zip");
  writeFileSync(cesta, vytvoritZip(soubory));
  return cesta;
}

/** Zastávky A–F po ~1,1 km na sever (bez pěších přesunů mezi nimi). */
export const PRIMKA: MiniGtfs["zastavky"] = ["A", "B", "C", "D", "E", "F"].map((id, i) => [id, `Zastávka ${id}`, 50 + i * 0.01, 14.4]);

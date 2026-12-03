import type { ServerResponse } from "node:http";
import type { Kontext } from "../../src/context";
import { spojePodleId, zastaveniSpoje } from "../../src/raptor/model";
import { tripUpdatesPb, type ZapisSpoje } from "./gtfsrtZapis";
import type { Obsluha } from "./replayServer";

export const TRIP_UPDATES = "/golemio/v2/vehiclepositions/gtfsrt/trip_updates.pb";

export function protobuf(spoje: ZapisSpoje[]): Obsluha {
  const telo = tripUpdatesPb(spoje);
  return (_req, res: ServerResponse) => {
    res.writeHead(200, { "content-type": "application/octet-stream" });
    res.end(telo);
  };
}

export interface VolbyZivehoSpoje {
  /** Zpoždění podle pořadí zastavení (od 1); undefined = pro zastavení záznam není */
  zpozdeni?: (poradi: number) => number | undefined;
  zruseno?: boolean;
  vozidlo?: string;
  /** Jiný den začátku (test, že se živá data jiného dne nepoužijí) */
  startDatum?: string;
  preskocit?: number[];
}

/** Živá data ke spoji z výřezu GTFS: zastávky, začátek a pořadí podle jízdního řádu dne. */
export async function zivySpoj(ctx: Kontext, datum: string, tripId: string, v: VolbyZivehoSpoje = {}): Promise<ZapisSpoje> {
  const { jr } = await ctx.jizdniRad.den(datum);
  const [spoj] = spojePodleId(jr, tripId);
  if (spoj === undefined) throw new Error(`spoj ${tripId} ve výřezu není`);
  const zs = zastaveniSpoje(jr, spoj);
  const s = zs[0]!.odjezd;
  const dvoj = (n: number) => String(n).padStart(2, "0");
  return {
    tripId,
    startDatum: v.startDatum ?? datum,
    startCas: `${dvoj(Math.floor(s / 3600))}:${dvoj(Math.floor((s % 3600) / 60))}:${dvoj(s % 60)}`,
    zruseno: v.zruseno,
    vozidlo: v.vozidlo,
    zastaveni: zs.flatMap((x, i) => {
      const d = v.zpozdeni?.(i + 1);
      return d === undefined ? [] : [{ poradi: i + 1, stopId: jr.zastId[x.zast]!, prijezd: d, odjezd: d, preskoceno: v.preskocit?.includes(i + 1) }];
    }),
  };
}

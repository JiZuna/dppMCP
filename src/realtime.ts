import type { Kontext } from "./context.js";
import { dekodovatTripUpdates, type GtfsRtSpoj, type RtZastaveni } from "./sources/gtfsrt.js";
import { zacatekDneGtfs } from "./time.js";

/**
 * Živá data o spojích z GTFS-RT trip updates (Golemio, bez klíče): zpoždění po zastaveních a zrušené spoje.
 * Feed se stahuje nejvýš jednou za cache_s.trip_updates a sdílí ho get_trip i plan_journey.
 */

/** Nejvýš o kolik se smí lišit začátek spoje v živých datech a v jízdním řádu, aby šlo o stejnou jízdu. */
const TOLERANCE_MS = 3 * 3600_000;

/** Začátek spoje (start_date + start_time, i přes 24:00) jako epoch ms; neplatné = null. */
export function startSpojeMs(s: GtfsRtSpoj): number | null {
  if (!s.startDatum || !/^\d{8}$/.test(s.startDatum) || !s.startCas) return null;
  const m = /^(\d{1,2}):(\d{2}):(\d{2})$/.exec(s.startCas);
  if (!m) return null;
  return zacatekDneGtfs(s.startDatum) + (Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])) * 1000;
}

export class RealtimeData {
  private readonly podleTrip = new Map<string, GtfsRtSpoj[]>();

  constructor(
    /** Čas vytvoření feedu (epoch ms), když ho zdroj uvádí */
    readonly casMs: number | null,
    spoje: GtfsRtSpoj[],
  ) {
    for (const s of spoje) {
      const l = this.podleTrip.get(s.tripId);
      if (l) l.push(s);
      else this.podleTrip.set(s.tripId, [s]);
    }
  }

  vsechny(tripId: string): readonly GtfsRtSpoj[] {
    return this.podleTrip.get(tripId) ?? [];
  }

  /**
   * Jízda spoje, jejíž začátek je nejblíž `startMs` (nejvýš 3 h). Stejný trip_id jede každý den,
   * proto se bez času začátku vrátí jen jednoznačná shoda.
   */
  najit(tripId: string, startMs: number | null): GtfsRtSpoj | null {
    const l = this.vsechny(tripId);
    if (l.length === 0) return null;
    if (startMs === null) return l.length === 1 ? l[0]! : null;
    let nejlepsi: GtfsRtSpoj | null = null;
    let rozdil = Infinity;
    for (const s of l) {
      const st = startSpojeMs(s);
      if (st === null) {
        if (l.length === 1) return s;
        continue;
      }
      const d = Math.abs(st - startMs);
      if (d < rozdil) {
        nejlepsi = s;
        rozdil = d;
      }
    }
    return rozdil <= TOLERANCE_MS ? nejlepsi : null;
  }
}

export async function nacistRealtime(ctx: Kontext): Promise<RealtimeData> {
  return ctx.cache.ziskat("trip_updates", ctx.cacheS.trip_updates * 1000, async () => {
    const f = dekodovatTripUpdates(await ctx.golemio.tripUpdatesPb());
    return new RealtimeData(f.cas === null ? null : f.cas * 1000, f.spoje);
  });
}

export interface Odhad {
  /** Zpoždění v sekundách; null = živá data pro toto zastavení nejsou */
  prijezd: number | null;
  odjezd: number | null;
  preskoceno: boolean;
}

const bezVerze = (id: string) => id.replace(/_\d+$/, "");

/**
 * Přiřadí zastavením spoje (v pořadí jízdního řádu) záznamy z živých dat. Postupuje monotónně podle stop_id,
 * takže sedí i u okružních linek a u stop_sequence, které nezačíná od 1. Záznam bez stop_id se páruje podle pořadí.
 */
function zarovnat(rt: GtfsRtSpoj, stopIds: readonly string[]): (RtZastaveni | null)[] {
  const out: (RtZastaveni | null)[] = stopIds.map(() => null);
  const z = [...rt.zastaveni].sort((a, b) => (a.poradi ?? 0) - (b.poradi ?? 0));
  let j = 0;
  for (let i = 0; i < stopIds.length && j < z.length; i++) {
    const id = bezVerze(stopIds[i]!);
    for (let k = j; k < z.length; k++) {
      const u = z[k]!;
      if (u.stopId !== null ? bezVerze(u.stopId) === id : u.poradi === i + 1) {
        out[i] = u;
        j = k + 1;
        break;
      }
    }
  }
  return out;
}

/**
 * Odhad zpoždění na každém zastavení spoje. Podle GTFS-RT se zpoždění šíří po trase dál, dokud nepřijde další záznam;
 * zastavení před prvním záznamem zůstanou bez odhadu. Absolutní čas ze zdroje se převede na zpoždění proti plánu.
 */
export function odhadySpoje(rt: GtfsRtSpoj, stopIds: readonly string[], planPrijezdMs: readonly number[], planOdjezdMs: readonly number[]): Odhad[] {
  const zar = zarovnat(rt, stopIds);
  let posledni: number | null = rt.zastaveni.length === 0 ? rt.zpozdeni : null;
  return stopIds.map((_, i) => {
    const u = zar[i];
    if (!u) return { prijezd: posledni, odjezd: posledni, preskoceno: false };
    let pr = u.prijezdZpozdeni ?? (u.prijezdCas !== null ? Math.round((u.prijezdCas * 1000 - planPrijezdMs[i]!) / 1000) : null);
    let od = u.odjezdZpozdeni ?? (u.odjezdCas !== null ? Math.round((u.odjezdCas * 1000 - planOdjezdMs[i]!) / 1000) : null);
    pr ??= od;
    od ??= pr;
    if (od === null) return { prijezd: posledni, odjezd: posledni, preskoceno: u.preskoceno };
    posledni = od;
    return { prijezd: pr, odjezd: od, preskoceno: u.preskoceno };
  });
}

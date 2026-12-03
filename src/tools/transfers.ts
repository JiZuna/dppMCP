import { z } from "zod";
import { DppError } from "../errors.js";
import type { DotazPrestupu } from "../sources/golemio.js";
import { doPrahy } from "../time.js";
import { IsoCas, nastroj, TripIdVstup, TypVozidla, typVozidla, ZastavkaVstup } from "./common.js";
import { rozpoznatZastavku } from "./resolve.js";

const Prestup = z.object({
  linka: z.string(),
  typ: TypVozidla,
  cil: z.string().describe("Cílová zastávka spoje (z jízdního řádu)"),
  za_minut: z.number().int().nullable().describe("Za kolik minut od teď odjíždí (podle živých dat)"),
  nastupiste: z.string().nullable(),
  garantovany: z.boolean().describe("Garantovaný přestup: spoj na příjezd tvého vozidla počká"),
  bezbarierove: z.boolean().nullable(),
  nahradni_doprava: z.boolean(),
  trip_id: z.string(),
});

const NEJEDE =
  "Spoj teď nejede nebo ho Golemio nesleduje. Přestupní tablo jde jen pro jedoucí spoj; jinak použij get_departures na přestupní zastávce.";

export const getTransfers = nastroj({
  name: "get_transfers",
  description:
    "Přestupní tablo PID: co jede ze zastávky, kde vystoupíš z jedoucího spoje (trip_id z get_departures, plan_journey nebo get_trip). " +
    "Golemio vybere navazující odjezdy, které jde z příjezdu tohoto vozidla stihnout, a označí garantované přestupy (spoj počká). " +
    "Zastávka zahrnuje celý uzel i související stanice metra a vlaku. Funguje pro tramvaje, autobusy, trolejbusy a vlaky; " +
    "pro metro tablo není, tam použij get_departures. Výstup neobsahuje informační texty z tabla; když nějaké platí, je ma_infotexty true.",
  vstup: z
    .object({
      trip_id: TripIdVstup.describe("trip_id spoje, ve kterém jedeš"),
      stop: ZastavkaVstup.describe("Kde vystupuješ: název zastávky nebo GTFS id"),
      limit: z.number().int().min(1).max(30).default(8).describe("Nejvýš kolik odjezdů (1–30)"),
    })
    .strict(),
  vystup: z.object({
    spoj: z.object({ trip_id: z.string(), linka: z.string().nullable(), vozidlo: z.string().nullable().describe("Evidenční číslo vozidla") }),
    zastavka: z.object({ nazev: z.string().nullable(), nastupiste: z.string().nullable() }),
    prestupy: z.array(Prestup),
    ma_infotexty: z.boolean(),
    aktualizovano: IsoCas,
  }),
  anotace: { title: "Přestupy ze spoje", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  async spustit(args, ctx) {
    const zastavka = await rozpoznatZastavku(ctx, args.stop);
    const detail = await ctx.cache.ziskat(`spoj:${args.trip_id}`, ctx.cacheS.vehicles * 1000, () => ctx.golemio.detailSpoje(args.trip_id));
    if (!detail) throw new DppError("nenalezeno", NEJEDE);
    const trip = detail.properties.trip;
    const typLinky = trip.gtfs.route_type ?? null;

    let dotaz: DotazPrestupu;
    if (typLinky === 1) {
      throw new DppError("nenalezeno", "Pro metro přestupní tablo není (vozy metra nemají evidenční číslo). Použij get_departures na přestupní zastávce.");
    } else if (typLinky === 2) {
      const cis = zastavka.skupina?.cis ?? null;
      const cislo = trip.cis?.trip_number ?? null;
      if (cis === null || cislo === null) throw new DppError("nenalezeno", "U tohoto vlaku nebo zastávky chybí číslo vlaku nebo CIS; použij get_departures.");
      dotaz = { druh: "vlak", cisId: cis, cisloVlaku: cislo, limit: args.limit };
    } else {
      const vuz = trip.vehicle_registration_number ?? null;
      const asw = aswId(zastavka.skupina?.uzel ?? null, zastavka.gtfsIds);
      if (vuz === null || typLinky === null) throw new DppError("nenalezeno", NEJEDE);
      if (asw === null) throw new DppError("nenalezeno", "Zastávku nejde převést na označení uzlu; zkus název zastávky.");
      dotaz = { druh: "vuz", aswId: asw, vuz, typLinky, limit: args.limit };
    }

    const klic = `prestupy:${JSON.stringify(dotaz)}`;
    const data = await ctx.cache.ziskat(klic, ctx.cacheS.departures * 1000, () => ctx.golemio.prestupy(dotaz));
    const reg = trip.vehicle_registration_number;
    return {
      spoj: { trip_id: args.trip_id, linka: trip.gtfs.route_short_name ?? null, vozidlo: reg === null || reg === undefined ? null : String(reg) },
      zastavka: { nazev: data.zastavka ?? zastavka.skupina?.nazev ?? null, nastupiste: data.nastupiste },
      prestupy: data.odjezdy.map((d) => ({
        linka: d.route.short_name ?? "",
        typ: typVozidla(d.route.type),
        cil: d.trip.headsign,
        za_minut: minuty(d.departure_timestamp.minutes[0]),
        nastupiste: d.stop?.platform_code ?? null,
        garantovany: d.trip.is_guaranteed_transfer ?? false,
        bezbarierove: d.trip.is_wheelchair_accessible ?? null,
        nahradni_doprava: d.substitution_text !== null && d.substitution_text !== undefined,
        trip_id: d.trip.id,
      })),
      ma_infotexty: data.pocetInfotextu > 0,
      aktualizovano: doPrahy(ctx.now()),
    };
  },
});

/**
 * Uzel ASW pro přestupní tablo: konkrétní zastávka (U1040Z1P → 1040_1), když vstup byl GTFS id jedné zastávky,
 * jinak celý uzel (1040). Golemio k uzlu přidá i zastávky stejného jména a navazující stanice.
 */
export function aswId(uzel: number | null, gtfsIds: string[]): string | null {
  if (gtfsIds.length === 1) {
    const m = /^U(\d+)Z(\d+)/.exec(gtfsIds[0]!);
    if (m) return `${m[1]}_${m[2]}`;
  }
  if (uzel !== null) return String(uzel);
  const m = /^U(\d+)/.exec(gtfsIds[0] ?? "");
  return m ? m[1]! : null;
}

/** "4" → 4, "<1" → 0; jiné hodnoty null. */
export function minuty(v: string | undefined): number | null {
  if (v === undefined) return null;
  const s = v.trim();
  if (/^<\s*1$/.test(s)) return 0;
  return /^\d{1,4}$/.test(s) ? Number(s) : null;
}

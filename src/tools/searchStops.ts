import { z } from "zod";
import { nastroj } from "./common.js";

const Zastavka = z.object({
  nazev: z.string(),
  obec: z.string().nullable(),
  uzel: z.number().int(),
  gtfs_ids: z.array(z.string()),
  linky: z.array(z.string()),
  pasma: z.array(z.string()),
  lat: z.number(),
  lon: z.number(),
});

export const searchStops = nastroj({
  name: "search_stops",
  description:
    "Vyhledá zastávky PID podle názvu, toleruje chybějící diakritiku (např. „radlicka“). " +
    "Vrací skupiny zastávek se stejným názvem: GTFS id jednotlivých nástupišť, linky, tarifní pásma a polohu. " +
    "GTFS id lze předat do get_departures, get_disruptions a get_vehicle_positions.",
  vstup: z
    .object({
      query: z.string().trim().min(2).max(100).describe("Název zastávky nebo jeho část"),
      limit: z.number().int().min(1).max(20).default(10).describe("Nejvýš kolik výsledků (1–20)"),
    })
    .strict(),
  vystup: z.object({
    zastavky: z.array(Zastavka),
    data_k: z.string().nullable().describe("Kdy ROPID vygeneroval seznam zastávek"),
  }),
  anotace: { title: "Vyhledání zastávek PID", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  async spustit(args, ctx) {
    await ctx.zastavky.pripravit();
    const vysledky = ctx.zastavky.hledat(args.query, args.limit);
    return {
      zastavky: vysledky.map((s) => ({
        nazev: s.nazev,
        obec: s.obec,
        uzel: s.uzel,
        gtfs_ids: s.gtfsIds,
        linky: s.linky,
        pasma: s.pasma,
        lat: s.lat,
        lon: s.lon,
      })),
      data_k: ctx.zastavky.datumDat,
    };
  },
});

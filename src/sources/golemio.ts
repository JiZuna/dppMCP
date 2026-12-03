import { z } from "zod";
import { DppError } from "../errors.js";
import type { HttpClient } from "../http/fetcher.js";
import type { Secret } from "../secret.js";

/**
 * Golemio API (Operátor ICT). Klíč jde jen v hlavičce X-Access-Token, nikdy v adrese.
 * Dokumentace: https://api.golemio.cz/pid/docs/openapi/ (specifikace /docs/static/vp-output-gateway/openapi.json).
 * Schémata jsou úmyslně jen pro pole, která server používá; ostatní se zahodí.
 */

const Cas = z.string().max(40);
const CasNull = Cas.nullable().optional();

// --- Odjezdy /v2/pid/departureboards ---
// Pole `infotexts` (volný text) schéma záměrně NEPŘEBÍRÁ. Zjišťuje se jen, zda existují (viz pocetInfotextu).
const OdjezdSchema = z.object({
  departure_timestamp: z.object({ predicted: CasNull, scheduled: Cas }),
  delay: z
    .object({ is_available: z.boolean(), seconds: z.number().nullable().optional() })
    .nullable()
    .optional(),
  route: z.object({
    short_name: z.string().max(20).nullable(),
    type: z.number().nullable().optional(),
    is_night: z.boolean().optional(),
    is_substitute_transport: z.boolean().optional(),
  }),
  stop: z.object({ id: z.string().max(40), platform_code: z.string().max(20).nullable().optional() }),
  trip: z.object({
    id: z.string().max(80),
    headsign: z.string().max(200),
    is_at_stop: z.boolean().optional(),
    is_canceled: z.boolean().optional(),
    is_wheelchair_accessible: z.boolean().nullable().optional(),
  }),
});
export const OdjezdyOdpovedSchema = z.object({
  departures: z.array(OdjezdSchema),
  infotexts: z.array(z.unknown()).optional(),
});
export type GolemioOdjezd = z.infer<typeof OdjezdSchema>;

// --- Polohy vozidel /v2/vehiclepositions ---
const ZastavkaPolohySchema = z.object({ id: z.string().max(40).nullable().optional() }).nullable().optional();
const PolohaSchema = z.object({
  geometry: z.object({ coordinates: z.tuple([z.number(), z.number()]) }),
  properties: z.object({
    trip: z.object({
      gtfs: z.object({
        route_short_name: z.string().max(20).nullable().optional(),
        trip_id: z.string().max(80),
        trip_headsign: z.string().max(200).nullable().optional(),
      }),
      vehicle_registration_number: z.number().nullable().optional(),
    }),
    last_position: z.object({
      bearing: z.number().nullable().optional(),
      delay: z.object({ actual: z.number().nullable().optional() }).nullable().optional(),
      last_stop: ZastavkaPolohySchema,
      next_stop: ZastavkaPolohySchema,
      is_canceled: z.boolean().nullable().optional(),
      origin_timestamp: Cas,
      tracking: z.boolean().optional(),
      state_position: z.string().max(40).optional(),
    }),
  }),
});
export const PolohyOdpovedSchema = z.object({ features: z.array(PolohaSchema) });
export type GolemioPoloha = z.infer<typeof PolohaSchema>;

// --- Detail spoje /v2/vehiclepositions/{gtfsTripId} ---
// Jen aktuální poloha. includePositions (historie poloh) se neposílá: testovací prostředí s ním vrací 404 a historii nepotřebujeme.
const ZastavkaDetailuSchema = z
  .object({ id: z.string().max(40).nullable().optional(), sequence: z.number().nullable().optional() })
  .nullable()
  .optional();
const DetailSpojeSchema = z.object({
  geometry: z.object({ coordinates: z.tuple([z.number().nullable(), z.number().nullable()]) }).nullable().optional(),
  properties: z.object({
    trip: z.object({
      gtfs: z.object({
        route_id: z.string().max(20).nullable().optional(),
        route_short_name: z.string().max(20).nullable().optional(),
        route_type: z.number().nullable().optional(),
        trip_id: z.string().max(80),
        trip_headsign: z.string().max(200).nullable().optional(),
      }),
      cis: z.object({ trip_number: z.number().nullable().optional() }).nullable().optional(),
      start_timestamp: CasNull,
      vehicle_registration_number: z.number().nullable().optional(),
      wheelchair_accessible: z.boolean().nullable().optional(),
      air_conditioned: z.boolean().nullable().optional(),
    }),
    last_position: z.object({
      bearing: z.number().nullable().optional(),
      delay: z.object({ actual: z.number().nullable().optional() }).nullable().optional(),
      last_stop: ZastavkaDetailuSchema,
      next_stop: ZastavkaDetailuSchema,
      is_canceled: z.boolean().nullable().optional(),
      origin_timestamp: CasNull,
      speed: z.number().nullable().optional(),
      state_position: z.string().max(40).nullable().optional(),
      tracking: z.boolean().nullable().optional(),
    }),
  }),
});
export type DetailSpoje = z.infer<typeof DetailSpojeSchema>;

// --- Přestupní tablo /v4/pid/transferboards ---
// Volný text (infotexts, substitution_text) schéma NEPŘEBÍRÁ: zjišťuje se jen, zda existuje.
const PrestupSchema = z.object({
  departure_timestamp: z.object({ minutes: z.array(z.string().max(10)).max(5) }),
  route: z.object({ short_name: z.string().max(20).nullable().optional(), type: z.number().nullable().optional() }),
  stop: z.object({ platform_code: z.string().max(20).nullable().optional() }).nullable().optional(),
  trip: z.object({
    headsign: z.string().max(200),
    id: z.string().max(80),
    is_wheelchair_accessible: z.boolean().nullable().optional(),
    is_guaranteed_transfer: z.boolean().nullable().optional(),
  }),
  substitution_text: z.unknown().optional(),
});
const PrestupyOdpovedSchema = z.object({
  stop_name: z.string().max(200).nullable().optional(),
  platform_code: z.string().max(20).nullable().optional(),
  departures: z.array(PrestupSchema),
  infotexts: z.array(z.unknown()).optional(),
});
export type GolemioPrestup = z.infer<typeof PrestupSchema>;

/** Dotaz na přestupní tablo: autobus a tramvaj podle evidenčního čísla vozu a uzlu ASW, vlak podle čísla vlaku a CIS. */
export type DotazPrestupu =
  | { druh: "vuz"; aswId: string; vuz: number; typLinky: number; limit: number }
  | { druh: "vlak"; cisId: number; cisloVlaku: number; limit: number };

/** GTFS-RT trip updates celé PID mají kolem 4 MB; mez stejná jako u dekodéru. */
const MAX_TRIP_UPDATES = 20_000_000;

// --- Události JIS /v1/jis/events/custom-format (mimořádnosti, výluky, změny) ---
// Texty se stejně zkracují na výstupu; horní mez jen chrání paměť. Typ a závažnost jako řetězec:
// nová hodnota v produkci nesmí shodit celý zdroj (neznámý typ = "zmena", neznámá závažnost = "info").
const Prelozeno = z.object({ cs: z.string().max(200_000).nullable().optional() }).nullable().optional();
const JisUdalostSchema = z.object({
  id: z.string().max(80),
  type: z.string().max(40),
  header_text: Prelozeno,
  description_text: Prelozeno,
  severity_level: z.string().max(20).nullable().optional(),
  active_period: z.object({ start: Cas, end: CasNull }),
  informed_entity: z
    .object({
      routes: z
        .array(z.object({ route_id: z.string().max(20).nullable().optional(), route_short_name: z.string().max(20).nullable().optional() }))
        .nullable()
        .optional(),
    })
    .nullable()
    .optional(),
});
export const JisOdpovedSchema = z.array(JisUdalostSchema);
export type JisUdalost = z.infer<typeof JisUdalostSchema>;

// --- Infotexty /v3/pid/infotexts ---
const InfotextSchema = z.object({
  id: z.string().max(80),
  text: z.string().max(200_000),
  valid_from: CasNull,
  valid_to: CasNull,
  priority: z.enum(["low", "normal", "high"]).optional(),
  related_stops: z.array(z.object({ id: z.string().max(40), name: z.string().max(200).optional() })).default([]),
});
export const InfotextyOdpovedSchema = z.array(InfotextSchema);
export type Infotext = z.infer<typeof InfotextSchema>;

function parsovat<T>(schema: z.ZodType<T>, telo: Buffer, co: string): T {
  let json: unknown;
  try {
    json = JSON.parse(telo.toString("utf8"));
  } catch {
    throw new DppError("neplatna_odpoved", `Golemio vrátilo neplatný JSON (${co}).`);
  }
  const r = schema.safeParse(json);
  if (!r.success) throw new DppError("neplatna_odpoved", `Golemio vrátilo neočekávaný formát (${co}).`);
  return r.data;
}

/**
 * Pole položek ověřené po jedné: neplatná položka se přeskočí, aby jedna nečekaná položka neshodila celý zdroj.
 * Když neprojde žádná z neprázdného pole, je to chyba formátu.
 */
function parsovatPolozky<T>(schema: z.ZodType<T>, telo: Buffer, co: string): { polozky: T[]; vynechano: number } {
  const pole = parsovat(z.array(z.unknown()), telo, co);
  const polozky: T[] = [];
  for (const p of pole) {
    const r = schema.safeParse(p);
    if (r.success) polozky.push(r.data);
  }
  if (pole.length > 0 && polozky.length === 0) throw new DppError("neplatna_odpoved", `Golemio vrátilo neočekávaný formát (${co}).`);
  return { polozky, vynechano: pole.length - polozky.length };
}

export class GolemioClient {
  /** Počet přeskočených neplatných položek v posledním dotazu podle zdroje (diagnostika). */
  readonly vynechano: Record<"jis" | "infotext", number> = { jis: 0, infotext: 0 };

  constructor(
    private readonly http: HttpClient,
    private readonly baseUrl: string,
    private readonly klic: Secret | undefined,
  ) {}

  get maKlic(): boolean {
    return this.klic !== undefined;
  }

  private hlavicky(): Record<string, string> {
    if (!this.klic) throw new DppError("chybi_klic", "Chybí klíč Golemio (proměnná GOLEMIO_API_KEY, v režimu test GOLEMIO_API_KEY_TEST).");
    return { "X-Access-Token": this.klic.value(), Accept: "application/json" };
  }

  private adresa(cesta: string, parametry: [string, string][]): string {
    const qs = parametry.map(([k, v]) => `${encodeURIComponent(k).replace(/%5B%5D$/, "[]")}=${encodeURIComponent(v)}`).join("&");
    return `${this.baseUrl}${cesta}${qs ? `?${qs}` : ""}`;
  }

  async odjezdy(gtfsIds: string[], minutDopredu: number, limit: number): Promise<{ odjezdy: GolemioOdjezd[]; pocetInfotextu: number }> {
    const p: [string, string][] = gtfsIds.slice(0, 100).map((id) => ["ids[]", id]);
    p.push(["minutesAfter", String(minutDopredu)], ["limit", String(limit)], ["mode", "departures"], ["order", "real"], ["preferredTimezone", "Europe_Prague"]);
    const res = await this.http.get(this.adresa("/v2/pid/departureboards", p), { hlavicky: this.hlavicky() });
    const d = parsovat(OdjezdyOdpovedSchema, res.telo, "odjezdy");
    return { odjezdy: d.departures, pocetInfotextu: d.infotexts?.length ?? 0 };
  }

  async polohy(linka: string): Promise<GolemioPoloha[]> {
    const p: [string, string][] = [
      ["routeShortName", linka],
      ["limit", "500"],
      ["preferredTimezone", "Europe_Prague"],
    ];
    const res = await this.http.get(this.adresa("/v2/vehiclepositions", p), { hlavicky: this.hlavicky() });
    return parsovat(PolohyOdpovedSchema, res.telo, "polohy").features;
  }

  async jisUdalosti(od: Date, do_: Date): Promise<JisUdalost[]> {
    const p: [string, string][] = [
      ["displayPeriodStart", od.toISOString()],
      ["displayPeriodEnd", do_.toISOString()],
    ];
    const res = await this.http.get(this.adresa("/v1/jis/events/custom-format", p), { hlavicky: this.hlavicky() });
    const { polozky, vynechano } = parsovatPolozky(JisUdalostSchema, res.telo, "události JIS");
    this.vynechano.jis = vynechano;
    return polozky.filter((u) => u.type !== "INTERNAL");
  }

  async infotexty(vcetneBudoucich: boolean): Promise<Infotext[]> {
    const res = await this.http.get(this.adresa("/v3/pid/infotexts", [["includeFuture", String(vcetneBudoucich)]]), { hlavicky: this.hlavicky() });
    const { polozky, vynechano } = parsovatPolozky(InfotextSchema, res.telo, "infotexty");
    this.vynechano.infotext = vynechano;
    return polozky;
  }

  /** Aktuální poloha a stav jednoho spoje. null = spoj teď nejede nebo ho Golemio nezná (404). */
  async detailSpoje(tripId: string): Promise<DetailSpoje | null> {
    const cesta = `/v2/vehiclepositions/${encodeURIComponent(tripId)}`;
    try {
      const res = await this.http.get(this.adresa(cesta, [["preferredTimezone", "Europe_Prague"]]), { hlavicky: this.hlavicky() });
      return parsovat(DetailSpojeSchema, res.telo, "detail spoje");
    } catch (e) {
      if (e instanceof DppError && e.kod === "nenalezeno") return null;
      throw e;
    }
  }

  async prestupy(d: DotazPrestupu): Promise<{ zastavka: string | null; nastupiste: string | null; odjezdy: GolemioPrestup[]; pocetInfotextu: number }> {
    const p: [string, string][] =
      d.druh === "vuz"
        ? [
            ["aswId", d.aswId],
            ["vehicleRegistrationNumber", String(d.vuz)],
            ["routeType", String(d.typLinky)],
          ]
        : [
            ["cisId", String(d.cisId)],
            ["tripNumber", String(d.cisloVlaku)],
            ["routeType", "2"],
          ];
    p.push(["limit", String(d.limit)]);
    const res = await this.http.get(this.adresa("/v4/pid/transferboards", p), { hlavicky: this.hlavicky() });
    const o = parsovat(PrestupyOdpovedSchema, res.telo, "přestupy");
    return { zastavka: o.stop_name ?? null, nastupiste: o.platform_code ?? null, odjezdy: o.departures, pocetInfotextu: o.infotexts?.length ?? 0 };
  }

  /** GTFS-RT trip updates (protobuf): zpoždění po zastaveních a zrušené spoje. Klíč nepotřebuje, proto se neposílá. */
  async tripUpdatesPb(): Promise<Buffer> {
    const res = await this.http.get(this.adresa("/v2/vehiclepositions/gtfsrt/trip_updates.pb", []), {
      hlavicky: { Accept: "application/x-protobuf" },
      maxBytes: MAX_TRIP_UPDATES,
    });
    return res.telo;
  }

  /** GTFS-RT service alerts (protobuf). Klíč nepotřebuje, proto se neposílá. */
  async alertsPb(): Promise<Buffer> {
    const res = await this.http.get(this.adresa("/v2/vehiclepositions/gtfsrt/alerts.pb", []), { hlavicky: { Accept: "application/x-protobuf" } });
    return res.telo;
  }
}

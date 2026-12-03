import { z } from "zod";
import type { Kontext } from "../context.js";
import { bezpecnaChyba, DppError } from "../errors.js";
import { spojePodleId, vzorSpoje, zastaveniSpoje, type JizdniRad } from "../raptor/model.js";
import { nacistRealtime, odhadySpoje, startSpojeMs, type Odhad, type RealtimeData } from "../realtime.js";
import type { DetailSpoje } from "../sources/golemio.js";
import type { GtfsRtSpoj } from "../sources/gtfsrt.js";
import { casNaPrahu, datumPrahy, doPrahy, naMs, zacatekDneGtfs } from "../time.js";
import { IsoCas, nastroj, TripIdVstup, TypVozidla, typVozidla, ZastavkaVstup } from "./common.js";
import { rozpoznatZastavku } from "./resolve.js";

const ZastRef = z.object({ id: z.string(), nazev: z.string().nullable() });

const Zastaveni = z.object({
  poradi: z.number().int().describe("Pořadí zastavení ve spoji od 1"),
  id: z.string().describe("GTFS id zastávky"),
  nazev: z.string().nullable(),
  prijezd_plan: IsoCas.nullable(),
  odjezd_plan: IsoCas.nullable(),
  prijezd_odhad: IsoCas.nullable().describe("Plán + zpoždění z živých dat; null, když živá data nejsou"),
  odjezd_odhad: IsoCas.nullable(),
  zpozdeni_s: z.number().nullable(),
  projeto: z.boolean().describe("Vozidlo už zastávkou projelo (nebo podle času mělo projet)"),
  vynechano: z.boolean().describe("Spoj zastávku podle živých dat vynechá"),
});
type Zastaveni = z.infer<typeof Zastaveni>;

const ChybaZdroje = z.string().nullable();

/** Spoj začne nejdřív tolik před prvním odjezdem, aby šel vybrat ještě nevyjetý spoj. */
const PRED_ZACATKEM_MS = 60 * 60_000;
const PO_KONCI_MS = 30 * 60_000;

export const getTrip = nastroj({
  name: "get_trip",
  description:
    "Detail jednoho spoje PID podle trip_id (z get_departures, plan_journey nebo get_vehicle_positions): kde vozidlo je, " +
    "jaké má zpoždění a kdy přijede na další zastávky. Se stop vrátí v hledana_zastavka zastavení na této zastávce " +
    "(odpověď na „kdy dorazí na X“); null znamená, že spoj tudy nejede. Odhady jsou jízdní řád plus zpoždění z živých dat (GTFS-RT); " +
    "kde živá data nejsou, je odhad null. Spoj se hledá v dnešním jízdním řádu; první dotaz po startu může trvat desítky sekund.",
  vstup: z
    .object({
      trip_id: TripIdVstup.describe("trip_id spoje, např. 21_6014_261019"),
      stop: ZastavkaVstup.optional().describe("Zastávka, na kterou se ptáš: název nebo GTFS id"),
      include_passed: z.boolean().default(false).describe("Vrátit i projeté zastávky (výchozí jen zbývající)"),
    })
    .strict(),
  vystup: z.object({
    trip_id: z.string(),
    linka: z.string().nullable(),
    typ: TypVozidla,
    cil: z.string().nullable().describe("Cílová zastávka spoje (z jízdního řádu)"),
    zacatek: IsoCas.nullable().describe("Plánovaný odjezd z výchozí zastávky"),
    zruseno: z.boolean(),
    zpozdeni_s: z.number().nullable().describe("Aktuální zpoždění vozidla; null = není známé"),
    vozidlo: z
      .object({ cislo: z.string().nullable().describe("Evidenční číslo vozidla"), bezbarierove: z.boolean().nullable(), klimatizace: z.boolean().nullable() })
      .nullable(),
    poloha: z
      .object({
        lat: z.number(),
        lon: z.number(),
        smer_deg: z.number().nullable(),
        rychlost_kmh: z.number().nullable(),
        posledni_zastavka: ZastRef.nullable(),
        dalsi_zastavka: ZastRef.nullable(),
        ve_stanici: z.boolean(),
        sledovano: z.boolean(),
        aktualizace: IsoCas.nullable(),
      })
      .nullable()
      .describe("null = vozidlo teď není sledované (spoj ještě nevyjel, už dojel nebo poloha chybí)"),
    zastavky: z.array(Zastaveni),
    hledana_zastavka: Zastaveni.nullable().describe("Zastavení na zastávce ze vstupu stop; null = spoj tudy nejede nebo stop nebyl zadán"),
    realtime: z.boolean().describe("true = výstup obsahuje živá data (poloha nebo zpoždění)"),
    chyby_zdroju: z
      .object({ poloha: ChybaZdroje, zive_udaje: ChybaZdroje, jizdni_rad: ChybaZdroje })
      .describe("Kód chyby nedostupného zdroje (např. chybi_klic, timeout); null = bez chyby"),
    datum_jizdniho_radu: z.string().nullable(),
    aktualizovano: IsoCas,
  }),
  anotace: { title: "Detail spoje", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  async spustit(args, ctx) {
    const ted = ctx.now();
    const datum = datumPrahy(ted);
    const chyby = { poloha: null as string | null, zive_udaje: null as string | null, jizdni_rad: null as string | null };
    const prvniChyba: unknown[] = [];
    const zachytit = <T>(p: Promise<T>, zdroj: keyof typeof chyby): Promise<T | null> =>
      p.catch((e: unknown) => {
        chyby[zdroj] = bezpecnaChyba(e).kod;
        prvniChyba.push(e);
        return null;
      });

    const hledana = args.stop ? await rozpoznatZastavku(ctx, args.stop) : null;
    const [detail, rt, den] = await Promise.all([
      zachytit(ctx.cache.ziskat(`spoj:${args.trip_id}`, ctx.cacheS.vehicles * 1000, () => ctx.golemio.detailSpoje(args.trip_id)), "poloha"),
      zachytit(nacistRealtime(ctx), "zive_udaje"),
      zachytit(ctx.jizdniRad.den(datum), "jizdni_rad"),
      ctx.zastavky.pripravit().catch(() => undefined),
    ]);
    const jr = den?.jr ?? null;
    const zacatekDne = zacatekDneGtfs(datum);
    const detailStart = naMs(detail?.properties.trip.start_timestamp ?? null);

    const spoj = jr ? vybratSpoj(jr, args.trip_id, zacatekDne, detailStart, rt, ted.getTime()) : null;
    let rtSpoj: GtfsRtSpoj | null = null;
    if (rt) rtSpoj = spoj ? rt.najit(args.trip_id, spoj.startMs) : rt.najit(args.trip_id, detailStart ?? ted.getTime());
    if (!spoj && !rtSpoj && !detail) {
      if (prvniChyba.length === 3) throw prvniChyba[0];
      throw new DppError("nenalezeno", "Spoj nebyl nalezen v dnešním jízdním řádu ani v živých datech. trip_id ber z get_departures, plan_journey nebo get_vehicle_positions.");
    }

    const nazev = (id: string): string | null => ctx.zastavky.skupinaPodleGtfs(id)?.nazev ?? null;
    const iso = (ms: number | null) => (ms === null ? null : doPrahy(new Date(ms)));

    // Zastavení: z jízdního řádu, jinak jen z živých dat (bez plánovaných časů).
    let zastavky: Zastaveni[];
    if (spoj && jr) {
      const zs = zastaveniSpoje(jr, spoj.index);
      const ids = zs.map((x) => jr.zastId[x.zast]!);
      const planPr = zs.map((x) => zacatekDne + x.prijezd * 1000);
      const planOd = zs.map((x) => zacatekDne + x.odjezd * 1000);
      const odhady: Odhad[] = rtSpoj ? odhadySpoje(rtSpoj, ids, planPr, planOd) : zs.map(() => ({ prijezd: null, odjezd: null, preskoceno: false }));
      zastavky = zs.map((x, i) => {
        const o = odhady[i]!;
        return {
          poradi: i + 1,
          id: ids[i]!,
          nazev: jr.zastNazev[x.zast] ?? null,
          prijezd_plan: iso(planPr[i]!),
          odjezd_plan: iso(planOd[i]!),
          prijezd_odhad: o.prijezd === null ? null : iso(planPr[i]! + o.prijezd * 1000),
          odjezd_odhad: o.odjezd === null ? null : iso(planOd[i]! + o.odjezd * 1000),
          zpozdeni_s: o.odjezd ?? o.prijezd,
          projeto: false,
          vynechano: o.preskoceno,
        };
      });
    } else {
      zastavky = (rtSpoj?.zastaveni ?? [])
        .filter((u) => u.stopId !== null)
        .map((u, i) => ({
          poradi: u.poradi ?? i + 1,
          id: u.stopId!,
          nazev: nazev(u.stopId!),
          prijezd_plan: null,
          odjezd_plan: null,
          prijezd_odhad: u.prijezdCas === null ? null : casNaPrahu(u.prijezdCas),
          odjezd_odhad: u.odjezdCas === null ? null : casNaPrahu(u.odjezdCas),
          zpozdeni_s: u.odjezdZpozdeni ?? u.prijezdZpozdeni,
          projeto: false,
          vynechano: u.preskoceno,
        }));
    }
    oznacitProjete(zastavky, detail, ted.getTime());

    const lp = detail?.properties.last_position;
    const t = detail?.properties.trip;
    const sledovano = lp?.tracking ?? false;
    const souradnice = detail?.geometry?.coordinates;
    const ref = (id: string | null | undefined) => (id ? { id, nazev: zastavky.find((s) => s.id === id)?.nazev ?? nazev(id) } : null);
    const poloha =
      detail && sledovano && souradnice && souradnice[0] !== null && souradnice[1] !== null
        ? {
            lat: souradnice[1],
            lon: souradnice[0],
            smer_deg: lp?.bearing ?? null,
            rychlost_kmh: lp?.speed ?? null,
            posledni_zastavka: ref(lp?.last_stop?.id),
            dalsi_zastavka: ref(lp?.next_stop?.id),
            ve_stanici: lp?.state_position === "at_stop",
            sledovano,
            aktualizace: casNaPrahu(lp?.origin_timestamp ?? null),
          }
        : null;
    const dalsi = zastavky.find((s) => !s.projeto && s.zpozdeni_s !== null);
    const zpozdeniVozidla: number | null = poloha !== null ? (lp?.delay?.actual ?? null) : null;
    const zpozdeni = zpozdeniVozidla ?? dalsi?.zpozdeni_s ?? null;
    const reg = t?.vehicle_registration_number;
    const cisloVozu = reg !== null && reg !== undefined ? String(reg) : (rtSpoj?.vozidlo ?? null);

    let hledanaZast: Zastaveni | null = null;
    if (hledana) {
      const mnozina = new Set(hledana.gtfsIds.map(bezVerze));
      const shody = zastavky.filter((s) => mnozina.has(bezVerze(s.id)));
      hledanaZast = shody.find((s) => !s.projeto) ?? shody[0] ?? null;
    }

    const linka = spoj && jr ? jr.linkaNazev[jr.vzorLinka[spoj.vzor]!]! : (t?.gtfs.route_short_name ?? (t?.gtfs.route_id ? ctx.zastavky.nazevLinky(t.gtfs.route_id) : null));
    return {
      trip_id: args.trip_id,
      linka,
      typ: typVozidla(spoj && jr ? jr.linkaTyp[jr.vzorLinka[spoj.vzor]!] : t?.gtfs.route_type),
      cil: spoj && jr ? (jr.spojCil[spoj.index] ?? null) : (t?.gtfs.trip_headsign ?? null),
      zacatek: iso(spoj?.startMs ?? detailStart),
      zruseno: (rtSpoj?.zruseno ?? false) || (lp?.is_canceled ?? false),
      zpozdeni_s: zpozdeni,
      vozidlo: cisloVozu !== null || t ? { cislo: cisloVozu, bezbarierove: t?.wheelchair_accessible ?? null, klimatizace: t?.air_conditioned ?? null } : null,
      poloha,
      zastavky: args.include_passed ? zastavky : zastavky.filter((s) => !s.projeto),
      hledana_zastavka: hledanaZast,
      realtime: poloha !== null || rtSpoj !== null,
      chyby_zdroju: chyby,
      datum_jizdniho_radu: jr ? datum : null,
      aktualizovano: doPrahy(ted),
    };
  },
});

const bezVerze = (id: string) => id.replace(/_\d+$/, "");

interface VybranySpoj {
  index: number;
  vzor: number;
  startMs: number;
}

/**
 * Jízda spoje v jízdním řádu dne. Stejný trip_id může mít až tři jízdy (včerejší přes půlnoc, dnešní, zítřejší ranní):
 * přednost má jízda, ke které jsou živá data, pak ta, kterou uvádí detail spoje, pak ta, která právě jede, jinak nejbližší.
 */
function vybratSpoj(jr: JizdniRad, tripId: string, zacatekDne: number, detailStart: number | null, rt: RealtimeData | null, ted: number): VybranySpoj | null {
  const kandidati = spojePodleId(jr, tripId).map((index) => {
    const zs = zastaveniSpoje(jr, index);
    return { index, startMs: zacatekDne + zs[0]!.odjezd * 1000, konecMs: zacatekDne + zs[zs.length - 1]!.prijezd * 1000 };
  });
  if (kandidati.length === 0) return null;
  const rtStarty = (rt?.vsechny(tripId) ?? []).map(startSpojeMs).filter((x): x is number => x !== null);
  const vzdalenost = (k: (typeof kandidati)[number]): number => {
    if (detailStart !== null) return Math.abs(k.startMs - detailStart);
    if (rtStarty.length > 0) return Math.min(...rtStarty.map((s) => Math.abs(k.startMs - s)));
    if (ted >= k.startMs - PRED_ZACATKEM_MS && ted <= k.konecMs + PO_KONCI_MS) return 0;
    return Math.min(Math.abs(k.startMs - ted), Math.abs(k.konecMs - ted));
  };
  const nejlepsi = kandidati.reduce((a, b) => (vzdalenost(b) < vzdalenost(a) ? b : a));
  return { index: nejlepsi.index, vzor: vzorSpoje(jr, nejlepsi.index), startMs: nejlepsi.startMs };
}

/**
 * Projeté zastávky: podle poslední zastávky sledovaného vozidla (ve stanici = zastávka ještě neprojetá),
 * jinak podle času (odhad, nebo plán).
 */
function oznacitProjete(zastavky: Zastaveni[], detail: DetailSpoje | null, ted: number): void {
  const lp = detail?.properties.last_position;
  const posl = lp?.tracking ? lp.last_stop : null;
  if (posl?.id) {
    const seq = posl.sequence ?? null;
    let i = seq !== null ? zastavky.findIndex((s) => s.poradi === seq && bezVerze(s.id) === bezVerze(posl.id!)) : -1;
    if (i < 0) i = zastavky.findIndex((s) => bezVerze(s.id) === bezVerze(posl.id!));
    if (i >= 0) {
      const veStanici = lp?.state_position === "at_stop";
      zastavky.forEach((s, j) => (s.projeto = veStanici ? j < i : j <= i));
      return;
    }
  }
  for (const s of zastavky) {
    const cas = naMs(s.odjezd_odhad ?? s.odjezd_plan ?? s.prijezd_odhad);
    s.projeto = cas !== null && cas < ted;
  }
}

import { z } from "zod";
import type { Kontext } from "../context.js";
import { DppError } from "../errors.js";
import type { JizdniRad } from "../raptor/model.js";
import type { Router, Spojeni } from "../raptor/router.js";
import { normalizovat } from "../text.js";
import { datumPrahy, doPrahy, zacatekDneGtfs } from "../time.js";
import { IsoCas, LinkaVstup, nastroj, TypVozidla, typVozidla, ZastavkaVstup } from "./common.js";
import { rozpoznatZastavku } from "./resolve.js";

const ZastRef = z.object({ id: z.string(), nazev: z.string() });

const Usek = z.discriminatedUnion("typ", [
  z.object({
    typ: z.literal("jizda"),
    linka: z.string(),
    typ_vozidla: TypVozidla,
    cil: z.string().describe("Cílová zastávka spoje (z jízdního řádu)"),
    z: ZastRef,
    do: ZastRef,
    odjezd: IsoCas,
    prijezd: IsoCas,
    zastavek: z.number().int(),
  }),
  z.object({ typ: z.literal("pesky"), z: ZastRef, do: ZastRef, minut: z.number().int() }),
]);

const Spoj = z.object({
  odjezd: IsoCas,
  prijezd: IsoCas,
  doba_min: z.number().int(),
  prestupu: z.number().int(),
  useky: z.array(Usek),
});

/** Kolik minut po čase odjezdu se ještě hledají další varianty. */
const OKNO_S = 90 * 60;
const MAX_KOL = 6;

export const planJourney = nastroj({
  name: "plan_journey",
  description:
    "Vyhledá spojení PID podle jízdního řádu (GTFS PID, vlastní výpočet RAPTOR). Odkud a kam jako název zastávky nebo GTFS id. " +
    "avoid_lines a avoid_stops vyloučí linky a zastávky (např. dotčené mimořádností z get_disruptions). " +
    "Počítá podle jízdního řádu: zpoždění, zrušené spoje ani mimořádnosti sám nezohledňuje (realtime: false). " +
    "První dotaz po startu nebo po nové verzi dat může trvat desítky sekund (stažení a příprava jízdního řádu).",
  vstup: z
    .object({
      from: ZastavkaVstup.describe("Odkud: název zastávky nebo GTFS id"),
      to: ZastavkaVstup.describe("Kam: název zastávky nebo GTFS id"),
      depart_at: z.string().datetime({ offset: true }).optional().describe("Čas odjezdu ISO 8601 s posunem; výchozí teď"),
      avoid_lines: z.array(LinkaVstup).max(30).optional().describe("Vyloučené linky, např. [\"B\", \"4\"] nebo L992"),
      avoid_stops: z.array(ZastavkaVstup).max(20).optional().describe("Vyloučené zastávky: název nebo GTFS id"),
      max_transfers: z.number().int().min(0).max(5).default(3),
      max_results: z.number().int().min(1).max(5).default(3),
    })
    .strict(),
  vystup: z.object({
    z: z.object({ nazev: z.string().nullable(), gtfs_ids: z.array(z.string()) }),
    do: z.object({ nazev: z.string().nullable(), gtfs_ids: z.array(z.string()) }),
    spojeni: z.array(Spoj),
    vyloucene_linky: z.array(z.string()),
    vyloucene_zastavky: z.array(z.string()).describe("GTFS id vyloučených zastávek"),
    datum_jizdniho_radu: z.string(),
    verze_dat: z.string(),
    realtime: z.literal(false),
  }),
  anotace: { title: "Vyhledání spojení PID", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  async spustit(args, ctx) {
    const cas = args.depart_at ? new Date(args.depart_at) : ctx.now();
    if (Number.isNaN(cas.getTime())) throw new DppError("neplatny_vstup", "Neplatný čas odjezdu.");
    const datum = datumPrahy(cas);
    const zacatek = zacatekDneGtfs(datum);
    const { jr, router } = await ctx.jizdniRad.den(datum);
    if ((jr.platnostOd && datum < jr.platnostOd) || (jr.platnostDo && datum > jr.platnostDo)) {
      throw new DppError("nenalezeno", `Jízdní řád PID platí od ${jr.platnostOd} do ${jr.platnostDo}.`);
    }

    const indexId = indexZastavek(jr);
    const odkud = await zastavkyDotazu(ctx, jr, indexId, args.from);
    const kam = await zastavkyDotazu(ctx, jr, indexId, args.to);

    const vyloucitLinky = new Set<number>();
    const nazvyLinek: string[] = [];
    for (const l of args.avoid_lines ?? []) {
      const u = l.toUpperCase();
      let nalezeno = false;
      jr.linkaNazev.forEach((n, i) => {
        if (n.toUpperCase() === u || jr.linkaId[i]!.toUpperCase() === u) {
          vyloucitLinky.add(i);
          nalezeno = true;
        }
      });
      if (nalezeno) nazvyLinek.push(u.replace(/^L(\d+)$/, (_, c: string) => jr.linkaNazev[jr.linkaId.indexOf(`L${c}`)] ?? c));
    }
    const vyloucitZastavky = new Set<number>();
    for (const vstup of args.avoid_stops ?? []) {
      const r = await zastavkyDotazu(ctx, jr, indexId, vstup);
      for (const s of r.indexy) vyloucitZastavky.add(s);
    }
    for (const s of [...odkud.indexy, ...kam.indexy]) vyloucitZastavky.delete(s);

    const casDotazu = Math.round((cas.getTime() - zacatek) / 1000);
    const nalezena = hledatVarianty(router, {
      zdroje: odkud.indexy,
      cile: kam.indexy,
      cas: casDotazu,
      maxJizd: args.max_transfers + 1,
      vyloucitLinky,
      vyloucitZastavky,
    }).slice(0, args.max_results);

    const iso = (s: number) => doPrahy(new Date(zacatek + s * 1000));
    const ref = (s: number) => ({ id: jr.zastId[s]!, nazev: jr.zastNazev[s]! });
    return {
      z: { nazev: odkud.nazev, gtfs_ids: odkud.indexy.map((i) => jr.zastId[i]!) },
      do: { nazev: kam.nazev, gtfs_ids: kam.indexy.map((i) => jr.zastId[i]!) },
      spojeni: nalezena.map((sp) => ({
        odjezd: iso(sp.odjezd),
        prijezd: iso(sp.prijezd),
        doba_min: Math.round((sp.prijezd - sp.odjezd) / 60),
        prestupu: Math.max(0, sp.jizd - 1),
        useky: sp.useky.map((u) =>
          u.typ === "jizda"
            ? {
                typ: "jizda" as const,
                linka: jr.linkaNazev[u.linka]!,
                typ_vozidla: typVozidla(jr.linkaTyp[u.linka]),
                cil: jr.spojCil[u.spoj] ?? "",
                z: ref(u.z),
                do: ref(u.do),
                odjezd: iso(u.odjezd),
                prijezd: iso(u.prijezd),
                zastavek: u.zastavek,
              }
            : { typ: "pesky" as const, z: ref(u.z), do: ref(u.do), minut: Math.max(1, Math.ceil(u.doba / 60)) },
        ),
      })),
      vyloucene_linky: [...new Set(nazvyLinek)],
      vyloucene_zastavky: [...vyloucitZastavky].map((i) => jr.zastId[i]!),
      datum_jizdniho_radu: datum,
      verze_dat: jr.verzeDat,
      realtime: false as const,
    };
  },
});

/** Více variant: opakovaný dotaz s pozdějším odjezdem, odstranění duplicit a dominovaných spojení. */
export function hledatVarianty(router: Router, dotaz: Parameters<Router["hledat"]>[0]): Spojeni[] {
  const vse = new Map<string, Spojeni>();
  let cas = dotaz.cas;
  for (let kolo = 0; kolo < MAX_KOL && cas <= dotaz.cas + OKNO_S; kolo++) {
    const nalezeno = router.hledat({ ...dotaz, cas });
    if (nalezeno.length === 0) break;
    for (const s of nalezeno) {
      const klic = s.useky.map((u) => (u.typ === "jizda" ? `${u.spoj}:${u.z}>${u.do}` : `p${u.z}>${u.do}`)).join("|");
      if (!vse.has(klic)) vse.set(klic, s);
    }
    const nejdrive = Math.min(...nalezeno.map((s) => s.odjezd));
    cas = Math.max(cas + 60, nejdrive + 60);
  }
  const seznam = [...vse.values()];
  const dominovano = (a: Spojeni) =>
    seznam.some((b) => b !== a && b.odjezd >= a.odjezd && b.prijezd <= a.prijezd && b.jizd <= a.jizd && (b.odjezd > a.odjezd || b.prijezd < a.prijezd || b.jizd < a.jizd));
  return seznam.filter((s) => !dominovano(s)).sort((a, b) => a.odjezd - b.odjezd || a.prijezd - b.prijezd || a.jizd - b.jizd);
}

function indexZastavek(jr: JizdniRad): Map<string, number> {
  const m = new Map<string, number>();
  jr.zastId.forEach((id, i) => m.set(id, i));
  return m;
}

/**
 * Zastávka ze vstupu na indexy v jízdním řádu. Nejdřív seznam zastávek PID (pořadí výsledků, obec, uzly),
 * když nejde, názvy přímo z jízdního řádu.
 */
async function zastavkyDotazu(ctx: Kontext, jr: JizdniRad, index: Map<string, number>, vstup: string): Promise<{ nazev: string | null; indexy: number[] }> {
  const prevest = (ids: string[]) => [...new Set(ids.map((id) => index.get(id) ?? index.get(id.replace(/_\d+$/, ""))).filter((i): i is number => i !== undefined))];
  try {
    const r = await rozpoznatZastavku(ctx, vstup);
    const indexy = prevest(r.gtfsIds);
    if (indexy.length > 0) return { nazev: r.skupina?.nazev ?? jr.zastNazev[indexy[0]!]!, indexy };
  } catch (e) {
    if (!(e instanceof DppError) || (e.kod !== "nenalezeno" && e.kod !== "http" && e.kod !== "timeout" && e.kod !== "sit")) throw e;
  }
  // Záloha: názvy z jízdního řádu (přesná shoda bez diakritiky).
  const q = normalizovat(vstup);
  const indexy: number[] = [];
  jr.zastNazev.forEach((n, i) => {
    if (normalizovat(n) === q || jr.zastId[i] === vstup.trim()) indexy.push(i);
  });
  if (indexy.length === 0) throw new DppError("nenalezeno", "Zastávka nebyla v jízdním řádu nalezena. Zkus search_stops.");
  return { nazev: jr.zastNazev[indexy[0]!]!, indexy };
}

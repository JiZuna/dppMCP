/**
 * Ruční kontrola proti PRODUKCI (api.golemio.cz, pid.cz, data.pid.cz). Nikdy není součástí npm test.
 *   npm run smoke:live -- --ano-produkce
 * Klíč GOLEMIO_API_KEY z .env. Devět dotazů za sebou, žádné opakování ani smyčka.
 */
import { loadConfig } from "../src/config";
import { vytvoritKontext } from "../src/context";
import { bezpecnaChyba } from "../src/errors";
import { zavolatNastroj } from "../src/server";

const LINKY_CESTY = ["4", "5", "12", "15", "21", "130", "B"];

function spojeni(sc: any): string {
  const s = (sc.spojeni as any[]).map(
    (x) =>
      `${x.odjezd.slice(11, 16)}–${x.prijezd.slice(11, 16)}: ` +
      x.useky.map((u: any) => (u.typ === "jizda" ? `${u.linka} ${u.z.nazev}→${u.do.nazev}${zpozdeni(u.zpozdeni_odjezd_s)}${u.zruseno ? " ZRUŠEN" : ""}` : `pěšky ${u.minut} min`)).join(", ") +
      (x.ohrozene_prestupy.length ? ` [ohrožený přestup: ${x.ohrozene_prestupy.map((p: any) => p.zastavka).join(", ")}]` : ""),
  );
  return `${sc.datum_jizdniho_radu}, realtime ${sc.realtime}, ${s.join(" | ") || "žádné spojení"}`;
}

const zpozdeni = (s: number | null) => (s ? ` ${s > 0 ? "+" : ""}${s}s` : "");

/** Jedoucí vozidlo z předchozího get_vehicle_positions: jeho spoj a příští zastávka. */
const vozidlo = (v: Record<string, any>) => {
  const x = (v.get_vehicle_positions?.vozidla as any[] | undefined)?.find((o) => o.dalsi_zastavka);
  return x ? { trip_id: x.trip_id, stop: x.dalsi_zastavka.id } : null;
};

async function main(): Promise<void> {
  if (!process.argv.includes("--ano-produkce")) {
    console.error("Produkční kontrola se spouští jen výslovně: npm run smoke:live -- --ano-produkce");
    process.exit(2);
  }
  const cfg = loadConfig({ ...process.env, DPP_ENV: "production" });
  if (!cfg.golemioKey) {
    console.error("Chybí GOLEMIO_API_KEY.");
    process.exit(2);
  }
  const ctx = vytvoritKontext(cfg);
  const kroky: [string, Record<string, unknown> | ((v: Record<string, any>) => Record<string, unknown> | null), (sc: any) => string][] = [
    ["search_stops", { query: "Poliklinika Barrandov", limit: 1 }, (sc) => `${sc.zastavky[0]?.nazev} ${sc.zastavky[0]?.gtfs_ids.length} nástupišť`],
    ["get_departures", { stop: "Radlická", limit: 5 }, (sc) => sc.odjezdy.map((o: any) => `${o.linka}→${o.cil} ${o.odjezd_plan.slice(11, 16)}${o.zpozdeni_s ? ` ${o.zpozdeni_s > 0 ? "+" : ""}${o.zpozdeni_s}s` : ""}${o.zruseno ? " ZRUŠEN" : ""}`).join(", ")],
    ["get_disruptions", { lines: LINKY_CESTY, stops: ["Radlická", "Poliklinika Barrandov"], kind: "current" }, (sc) => `${sc.celkem} položek, zdroje ${JSON.stringify(sc.zdroje)}, chyby ${JSON.stringify(sc.chyby_zdroju)}${sc.mimoradnosti[0] ? `, první: [${sc.mimoradnosti[0].linky}] ${sc.mimoradnosti[0].nadpis}` : ""}`],
    ["get_disruptions", { lines: LINKY_CESTY, kind: "planned", limit: 5 }, (sc) => `${sc.celkem} plánovaných`],
    ["get_vehicle_positions", { line: "130", near_stop: "Stodůlky", limit: 3 }, (sc) => sc.vozidla.map((v: any) => `${v.vozidlo ?? "?"} ${v.vzdalenost_m} m, zpoždění ${v.zpozdeni_s ?? "?"} s`).join("; ") || "žádné vozidlo"],
    ["get_trip", vozidlo, (sc) => `${sc.linka}→${sc.cil}, zpoždění ${sc.zpozdeni_s ?? "?"} s, ${sc.zastavky.length} zbývajících zastávek, na ${sc.hledana_zastavka?.nazev}: ${sc.hledana_zastavka?.prijezd_odhad?.slice(11, 19) ?? "bez odhadu"}, chyby ${JSON.stringify(sc.chyby_zdroju)}`],
    ["get_transfers", vozidlo, (sc) => `${sc.zastavka.nazev}: ` + (sc.prestupy.map((p: any) => `${p.linka}→${p.cil} za ${p.za_minut} min${p.garantovany ? " (garantovaný)" : ""}`).join(", ") || "žádné přestupy")],
    // První volání stáhne GTFS PID (~47 MB) do datové složky a sestaví dnešní jízdní řád.
    ["plan_journey", { from: "Radlická", to: "Poliklinika Barrandov", max_results: 2 }, spojeni],
    ["plan_journey", { from: "Radlická", to: "Poliklinika Barrandov", avoid_lines: ["B"], max_results: 2 }, spojeni],
  ];
  let chyby = 0;
  const vysledky: Record<string, any> = {};
  for (const [nastroj, argumenty, shrnuti] of kroky) {
    const args = typeof argumenty === "function" ? argumenty(vysledky) : argumenty;
    if (!args) {
      console.log(`– ${nastroj}: přeskočeno (chybí vstup z předchozího kroku)`);
      continue;
    }
    const t0 = Date.now();
    const r = await zavolatNastroj(ctx, nastroj, args);
    const ms = Date.now() - t0;
    if (r.isError) {
      chyby++;
      console.log(`✗ ${nastroj} (${ms} ms): ${(r.content[0] as { text: string }).text}`);
    } else {
      vysledky[nastroj] = r.structuredContent;
      console.log(`✓ ${nastroj} (${ms} ms): ${shrnuti(r.structuredContent)}`);
    }
  }
  process.exit(chyby ? 1 : 0);
}

main().catch((e: unknown) => {
  console.error(bezpecnaChyba(e).zprava);
  process.exit(1);
});

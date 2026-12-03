/**
 * Nahraje ukázky pro testy do tests/fixtures. Spouští se ručně: npm run record:fixtures -- [volby]
 *
 *   (bez voleb)        Golemio TESTOVACÍ prostředí (rabin.golemio.cz, klíč GOLEMIO_API_KEY_TEST):
 *                      události JIS, infotexty, odjezdy z Radlické, polohy, GTFS-RT alerts.
 *   --spoje            Jen detail jedoucího spoje a přestupní tablo (Golemio test, klíč GOLEMIO_API_KEY_TEST).
 *   --pid-dir <složka> Veřejná data PID (ROPID, CC BY 4.0) z dříve stažených souborů: stops.json,
 *                      rss-mimoradnosti.xml, rss-vyluky.xml, alerts.pb (zmenší je na výřez).
 *
 * Produkční Golemio s klíčem se tu nikdy nevolá.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const CIL = join(__dirname, "..", "tests", "fixtures");
const RABIN = "https://rabin.golemio.cz";

const ZASTAVKY_VYREZ = new Set([
  "Radlická",
  "Poliklinika Barrandov",
  "Karlovo náměstí",
  "Stodůlky",
  "Smíchovské nádraží",
  "Anděl",
  "Nové Butovice",
  "Můstek",
  "Křížová",
  "Plzeňka",
  "Hlavní nádraží",
  "Karlov",
]);

async function golemio(cesta: string, klic: string | undefined): Promise<Buffer> {
  const res = await fetch(RABIN + cesta, {
    headers: klic ? { "X-Access-Token": klic } : {},
    redirect: "manual",
    signal: AbortSignal.timeout(20000),
  });
  if (res.status !== 200) throw new Error(`rabin ${cesta.split("?")[0]}: HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

function ulozit(soubor: string, data: Buffer | string): void {
  const cesta = join(CIL, soubor);
  mkdirSync(join(cesta, ".."), { recursive: true });
  writeFileSync(cesta, data);
  console.log(`  ${soubor} (${Buffer.byteLength(data)} B)`);
}

async function nahratGolemio(): Promise<void> {
  const klic = process.env.GOLEMIO_API_KEY_TEST?.trim();
  console.log("Golemio test (rabin.golemio.cz):");
  const od = new Date();
  const doD = new Date(od.getTime() + 14 * 86400_000);
  const jis = JSON.parse((await golemio(`/v1/jis/events/custom-format?displayPeriodStart=${od.toISOString()}&displayPeriodEnd=${doD.toISOString()}`, klic)).toString()) as unknown[];
  ulozit("golemio/jis-events.json", JSON.stringify(jis.slice(0, 25), null, 1));
  const info = JSON.parse((await golemio("/v3/pid/infotexts?includeFuture=true", klic)).toString()) as unknown[];
  ulozit("golemio/infotexts.json", JSON.stringify(info.slice(0, 20), null, 1));
  ulozit("golemio/alerts-rabin.pb", await golemio("/v2/vehiclepositions/gtfsrt/alerts.pb", undefined));
  if (!klic) {
    console.log("  GOLEMIO_API_KEY_TEST chybí: odjezdy a polohy přeskočeny.");
    return;
  }
  const ids = ["U957Z1P", "U957Z2P", "U957Z3P", "U957Z4P", "U957Z101P", "U957Z102P"].map((i) => `ids[]=${i}`).join("&");
  ulozit("golemio/departures-radlicka.json", await golemio(`/v2/pid/departureboards?${ids}&minutesAfter=120&limit=30&preferredTimezone=Europe_Prague`, klic));
  for (const linka of ["9", "22", "130", "B"]) {
    const data = JSON.parse((await golemio(`/v2/vehiclepositions?routeShortName=${linka}&limit=10&preferredTimezone=Europe_Prague`, klic)).toString()) as { features: unknown[] };
    if (data.features.length > 0) {
      data.features = data.features.slice(0, 5);
      ulozit("golemio/vehicles.json", JSON.stringify({ linka, ...data }, null, 1));
      return;
    }
  }
  console.log("  Žádná linka nemá teď vozidla, vehicles.json nezměněn.");
}

function nahratPid(slozka: string): void {
  console.log(`PID z ${slozka}:`);
  const stops = JSON.parse(readFileSync(join(slozka, "stops.json"), "utf8")) as { generatedAt: string; dataFormatVersion: string; stopGroups: { name: string }[] };
  const vyrez = stops.stopGroups.filter((g) => ZASTAVKY_VYREZ.has(g.name));
  ulozit("pid/stops.json", JSON.stringify({ generatedAt: stops.generatedAt, dataFormatVersion: stops.dataFormatVersion, stopGroups: vyrez }, null, 1));

  ulozit("pid/rss-mimoradnosti.xml", readFileSync(join(slozka, "rss-mimoradnosti.xml")));
  const vyluky = readFileSync(join(slozka, "rss-vyluky.xml"), "utf8");
  const items = vyluky.match(/<item>[\s\S]*?<\/item>/g) ?? [];
  const hlava = vyluky.slice(0, vyluky.indexOf("<item>"));
  ulozit("pid/rss-vyluky.xml", `${hlava}${items.slice(0, 8).join("\n")}\n</channel>\n</rss>\n`);
  ulozit("golemio/alerts-produkce.pb", readFileSync(join(slozka, "alerts.pb")));
}

/**
 * Detail jedoucího spoje a přestupní tablo na jeho příští zastávce (tramvaj nebo autobus, podle evidenčního čísla vozu).
 * Ostatní ukázky se nemění: testy na ně mají pevný čas (TED).
 */
async function nahratSpoje(): Promise<void> {
  const klic = process.env.GOLEMIO_API_KEY_TEST?.trim();
  if (!klic) throw new Error("--spoje potřebuje GOLEMIO_API_KEY_TEST");
  console.log("Golemio test (rabin.golemio.cz), spoje:");
  for (const linka of ["9", "22", "17", "136"]) {
    const data = JSON.parse((await golemio(`/v2/vehiclepositions?routeShortName=${linka}&limit=10&preferredTimezone=Europe_Prague`, klic)).toString()) as {
      features: { properties: { trip: { gtfs: { trip_id: string; route_type: number }; vehicle_registration_number: number | null }; last_position: { tracking: boolean; next_stop: { id: string | null } | null } } }[];
    };
    for (const f of data.features) {
      const p = f.properties;
      const dalsi = /^U(\d+)Z(\d+)/.exec(p.last_position.next_stop?.id ?? "");
      if (!p.last_position.tracking || !dalsi || p.trip.vehicle_registration_number === null) continue;
      const detail = await golemio(`/v2/vehiclepositions/${encodeURIComponent(p.trip.gtfs.trip_id)}?preferredTimezone=Europe_Prague`, klic);
      const tablo = await golemio(
        `/v4/pid/transferboards?aswId=${dalsi[1]}_${dalsi[2]}&vehicleRegistrationNumber=${p.trip.vehicle_registration_number}&routeType=${p.trip.gtfs.route_type}&limit=8`,
        klic,
      );
      if ((JSON.parse(tablo.toString()) as { departures: unknown[] }).departures.length < 3) continue;
      ulozit("golemio/trip-detail.json", JSON.stringify(JSON.parse(detail.toString()), null, 1));
      ulozit("golemio/transferboards.json", JSON.stringify(JSON.parse(tablo.toString()), null, 1));
      return;
    }
  }
  console.log("  Žádný sledovaný spoj s přestupy, soubory nezměněny.");
}

async function main(): Promise<void> {
  if (process.argv.includes("--spoje")) {
    await nahratSpoje();
    return;
  }
  const i = process.argv.indexOf("--pid-dir");
  if (i >= 0) {
    const slozka = process.argv[i + 1];
    if (!slozka) throw new Error("--pid-dir potřebuje složku");
    nahratPid(slozka);
    return;
  }
  await nahratGolemio();
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : "chyba");
  process.exit(1);
});

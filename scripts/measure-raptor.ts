/**
 * Měření vlastního RAPTORu nad celým GTFS PID (ručně, bez sítě):
 *   npm run measure:raptor -- <cesta k PID_GTFS.zip> [YYYYMMDD]
 * Vypíše dobu sestavení dne, špičku paměti, velikost uloženého dne, dobu dotazů a scénáře cesty z práce.
 */
import { serialize } from "node:v8";
import { sestavitJizdniRad } from "../src/raptor/build";
import { Router } from "../src/raptor/router";
import { normalizovat } from "../src/text";
import { hledatVarianty } from "../src/tools/planJourney";

const MB = (b: number) => `${Math.round(b / 1e6)} MB`;

async function main(): Promise<void> {
  const [zip, datum = "20261201"] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  if (!zip) throw new Error("Zadej cestu k PID_GTFS.zip.");
  let spicka = 0;
  const iv = setInterval(() => (spicka = Math.max(spicka, process.memoryUsage().rss)), 100);
  const m0 = process.memoryUsage().rss;
  const t0 = performance.now();
  const jr = await sestavitJizdniRad(zip, datum, "mereni");
  const doba = (performance.now() - t0) / 1000;
  clearInterval(iv);
  global.gc?.();
  const bin = serialize(jr);
  console.log(`Sestavení ${datum}: ${doba.toFixed(1)} s, RSS před ${MB(m0)}, špička ${MB(spicka)}, po ${MB(process.memoryUsage().rss)}`);
  console.log(`  zastávek ${jr.zastId.length}, vzorů ${jr.vzorLinka.length}, spojů ${jr.spojId.length}, časů ${jr.odjezd.length}, pěších přesunů ${jr.pesCil.length}, uloženo ${MB(bin.length)}`);

  const router = new Router(jr);
  const zast = (nazev: string) => jr.zastNazev.flatMap((n, i) => (normalizovat(n) === normalizovat(nazev) ? [i] : []));
  const linky = (nazvy: string[]) => new Set(jr.linkaNazev.flatMap((n, i) => (nazvy.includes(n) ? [i] : [])));
  const hhmm = (s: number) => `${String(Math.floor(s / 3600) % 24).padStart(2, "0")}:${String(Math.floor(s / 60) % 60).padStart(2, "0")}`;

  const scenare: [string, string, string, number, string[]][] = [
    ["běžně", "Radlická", "Poliklinika Barrandov", 17 * 3600 + 30 * 60, []],
    ["bez B", "Radlická", "Poliklinika Barrandov", 17 * 3600 + 30 * 60, ["B"]],
    ["bez B, 4, 5, 12, 15", "Radlická", "Poliklinika Barrandov", 17 * 3600 + 30 * 60, ["B", "4", "5", "12", "15"]],
    ["z Karlova náměstí bez 4, 5, 12, 15", "Karlovo náměstí", "Poliklinika Barrandov", 17 * 3600 + 30 * 60, ["4", "5", "12", "15"]],
    ["ze Stodůlek", "Stodůlky", "Poliklinika Barrandov", 17 * 3600 + 30 * 60, []],
    ["noc", "Karlovo náměstí", "Poliklinika Barrandov", 23 * 3600 + 50 * 60, []],
  ];
  for (const [popis, z, k, cas, bez] of scenare) {
    const t = performance.now();
    const v = hledatVarianty(router, { zdroje: zast(z), cile: zast(k), cas, maxJizd: 4, vyloucitLinky: linky(bez) });
    const ms = performance.now() - t;
    console.log(`\n${popis}: ${z} → ${k} v ${hhmm(cas)}  (${v.length} variant, ${ms.toFixed(0)} ms)`);
    for (const s of v.slice(0, 3)) {
      const useky = s.useky
        .map((u) => (u.typ === "jizda" ? `${jr.linkaNazev[u.linka]} ${jr.zastNazev[u.z]} ${hhmm(u.odjezd)}→${jr.zastNazev[u.do]} ${hhmm(u.prijezd)}` : `pěšky ${Math.ceil(u.doba / 60)} min`))
        .join(" | ");
      console.log(`  ${hhmm(s.odjezd)}–${hhmm(s.prijezd)} (${Math.round((s.prijezd - s.odjezd) / 60)} min): ${useky}`);
    }
  }

  // Rychlost jednoho dotazu: náhodné dvojice zastávek.
  const n = 200;
  let celkem = 0;
  let nalezeno = 0;
  let nahoda = 42;
  const rnd = () => ((nahoda = (nahoda * 1103515245 + 12345) % 2 ** 31), nahoda / 2 ** 31);
  for (let i = 0; i < n; i++) {
    const a = Math.floor(rnd() * jr.zastId.length);
    const b = Math.floor(rnd() * jr.zastId.length);
    const t = performance.now();
    const r = router.hledat({ zdroje: [a], cile: [b], cas: 8 * 3600, maxJizd: 4 });
    celkem += performance.now() - t;
    if (r.length) nalezeno++;
  }
  console.log(`\n${n} náhodných dotazů: průměr ${(celkem / n).toFixed(1)} ms, nalezeno ${nalezeno}`);
}

main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});

/**
 * Ověření routeru nad celým GTFS PID proti referenčnímu výpočtu (stejný model, bez optimalizací):
 *   npm run verify:raptor -- <cesta k PID_GTFS.zip> [YYYYMMDD] [počet dvojic]
 * Pro náhodné dvojice zastávek a časy porovná nejdřívější příjezd s nejvýš 1…4 jízdami
 * a zkontroluje, že každé nalezené spojení jde projet.
 */
import { sestavitJizdniRad } from "../src/raptor/build";
import { Router } from "../src/raptor/router";
import { chybaSpojeni, INF, prijezdyRouteru, referencniPrijezdy } from "../tests/helpers/referencniRaptor";

async function main(): Promise<void> {
  const [zip, datum = "20261201", pocet = "200"] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  if (!zip) throw new Error("Zadej cestu k PID_GTFS.zip.");
  const jr = await sestavitJizdniRad(zip, datum, "overeni");
  const router = new Router(jr);
  const pouzite = jr.zastId.map((_, i) => i).filter((i) => jr.zastVzorStart[i + 1]! > jr.zastVzorStart[i]!);
  let nahoda = 11;
  const rnd = () => ((nahoda = (nahoda * 1103515245 + 12345) % 2 ** 31), nahoda / 2 ** 31);
  let shoda = 0;
  let rozdil = 0;
  let chybna = 0;
  let spojeni = 0;
  let tRouter = 0;
  let tRef = 0;
  for (let n = 0; n < Number(pocet); n++) {
    const a = pouzite[Math.floor(rnd() * pouzite.length)]!;
    const b = pouzite[Math.floor(rnd() * pouzite.length)]!;
    const cas = Math.floor(rnd() * 22 * 3600) + 4 * 3600;
    const d = { zdroje: [a], cile: [b], cas, maxJizd: 4 };
    let t = performance.now();
    const r = router.hledat(d);
    tRouter += performance.now() - t;
    t = performance.now();
    const ref = referencniPrijezdy(jr, d);
    tRef += performance.now() - t;
    const nase = prijezdyRouteru(r, 4, ref[0]!);
    if (nase.every((x, i) => x === ref[i])) shoda++;
    else {
      rozdil++;
      if (rozdil <= 5) console.log(`ROZDÍL ${jr.zastNazev[a]} → ${jr.zastNazev[b]} v ${cas}: router ${nase.map((x) => (x >= INF ? "–" : x))}, reference ${ref.map((x) => (x >= INF ? "–" : x))}`);
    }
    for (const s of r) {
      spojeni++;
      const c = chybaSpojeni(jr, s, d.zdroje, d.cile, cas);
      if (c) {
        chybna++;
        if (chybna <= 5) console.log(`CHYBNÉ SPOJENÍ ${jr.zastNazev[a]} → ${jr.zastNazev[b]}: ${c}`);
      }
    }
  }
  console.log(`Dvojic ${pocet}: shoda s referencí ${shoda}, rozdíl ${rozdil}. Spojení ${spojeni}, chybných ${chybna}.`);
  console.log(`Průměr: router ${(tRouter / Number(pocet)).toFixed(1)} ms, reference ${(tRef / Number(pocet)).toFixed(0)} ms.`);
  process.exit(rozdil || chybna ? 1 : 0);
}

main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});

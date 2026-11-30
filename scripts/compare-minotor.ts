/**
 * Porovnání vlastního RAPTORu s knihovnou minotor (MIT, jen devDependency, do serveru se nedostane):
 *   npm run compare:minotor -- <cesta k PID_GTFS.zip> [YYYYMMDD] [počet dvojic]
 * Pro náhodné dvojice zastávek porovná nejdřívější příjezd (max 4 jízdy, odjezd 8:00).
 * Modely přestupů se liší (minotor: přestup 2 min a pěšky do 400 m; zde: 1 min na stejné zastávce,
 * pěšky do 400 m a v uzlu do 800 m), proto se hlásí rozdělení rozdílů, ne jen shoda.
 */
import { sestavitJizdniRad } from "../src/raptor/build";
import { Router } from "../src/raptor/router";

async function main(): Promise<void> {
  const [zip, datum = "20261201", pocet = "300"] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  if (!zip) throw new Error("Zadej cestu k PID_GTFS.zip.");
  const den = new Date(`${datum.slice(0, 4)}-${datum.slice(4, 6)}-${datum.slice(6, 8)}T12:00:00+01:00`);
  const parser = (await import("minotor/parser")) as any;
  const minotor = (await import("minotor")) as any;
  const p = new parser.GtfsParser(zip, parser.standardGtfsProfile, new parser.StraightLineTransferGenerator({ maxDistanceMeters: 400 }));
  parser.setParserLogLevel?.("warn");
  const mt = await p.parseTimetable(den);
  const ms = await p.parseStops();
  const mr = new minotor.Router(mt, ms);

  // --stejne: parametry přestupů co nejblíž minotoru (pěšky do 400 m, 4 km/h, okliky 1,3, přirážka 3 min, přestup 2 min)
  const stejne_ = process.argv.includes("--stejne");
  const jr = await sestavitJizdniRad(zip, datum, "porovnani", stejne_
    ? { okruhM: 400, okruhUzelM: 400, rychlostKmh: 4, oklika: 1.3, minPeskyS: 0, minZmenaS: 120, prirazkaS: 180 }
    : undefined);
  const router = new Router(jr);
  const idx = new Map(jr.zastId.map((id, i) => [id, i]));

  let nahoda = 7;
  const rnd = () => ((nahoda = (nahoda * 1103515245 + 12345) % 2 ** 31), nahoda / 2 ** 31);
  const pouzite = jr.zastId.map((_, i) => i).filter((i) => jr.zastVzorStart[i + 1]! > jr.zastVzorStart[i]!);
  const rozdily: number[] = [];
  let jenMy = 0;
  let jenMinotor = 0;
  let zadne = 0;
  let chybne = 0;
  let zkontrolovano = 0;
  let nejhorsi: string | null = null;
  let nejhorsiD = 0;
  const hhmm = (x: number) => `${String(Math.floor(x / 3600) % 24).padStart(2, "0")}:${String(Math.floor(x / 60) % 60).padStart(2, "0")}`;
  /** Ověří, že spojení jde skutečně projet: časy podle jízdního řádu a návaznost úseků. */
  const kontrola = (sp: ReturnType<Router["hledat"]>[number], start: number, cas: number): string | null => {
    let kde = start;
    let t = cas;
    let poJizde = false;
    for (const u of sp.useky) {
      if (u.z !== kde) return `úsek nezačíná tam, kde skončil předchozí (${jr.zastNazev[u.z]} vs ${jr.zastNazev[kde]})`;
      if (u.typ === "pesky") {
        let ok = false;
        for (let f = jr.pesStart[u.z]!; f < jr.pesStart[u.z + 1]!; f++) if (jr.pesCil[f] === u.do && jr.pesDoba[f] === u.doba) ok = true;
        if (!ok) return "pěší úsek není mezi pěšími přesuny";
        t += u.doba;
        poJizde = false;
      } else {
        const potreba = t + (poJizde ? jr.zastZmena[u.z]! : 0);
        if (u.odjezd < potreba) return `nástup ${hhmm(u.odjezd)} před příchodem ${hhmm(potreba)}`;
        const zakl = jr.spojCasStart[u.spoj]!;
        let pz = -1;
        let pd = -1;
        for (let i = 0; i < 200; i++) {
          if (jr.odjezd[zakl + i] === u.odjezd && pz < 0) pz = i;
          if (jr.prijezd[zakl + i] === u.prijezd && pz >= 0 && i > pz) { pd = i; break; }
        }
        if (pz < 0 || pd < 0) return "časy jízdy neodpovídají spoji";
        t = u.prijezd;
        poJizde = true;
      }
      kde = u.do;
    }
    return t === sp.prijezd ? null : "příjezd nesedí";
  };
  for (let n = 0; n < Number(pocet); n++) {
    const a = pouzite[Math.floor(rnd() * pouzite.length)]!;
    const b = pouzite[Math.floor(rnd() * pouzite.length)]!;
    if (a === b) continue;
    const my = router.hledat({ zdroje: [a], cile: [b], cas: 8 * 3600, maxJizd: 4 });
    const nasPrijezd = my.length ? Math.min(...my.map((s) => s.prijezd)) : null;
    for (const sp of my) {
      zkontrolovano++;
      const c = kontrola(sp, a, 8 * 3600);
      if (c) {
        chybne++;
        if (chybne <= 3) console.log("CHYBA:", c);
      }
    }
    const ma = ms.findStopBySourceStopId(jr.zastId[a]!);
    const mb = ms.findStopBySourceStopId(jr.zastId[b]!);
    let jejich: number | null = null;
    if (ma && mb) {
      const r = mr.route(new minotor.Query.Builder().from(ma.id).to(mb.id).departureTime(8 * 60).maxTransfers(3).build());
      const t = r.arrivalAt(mb.id);
      if (t) jejich = Number(t.arrival) * 60;
    }
    if (nasPrijezd === null && jejich === null) zadne++;
    else if (nasPrijezd === null) jenMinotor++;
    else if (jejich === null) jenMy++;
    else {
      const d = Math.round((nasPrijezd - jejich) / 60);
      rozdily.push(d);
      if (d < nejhorsiD) {
        nejhorsiD = d;
        const sp = my.find((x) => x.prijezd === nasPrijezd)!;
        nejhorsi = `${jr.zastNazev[a]} → ${jr.zastNazev[b]}: my ${hhmm(nasPrijezd)}, minotor ${hhmm(jejich)}; ` +
          sp.useky.map((u) => (u.typ === "jizda" ? `${jr.linkaNazev[u.linka]} ${jr.zastNazev[u.z]} ${hhmm(u.odjezd)}→${jr.zastNazev[u.do]} ${hhmm(u.prijezd)}` : `pěšky ${Math.ceil(u.doba / 60)} min ${jr.zastNazev[u.z]}→${jr.zastNazev[u.do]}`)).join(" | ");
      }
    }
  }
  void idx;
  console.log(`Kontrola konzistence našich spojení: ${chybne} chybných z ${zkontrolovano}`);
  if (nejhorsi) console.log("Největší rozdíl:", nejhorsi);
  const pocetR = rozdily.length;
  const stejne = rozdily.filter((d) => Math.abs(d) <= 1).length;
  const drive = rozdily.filter((d) => d < -1).length;
  const pozdeji = rozdily.filter((d) => d > 1).length;
  rozdily.sort((x, y) => x - y);
  console.log(`Dvojic s výsledkem v obou: ${pocetR}, jen my: ${jenMy}, jen minotor: ${jenMinotor}, žádné spojení: ${zadne}`);
  console.log(`Příjezd ±1 min: ${stejne} (${((100 * stejne) / pocetR).toFixed(1)} %), my dřív: ${drive}, my později: ${pozdeji}`);
  console.log(`Rozdíl v minutách (my − minotor): min ${rozdily[0]}, medián ${rozdily[pocetR >> 1]}, max ${rozdily[pocetR - 1]}`);
}

main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});

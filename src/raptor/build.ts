import { DppError } from "../errors.js";
import { cistTabulku } from "../gtfs/csv.js";
import { cistAdresar, otevritPolozku, type ZipPolozka } from "../gtfs/zip.js";
import { NELZE_NASTOUPIT, NELZE_VYSTOUPIT, VERZE_FORMATU, type JizdniRad } from "./model.js";

/**
 * Sestavení jízdního řádu jednoho dne z GTFS zipu (PID). Čte se proudově, shapes.txt se přeskakuje.
 * Kalendář: calendar.txt + calendar_dates.txt (svátky a výjimky jsou v datech PID).
 */

export interface VolbyPesky {
  /** Okruh pro pěší přestup mezi zastávkami různých uzlů (m). */
  okruhM: number;
  /** Okruh pro přestup v rámci jednoho uzlu ASW, např. metro a tramvaj (m). */
  okruhUzelM: number;
  rychlostKmh: number;
  /** Koeficient okliky: skutečná cesta je delší než vzdušná čára. */
  oklika: number;
  /** Nejkratší pěší přestup mezi různými zastávkami (s). */
  minPeskyS: number;
  /** Výchozí čas na přestup na stejné zastávce (s). */
  minZmenaS: number;
  /** Přirážka ke každému pěšímu přesunu mezi různými zastávkami (orientace, schody, eskalátory) (s). */
  prirazkaS: number;
}

export const VYCHOZI_PESKY: VolbyPesky = { okruhM: 400, okruhUzelM: 800, rychlostKmh: 4.5, oklika: 1.3, minPeskyS: 60, minZmenaS: 60, prirazkaS: 120 };

const DEN = 86400;
const HORIZONT = 30 * 3600; // spoje následujícího dne jen do 06:00 (30 h od začátku dne)

function datumPlus(datum: string, dny: number): string {
  const d = new Date(Date.UTC(Number(datum.slice(0, 4)), Number(datum.slice(4, 6)) - 1, Number(datum.slice(6, 8)) + dny));
  return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}${String(d.getUTCDate()).padStart(2, "0")}`;
}

function denTydne(datum: string): number {
  // 0 = pondělí … 6 = neděle
  const d = new Date(Date.UTC(Number(datum.slice(0, 4)), Number(datum.slice(4, 6)) - 1, Number(datum.slice(6, 8))));
  return (d.getUTCDay() + 6) % 7;
}
const DNY = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];

/** "HH:MM:SS" (i přes 24 h) na sekundy; neplatné = NaN. */
export function casNaSekundy(s: string): number {
  const a = s.trim().split(":");
  if (a.length !== 3) return NaN;
  const h = Number(a[0]);
  const m = Number(a[1]);
  const sec = Number(a[2]);
  if (!Number.isInteger(h) || !Number.isInteger(m) || !Number.isInteger(sec) || m > 59 || sec > 59 || h < 0 || h > 48) return NaN;
  return h * 3600 + m * 60 + sec;
}

function vzdalenostM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371000;
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLon = (lon2 - lon1) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

async function tabulka(zip: string, adresar: Map<string, ZipPolozka>, jmeno: string, povinna = true) {
  const p = adresar.get(jmeno);
  if (!p) {
    if (povinna) throw new DppError("neplatna_odpoved", `GTFS: chybí ${jmeno}.`);
    return null;
  }
  return cistTabulku(await otevritPolozku(zip, p));
}

export interface InfoFeed {
  platnostOd: string;
  platnostDo: string;
}

export async function cistFeedInfo(zip: string): Promise<InfoFeed> {
  const adresar = await cistAdresar(zip);
  const t = await tabulka(zip, adresar, "feed_info.txt", false);
  if (t) for await (const r of t) return { platnostOd: r("feed_start_date"), platnostDo: r("feed_end_date") };
  return { platnostOd: "", platnostDo: "" };
}

interface SurovySpoj {
  linka: number;
  sluzba: string;
  cil: string;
  id: string;
  zast: number[];
  prij: number[];
  odj: number[];
  prizn: number[];
  posl: number[];
}

export async function sestavitJizdniRad(zip: string, datum: string, otisk: string, pesky: VolbyPesky = VYCHOZI_PESKY): Promise<JizdniRad> {
  if (!/^\d{8}$/.test(datum)) throw new DppError("neplatny_vstup", "Neplatné datum jízdního řádu.");
  const adresar = await cistAdresar(zip);
  const dny = [datumPlus(datum, -1), datum, datumPlus(datum, 1)];

  // --- feed_info ---
  let platnostOd = "";
  let platnostDo = "";
  const fi = await tabulka(zip, adresar, "feed_info.txt", false);
  if (fi) for await (const r of fi) {
    platnostOd = r("feed_start_date");
    platnostDo = r("feed_end_date");
    break;
  }

  // --- kalendář: aktivní služby pro D-1, D, D+1 ---
  const aktivni = dny.map(() => new Set<string>());
  const kal = await tabulka(zip, adresar, "calendar.txt", false);
  if (kal) for await (const r of kal) {
    const id = r("service_id");
    dny.forEach((d, i) => {
      if (d >= r("start_date") && d <= r("end_date") && r(DNY[denTydne(d)]!) === "1") aktivni[i]!.add(id);
    });
  }
  const kd = await tabulka(zip, adresar, "calendar_dates.txt", false);
  if (kd) for await (const r of kd) {
    const i = dny.indexOf(r("date"));
    if (i < 0) continue;
    if (r("exception_type") === "1") aktivni[i]!.add(r("service_id"));
    else if (r("exception_type") === "2") aktivni[i]!.delete(r("service_id"));
  }
  const vsechnySluzby = new Set(aktivni.flatMap((s) => [...s]));

  // --- linky ---
  const linkaIdx = new Map<string, number>();
  const linkaId: string[] = [];
  const linkaNazev: string[] = [];
  const linkaTyp: number[] = [];
  for await (const r of (await tabulka(zip, adresar, "routes.txt"))!) {
    linkaIdx.set(r("route_id"), linkaId.length);
    linkaId.push(r("route_id"));
    linkaNazev.push(r("route_short_name") || r("route_id"));
    linkaTyp.push(Number(r("route_type")) || 0);
  }

  // --- zastávky (nástupiště) ---
  const zastIdx = new Map<string, number>();
  const zastId: string[] = [];
  const zastNazev: string[] = [];
  const zastLat: number[] = [];
  const zastLon: number[] = [];
  const zastUzel: number[] = [];
  for await (const r of (await tabulka(zip, adresar, "stops.txt"))!) {
    const lt = r("location_type");
    if (lt !== "" && lt !== "0") continue;
    const lat = Number(r("stop_lat"));
    const lon = Number(r("stop_lon"));
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    zastIdx.set(r("stop_id"), zastId.length);
    zastId.push(r("stop_id"));
    zastNazev.push(r("stop_name"));
    zastLat.push(lat);
    zastLon.push(lon);
    zastUzel.push(Number(r("asw_node_id")) || -1);
  }

  // --- spoje aktivní v některém ze tří dnů ---
  const spoje = new Map<string, SurovySpoj>();
  for await (const r of (await tabulka(zip, adresar, "trips.txt"))!) {
    const sluzba = r("service_id");
    if (!vsechnySluzby.has(sluzba)) continue;
    const linka = linkaIdx.get(r("route_id"));
    if (linka === undefined) continue;
    spoje.set(r("trip_id"), { linka, sluzba, cil: r("trip_headsign"), id: r("trip_id"), zast: [], prij: [], odj: [], prizn: [], posl: [] });
  }

  // --- zastavení ---
  const vadne = new Set<string>();
  for await (const r of (await tabulka(zip, adresar, "stop_times.txt"))!) {
    const s = spoje.get(r("trip_id"));
    if (!s) continue;
    const z = zastIdx.get(r("stop_id"));
    const odj = casNaSekundy(r("departure_time") || r("arrival_time"));
    const prij = casNaSekundy(r("arrival_time") || r("departure_time"));
    if (z === undefined || Number.isNaN(odj) || Number.isNaN(prij)) {
      vadne.add(s.id);
      continue;
    }
    s.zast.push(z);
    s.prij.push(prij);
    s.odj.push(odj);
    s.posl.push(Number(r("stop_sequence")));
    s.prizn.push((r("pickup_type") === "1" ? NELZE_NASTOUPIT : 0) | (r("drop_off_type") === "1" ? NELZE_VYSTOUPIT : 0));
  }
  for (const id of vadne) spoje.delete(id);

  // --- instance spojů po dnech a seskupení do vzorů ---
  interface Instance {
    s: SurovySpoj;
    posun: number;
  }
  const skupiny = new Map<string, Instance[]>();
  for (const s of spoje.values()) {
    if (s.zast.length < 2) continue;
    // seřadit podle stop_sequence (soubor bývá seřazený, ale nespoléhá se na to)
    const poradi = s.posl.map((_, i) => i).sort((a, b) => s.posl[a]! - s.posl[b]!);
    if (poradi.some((v, i) => v !== i)) {
      for (const k of ["zast", "prij", "odj", "prizn", "posl"] as const) s[k] = poradi.map((i) => s[k][i]!);
    }
    const klic = `${s.linka}|${s.zast.join(",")}|${s.prizn.join("")}`;
    for (let d = 0; d < 3; d++) {
      if (!aktivni[d]!.has(s.sluzba)) continue;
      const posun = (d - 1) * DEN;
      if (s.prij[s.prij.length - 1]! + posun < 0) continue; // předchozí den skončil před půlnocí
      if (s.odj[0]! + posun > HORIZONT) continue; // příliš daleko v následujícím dni
      let g = skupiny.get(klic);
      if (!g) skupiny.set(klic, (g = []));
      g.push({ s, posun });
    }
  }

  // FIFO: spoje se v jednom vzoru nesmí předjíždět; jinak se vzor rozdělí.
  const vzory: { linka: number; zast: number[]; prizn: number[]; spoje: Instance[] }[] = [];
  for (const g of skupiny.values()) {
    g.sort((a, b) => a.s.odj[0]! + a.posun - (b.s.odj[0]! + b.posun));
    const pod: Instance[][] = [];
    for (const inst of g) {
      const cil = pod.find((p) => {
        const posl = p[p.length - 1]!;
        for (let i = 0; i < inst.s.zast.length; i++) {
          if (inst.s.odj[i]! + inst.posun < posl.s.odj[i]! + posl.posun) return false;
          if (inst.s.prij[i]! + inst.posun < posl.s.prij[i]! + posl.posun) return false;
        }
        return true;
      });
      if (cil) cil.push(inst);
      else pod.push([inst]);
    }
    const vzor = g[0]!.s;
    for (const p of pod) vzory.push({ linka: vzor.linka, zast: vzor.zast, prizn: vzor.prizn, spoje: p });
  }

  // --- zploštění do typovaných polí ---
  const P = vzory.length;
  const vzorLinka = new Int32Array(P);
  const vzorZastStart = new Int32Array(P + 1);
  const vzorSpojStart = new Int32Array(P + 1);
  let nZast = 0;
  let nSpoj = 0;
  let nCas = 0;
  vzory.forEach((v, p) => {
    vzorLinka[p] = v.linka;
    vzorZastStart[p] = nZast;
    vzorSpojStart[p] = nSpoj;
    nZast += v.zast.length;
    nSpoj += v.spoje.length;
    nCas += v.zast.length * v.spoje.length;
  });
  vzorZastStart[P] = nZast;
  vzorSpojStart[P] = nSpoj;
  const vzorZast = new Int32Array(nZast);
  const vzorPriznaky = new Uint8Array(nZast);
  const spojCasStart = new Int32Array(nSpoj);
  const prijezd = new Int32Array(nCas);
  const odjezd = new Int32Array(nCas);
  const spojId: string[] = new Array(nSpoj);
  const spojCil: string[] = new Array(nSpoj);
  let t = 0;
  let c = 0;
  vzory.forEach((v, p) => {
    vzorZast.set(v.zast, vzorZastStart[p]!);
    vzorPriznaky.set(v.prizn, vzorZastStart[p]!);
    for (const inst of v.spoje) {
      spojCasStart[t] = c;
      spojId[t] = inst.s.id;
      spojCil[t] = inst.s.cil;
      for (let i = 0; i < v.zast.length; i++) {
        prijezd[c + i] = inst.s.prij[i]! + inst.posun;
        odjezd[c + i] = inst.s.odj[i]! + inst.posun;
      }
      c += v.zast.length;
      t++;
    }
  });

  // --- zastávka → vzory ---
  const S = zastId.length;
  const pocty = new Int32Array(S + 1);
  for (let i = 0; i < nZast; i++) pocty[vzorZast[i]! + 1]!++;
  for (let s = 0; s < S; s++) pocty[s + 1]! += pocty[s]!;
  const zastVzorStart = Int32Array.from(pocty);
  const zastVzor = new Int32Array(nZast);
  const zastVzorPoz = new Int32Array(nZast);
  const plneni = Int32Array.from(pocty);
  for (let p = 0; p < P; p++) {
    for (let i = vzorZastStart[p]!; i < vzorZastStart[p + 1]!; i++) {
      const s = vzorZast[i]!;
      const k = plneni[s]!++;
      zastVzor[k] = p;
      zastVzorPoz[k] = i - vzorZastStart[p]!;
    }
  }

  // --- přestupy: stejná zastávka (transfers.txt typ 2) a pěší přesuny ---
  const zastZmena = new Int32Array(S).fill(pesky.minZmenaS);
  const tr = await tabulka(zip, adresar, "transfers.txt", false);
  const zakazane = new Set<string>();
  const pevne = new Map<string, number>();
  if (tr) for await (const r of tr) {
    if (r("from_trip_id") || r("to_trip_id")) continue; // návaznosti konkrétních spojů verze 1 nepoužívá
    const a = zastIdx.get(r("from_stop_id"));
    const b = zastIdx.get(r("to_stop_id"));
    if (a === undefined || b === undefined) continue;
    const typ = r("transfer_type");
    if (typ === "3") zakazane.add(`${a}>${b}`);
    else if (typ === "2") {
      const cas = Number(r("min_transfer_time")) || 0;
      if (a === b) zastZmena[a] = Math.max(cas, 0);
      else pevne.set(`${a}>${b}`, cas);
    }
  }

  // Pěší přesuny: mřížka ~ 0,01° pro hledání sousedů.
  const pouzite = new Uint8Array(S);
  for (let i = 0; i < nZast; i++) pouzite[vzorZast[i]!] = 1;
  const mrizka = new Map<string, number[]>();
  const bunka = (lat: number, lon: number) => `${Math.floor(lat / 0.01)}:${Math.floor(lon / 0.015)}`;
  for (let s = 0; s < S; s++) {
    if (!pouzite[s]) continue;
    const k = bunka(zastLat[s]!, zastLon[s]!);
    let b = mrizka.get(k);
    if (!b) mrizka.set(k, (b = []));
    b.push(s);
  }
  const rychlost = (pesky.rychlostKmh * 1000) / 3600;
  const pesky_: [number, number, number][] = [];
  for (let s = 0; s < S; s++) {
    if (!pouzite[s]) continue;
    const bl = Math.floor(zastLat[s]! / 0.01);
    const bo = Math.floor(zastLon[s]! / 0.015);
    for (let dl = -1; dl <= 1; dl++)
      for (let dlon = -1; dlon <= 1; dlon++) {
        for (const n of mrizka.get(`${bl + dl}:${bo + dlon}`) ?? []) {
          if (n === s || zakazane.has(`${s}>${n}`)) continue;
          const d = vzdalenostM(zastLat[s]!, zastLon[s]!, zastLat[n]!, zastLon[n]!);
          const stejnyUzel = zastUzel[s]! > 0 && zastUzel[s] === zastUzel[n];
          if (d > (stejnyUzel ? pesky.okruhUzelM : pesky.okruhM)) continue;
          const doba = pevne.get(`${s}>${n}`) ?? Math.max(pesky.minPeskyS, Math.round((d * pesky.oklika) / rychlost)) + pesky.prirazkaS;
          pesky_.push([s, n, doba]);
        }
      }
  }
  pesky_.sort((a, b) => a[0] - b[0]);
  const pesStart = new Int32Array(S + 1);
  for (const [s] of pesky_) pesStart[s + 1]!++;
  for (let s = 0; s < S; s++) pesStart[s + 1]! += pesStart[s]!;
  const pesCil = Int32Array.from(pesky_.map((x) => x[1]));
  const pesDoba = Int32Array.from(pesky_.map((x) => x[2]));

  return {
    verzeFormatu: VERZE_FORMATU,
    datum,
    verzeDat: `${platnostOd}-${platnostDo}/${otisk}`,
    platnostOd,
    platnostDo,
    zastId,
    zastNazev,
    zastLat: Float64Array.from(zastLat),
    zastLon: Float64Array.from(zastLon),
    zastZmena,
    pesStart,
    pesCil,
    pesDoba,
    linkaId,
    linkaNazev,
    linkaTyp: Int16Array.from(linkaTyp),
    vzorLinka,
    vzorZastStart,
    vzorZast,
    vzorPriznaky,
    vzorSpojStart,
    spojCasStart,
    prijezd,
    odjezd,
    spojId,
    spojCil,
    zastVzorStart,
    zastVzor,
    zastVzorPoz,
  };
}

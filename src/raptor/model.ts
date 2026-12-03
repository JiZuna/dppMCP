/**
 * Jízdní řád jednoho provozního dne pro RAPTOR. Vše v typovaných polích (CSR = začátky + seznam),
 * aby se celé PID vešlo do malé paměti a šlo rychle uložit na disk (v8.serialize).
 *
 * Časy jsou sekundy od „poledne minus 12 h“ daného dne (definice GTFS). Spoje předchozího dne
 * (časy přes 24:00) jsou posunuté o −86 400 s, ranní spoje následujícího dne o +86 400 s.
 */

export const VERZE_FORMATU = 1;

/** Příznaky zastavení ve vzoru: nelze nastoupit / nelze vystoupit (GTFS pickup_type / drop_off_type = 1). */
export const NELZE_NASTOUPIT = 1;
export const NELZE_VYSTOUPIT = 2;

export interface JizdniRad {
  verzeFormatu: number;
  /** Provozní den YYYYMMDD. */
  datum: string;
  /** Verze dat: platnost z feed_info a otisk zdrojového zipu. */
  verzeDat: string;
  platnostOd: string;
  platnostDo: string;

  // Zastávky (nástupiště, GTFS location_type 0)
  zastId: string[];
  zastNazev: string[];
  zastLat: Float64Array;
  zastLon: Float64Array;
  /** Minimální čas přestupu na stejné zastávce v sekundách. */
  zastZmena: Int32Array;

  // Pěší přesuny mezi zastávkami (CSR podle výchozí zastávky)
  pesStart: Int32Array;
  pesCil: Int32Array;
  pesDoba: Int32Array;

  // Linky
  linkaId: string[];
  linkaNazev: string[];
  linkaTyp: Int16Array;

  // Vzory tras: posloupnost zastávek jedné linky; spoje ve vzoru se nepředjíždějí (FIFO)
  vzorLinka: Int32Array;
  vzorZastStart: Int32Array;
  vzorZast: Int32Array;
  vzorPriznaky: Uint8Array;
  vzorSpojStart: Int32Array;

  // Spoje: časy uložené za sebou po zastávkách vzoru
  spojCasStart: Int32Array;
  prijezd: Int32Array;
  odjezd: Int32Array;
  spojId: string[];
  spojCil: string[];

  // Zastávka → (vzor, pozice) (CSR)
  zastVzorStart: Int32Array;
  zastVzor: Int32Array;
  zastVzorPoz: Int32Array;
}

export function pocetZastavek(jr: JizdniRad): number {
  return jr.zastId.length;
}

/** Index vzoru, do kterého patří spoj (spoje jsou ve vzorech za sebou). */
export function vzorSpoje(jr: JizdniRad, spoj: number): number {
  const v = jr.vzorSpojStart;
  let lo = 0;
  let hi = v.length - 2;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (v[mid]! <= spoj) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

const indexySpoju = new WeakMap<JizdniRad, Map<string, number[]>>();

/** trip_id → indexy spojů. Jeden trip_id může mít více instancí (předchozí, tento a následující den). */
export function spojePodleId(jr: JizdniRad, tripId: string): number[] {
  let m = indexySpoju.get(jr);
  if (!m) {
    m = new Map();
    jr.spojId.forEach((id, i) => {
      const l = m!.get(id);
      if (l) l.push(i);
      else m!.set(id, [i]);
    });
    indexySpoju.set(jr, m);
  }
  return m.get(tripId) ?? [];
}

/** Zastavení spoje: indexy zastávek a časy (sekundy od začátku dne jízdního řádu). */
export function zastaveniSpoje(jr: JizdniRad, spoj: number): { zast: number; prijezd: number; odjezd: number }[] {
  const p = vzorSpoje(jr, spoj);
  const z0 = jr.vzorZastStart[p]!;
  const n = jr.vzorZastStart[p + 1]! - z0;
  const c = jr.spojCasStart[spoj]!;
  return Array.from({ length: n }, (_, i) => ({ zast: jr.vzorZast[z0 + i]!, prijezd: jr.prijezd[c + i]!, odjezd: jr.odjezd[c + i]! }));
}

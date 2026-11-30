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

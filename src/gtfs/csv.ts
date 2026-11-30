import type { Readable } from "node:stream";
import { DppError } from "../errors.js";

/**
 * Proudový CSV parser (RFC 4180): uvozovky, zdvojené uvozovky, čárky a konce řádků v uvozovkách,
 * CRLF i LF, BOM. Pole se skládají z úseků (slice), ne po znacích, kvůli rychlosti (stop_times má 100 MB).
 */

export type Radek = (sloupec: string) => string;

export interface CsvVolby {
  /** Po kolika řádcích předat řízení smyčce událostí (server mezitím odpovídá na jiné dotazy). */
  davka?: number;
  maxDelkaPole?: number;
}

export async function* cistCsv(vstup: AsyncIterable<Buffer | string>, volby: CsvVolby = {}): AsyncGenerator<string[], void, undefined> {
  const maxPole = volby.maxDelkaPole ?? 100_000;
  const dekoder = new TextDecoder("utf-8");
  let radek: string[] = [];
  let pole = "";
  let vUvozovkach = false;
  let cekaUvozovka = false; // v uvozovkách přišla uvozovka: buď konec pole, nebo zdvojená
  let prvni = true;

  const dokoncitPole = (s: string) => {
    radek.push(s);
    pole = "";
  };

  for await (const kus of vstup) {
    let text = typeof kus === "string" ? kus : dekoder.decode(kus, { stream: true });
    if (prvni && text.length > 0) {
      if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
      prvni = false;
    }
    const hotove: string[][] = [];
    let zacatek = 0;
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      if (vUvozovkach) {
        if (cekaUvozovka) {
          cekaUvozovka = false;
          if (c === 34) {
            pole += '"';
            zacatek = i + 1;
            continue;
          }
          vUvozovkach = false;
          zacatek = i; // znak se zpracuje níž jako mimo uvozovky
        } else {
          if (c === 34) {
            pole += text.slice(zacatek, i);
            cekaUvozovka = true;
          }
          continue;
        }
      }
      if (c === 34) {
        pole += text.slice(zacatek, i);
        vUvozovkach = true;
        zacatek = i + 1;
      } else if (c === 44) {
        dokoncitPole(pole + text.slice(zacatek, i));
        zacatek = i + 1;
      } else if (c === 10) {
        let s = pole + text.slice(zacatek, i);
        if (s.endsWith("\r")) s = s.slice(0, -1);
        dokoncitPole(s);
        hotove.push(radek);
        radek = [];
        zacatek = i + 1;
      }
    }
    if (!cekaUvozovka) pole += text.slice(zacatek);
    if (pole.length > maxPole) throw new DppError("neplatna_odpoved", "GTFS: příliš dlouhé pole v CSV.");
    for (const r of hotove) yield r;
  }
  if (vUvozovkach && !cekaUvozovka) throw new DppError("neplatna_odpoved", "GTFS: neuzavřené uvozovky v CSV.");
  if (pole.length > 0 || radek.length > 0) {
    dokoncitPole(pole.endsWith("\r") ? pole.slice(0, -1) : pole);
    yield radek;
  }
}

/** Řádky s přístupem podle názvu sloupce. Prázdné řádky přeskočí, chybějící sloupec = "". */
export async function* cistTabulku(vstup: Readable | AsyncIterable<Buffer | string>, volby: CsvVolby = {}): AsyncGenerator<Radek, void, undefined> {
  const davka = volby.davka ?? 20_000;
  let hlavicka: Map<string, number> | null = null;
  let n = 0;
  for await (const r of cistCsv(vstup as AsyncIterable<Buffer | string>, volby)) {
    if (!hlavicka) {
      hlavicka = new Map(r.map((h, i) => [h.trim(), i]));
      continue;
    }
    if (r.length === 1 && r[0] === "") continue;
    const h = hlavicka;
    yield (sloupec: string) => {
      const i = h.get(sloupec);
      return i === undefined ? "" : (r[i] ?? "");
    };
    if (++n % davka === 0) await new Promise<void>((res) => setImmediate(res));
  }
}

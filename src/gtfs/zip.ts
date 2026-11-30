import { createReadStream } from "node:fs";
import { open } from "node:fs/promises";
import { Readable } from "node:stream";
import { createInflateRaw } from "node:zlib";
import { DppError } from "../errors.js";

/**
 * Minimální čtení zipu (bez závislostí): centrální adresář, metody 0 (uloženo) a 8 (deflate).
 * Zip64 a šifrování nepodporuje (GTFS PID je ~50 MB). Soubor se čte proudově, nikdy celý do paměti.
 */

export interface ZipPolozka {
  jmeno: string;
  metoda: number;
  komprimovano: number;
  velikost: number;
  offsetHlavicky: number;
}

const EOCD = 0x06054b50;
const CEN = 0x02014b50;
const LOC = 0x04034b50;
const MAX_KOMENTAR = 0xffff;

function chyba(co: string): DppError {
  return new DppError("neplatna_odpoved", `GTFS zip: ${co}.`);
}

export async function cistAdresar(cesta: string): Promise<Map<string, ZipPolozka>> {
  const fh = await open(cesta, "r");
  try {
    const { size } = await fh.stat();
    const delka = Math.min(size, 22 + MAX_KOMENTAR);
    const konec = Buffer.alloc(delka);
    await fh.read(konec, 0, delka, size - delka);
    let i = delka - 22;
    for (; i >= 0; i--) if (konec.readUInt32LE(i) === EOCD) break;
    if (i < 0) throw chyba("chybí konec centrálního adresáře");
    const pocet = konec.readUInt16LE(i + 10);
    const velikostCd = konec.readUInt32LE(i + 12);
    const offsetCd = konec.readUInt32LE(i + 16);
    if (pocet === 0xffff || offsetCd === 0xffffffff) throw chyba("zip64 není podporovaný");
    if (offsetCd + velikostCd > size) throw chyba("poškozený adresář");

    const cd = Buffer.alloc(velikostCd);
    await fh.read(cd, 0, velikostCd, offsetCd);
    const polozky = new Map<string, ZipPolozka>();
    let p = 0;
    for (let n = 0; n < pocet; n++) {
      if (p + 46 > cd.length || cd.readUInt32LE(p) !== CEN) throw chyba("poškozený záznam adresáře");
      const priznaky = cd.readUInt16LE(p + 8);
      const metoda = cd.readUInt16LE(p + 10);
      const komprimovano = cd.readUInt32LE(p + 20);
      const velikost = cd.readUInt32LE(p + 24);
      const delkaJmena = cd.readUInt16LE(p + 28);
      const delkaExtra = cd.readUInt16LE(p + 30);
      const delkaKomentare = cd.readUInt16LE(p + 32);
      const offsetHlavicky = cd.readUInt32LE(p + 42);
      const jmeno = cd.toString("utf8", p + 46, p + 46 + delkaJmena);
      if (priznaky & 1) throw chyba("šifrované soubory nejsou podporované");
      if (komprimovano === 0xffffffff || velikost === 0xffffffff || offsetHlavicky === 0xffffffff) throw chyba("zip64 není podporovaný");
      polozky.set(jmeno, { jmeno, metoda, komprimovano, velikost, offsetHlavicky });
      p += 46 + delkaJmena + delkaExtra + delkaKomentare;
    }
    return polozky;
  } finally {
    await fh.close();
  }
}

/** Proud rozbaleného obsahu jedné položky. Kontroluje skutečnou velikost proti adresáři (ochrana proti zip bombě). */
export async function otevritPolozku(cesta: string, polozka: ZipPolozka): Promise<Readable> {
  const fh = await open(cesta, "r");
  const hlava = Buffer.alloc(30);
  try {
    await fh.read(hlava, 0, 30, polozka.offsetHlavicky);
  } finally {
    await fh.close();
  }
  if (hlava.readUInt32LE(0) !== LOC) throw chyba("poškozená lokální hlavička");
  const start = polozka.offsetHlavicky + 30 + hlava.readUInt16LE(26) + hlava.readUInt16LE(28);
  if (polozka.komprimovano === 0) return Readable.from([]);
  const surovy = createReadStream(cesta, { start, end: start + polozka.komprimovano - 1 });
  if (polozka.metoda === 0) return surovy;
  if (polozka.metoda !== 8) throw chyba(`nepodporovaná metoda komprese ${polozka.metoda}`);
  const inflate = createInflateRaw();
  let celkem = 0;
  inflate.on("data", (c: Buffer) => {
    celkem += c.length;
    if (celkem > polozka.velikost) inflate.destroy(chyba("rozbalená data jsou větší, než uvádí adresář"));
  });
  surovy.on("error", (e) => inflate.destroy(e));
  return surovy.pipe(inflate);
}

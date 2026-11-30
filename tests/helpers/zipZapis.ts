import { crc32, deflateRawSync } from "node:zlib";

/** Minimální zápis zipu pro testy a výřez GTFS (metoda 8 deflate nebo 0 uloženo). */
export function vytvoritZip(soubory: Record<string, string | Buffer>, metoda: 0 | 8 = 8): Buffer {
  const lokalni: Buffer[] = [];
  const centralni: Buffer[] = [];
  let offset = 0;
  for (const [jmeno, obsah] of Object.entries(soubory)) {
    const data = Buffer.isBuffer(obsah) ? obsah : Buffer.from(obsah, "utf8");
    const komp = metoda === 8 ? deflateRawSync(data) : data;
    const nazev = Buffer.from(jmeno, "utf8");
    const crc = crc32(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0x0800, 6);
    lh.writeUInt16LE(metoda, 8);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(komp.length, 18);
    lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(nazev.length, 26);
    lokalni.push(lh, nazev, komp);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0x0800, 8);
    ch.writeUInt16LE(metoda, 10);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(komp.length, 20);
    ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(nazev.length, 28);
    ch.writeUInt32LE(offset, 42);
    centralni.push(ch, nazev);
    offset += 30 + nazev.length + komp.length;
  }
  const cd = Buffer.concat(centralni);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(Object.keys(soubory).length, 8);
  eocd.writeUInt16LE(Object.keys(soubory).length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...lokalni, cd, eocd]);
}

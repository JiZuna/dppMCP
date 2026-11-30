import { writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { cistCsv, cistTabulku } from "../../src/gtfs/csv";
import { cistAdresar, otevritPolozku } from "../../src/gtfs/zip";
import { casNaSekundy } from "../../src/raptor/build";
import { vytvoritZip } from "../helpers/zipZapis";

async function csv(text: string, poZnacich = false): Promise<string[][]> {
  const vstup = poZnacich ? Readable.from(Array.from(Buffer.from(text, "utf8")).map((b) => Buffer.from([b]))) : Readable.from([Buffer.from(text, "utf8")]);
  const out: string[][] = [];
  for await (const r of cistCsv(vstup)) out.push(r);
  return out;
}

describe("CSV", () => {
  const text = '﻿a,b,c\r\n1,"x, y","řekl ""ahoj"""\r\n2,"víc\nřádků",\n3,,konec';
  const ocekavano = [
    ["a", "b", "c"],
    ["1", "x, y", 'řekl "ahoj"'],
    ["2", "víc\nřádků", ""],
    ["3", "", "konec"],
  ];

  test("uvozovky, zdvojené uvozovky, čárky a konce řádků v poli, CRLF, BOM, poslední řádek bez konce", async () => {
    expect(await csv(text)).toEqual(ocekavano);
  });

  test("stejný výsledek při rozdělení vstupu po bajtech (hranice kusů i uvnitř UTF-8 znaku)", async () => {
    expect(await csv(text, true)).toEqual(ocekavano);
  });

  test("neuzavřené uvozovky = chyba", async () => {
    await expect(csv('a\n"neuzavřeno')).rejects.toMatchObject({ kod: "neplatna_odpoved" });
  });

  test("tabulka: přístup podle názvu sloupce, chybějící sloupec prázdný, prázdné řádky pryč", async () => {
    const radky: string[] = [];
    for await (const r of cistTabulku(Readable.from(["id,nazev\n1,Radlická\n\n2,Anděl\n"]))) radky.push(`${r("id")}:${r("nazev")}:${r("neni")}`);
    expect(radky).toEqual(["1:Radlická:", "2:Anděl:"]);
  });
});

describe("zip", () => {
  const dir = mkdtempSync(join(tmpdir(), "dpp-zip-"));
  const ulozit = (jmeno: string, data: Buffer) => {
    const p = join(dir, jmeno);
    writeFileSync(p, data);
    return p;
  };
  const precist = async (p: string, jmeno: string) => {
    const a = await cistAdresar(p);
    const casti: Buffer[] = [];
    for await (const c of await otevritPolozku(p, a.get(jmeno)!)) casti.push(c as Buffer);
    return Buffer.concat(casti).toString("utf8");
  };

  test("deflate i uložené soubory, diakritika v obsahu", async () => {
    for (const metoda of [8, 0] as const) {
      const p = ulozit(`t${metoda}.zip`, vytvoritZip({ "a.txt": "Příliš žluťoučký kůň", "prazdny.txt": "" }, metoda));
      expect(await precist(p, "a.txt")).toBe("Příliš žluťoučký kůň");
      expect(await precist(p, "prazdny.txt")).toBe("");
    }
  });

  test("výřez GTFS PID: všechny tabulky", async () => {
    const a = await cistAdresar(join(__dirname, "..", "fixtures", "gtfs", "pid-vyrez.zip"));
    expect([...a.keys()].sort()).toEqual(
      ["calendar.txt", "calendar_dates.txt", "feed_info.txt", "routes.txt", "stop_times.txt", "stops.txt", "transfers.txt", "trips.txt"].sort(),
    );
  });

  test("není zip = chyba", async () => {
    await expect(cistAdresar(ulozit("nezip.zip", Buffer.from("tohle neni zip")))).rejects.toMatchObject({ kod: "neplatna_odpoved" });
  });

  test("rozbalená data větší než adresář (zip bomba) = chyba", async () => {
    const z = vytvoritZip({ "a.txt": "x".repeat(10000) });
    // přepsat velikost v centrálním adresáři na 10 bajtů
    const cd = z.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    z.writeUInt32LE(10, cd + 24);
    const p = ulozit("bomba.zip", z);
    await expect(precist(p, "a.txt")).rejects.toMatchObject({ kod: "neplatna_odpoved" });
  });

  test("šifrovaný soubor odmítnut", async () => {
    const z = vytvoritZip({ "a.txt": "tajne" });
    const cd = z.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    z.writeUInt16LE(0x0801, cd + 8);
    await expect(cistAdresar(ulozit("sifra.zip", z))).rejects.toMatchObject({ kod: "neplatna_odpoved" });
  });
});

test.each([
  ["07:29:15", 26955],
  ["25:10:00", 90600],
  ["30:00:00", 108000],
  [" 7:05:00", 25500],
  ["7:60:00", NaN],
  ["abc", NaN],
  ["", NaN],
])("casNaSekundy(%s)", (v, s) => {
  expect(casNaSekundy(v)).toBe(s);
});

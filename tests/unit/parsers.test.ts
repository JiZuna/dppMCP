import { DppError } from "../../src/errors";
import { dekodovatAlerts } from "../../src/sources/gtfsrt";
import { parsovatRss } from "../../src/sources/rss";
import { fixture } from "../helpers/replayServer";

/** Ruční kódování protobuf pro testy vadných a neobvyklých dat. */
function varint(n: number): number[] {
  const out: number[] = [];
  while (n > 127) {
    out.push((n & 0x7f) | 0x80);
    n = Math.floor(n / 128);
  }
  out.push(n);
  return out;
}
function pole(cislo: number, obsah: Uint8Array | number[]): number[] {
  const b = [...obsah];
  return [...varint(cislo * 8 + 2), ...varint(b.length), ...b];
}
function cislo(cislo_: number, v: number): number[] {
  return [...varint(cislo_ * 8), ...varint(v)];
}
const t = (s: string) => [...Buffer.from(s, "utf8")];
const preklad = (text: string, jazyk: string) => pole(1, [...pole(1, t(text)), ...pole(2, t(jazyk))]);

describe("GTFS-RT alerts", () => {
  test("produkční ukázka: linky strukturovaně, čas, závažnost, odkaz", () => {
    const a = dekodovatAlerts(fixture("golemio/alerts-produkce.pb"));
    expect(a).toHaveLength(4);
    const prvni = a.find((x) => x.routeIds.includes("L304"))!;
    expect(prvni.id).toBe("alert-74c33e15-7d71-4301-bdf4-d2d07b6b8292");
    expect(prvni.obdobi).toEqual([{ start: 1796068380, end: 1796074200 }]);
    expect(prvni.zavaznost).toBe(3);
    expect(prvni.url).toBe("https://pid.cz/mimoradnost/?uuid=74c33e15-7d71-4301-bdf4-d2d07b6b8292");
    expect(prvni.nadpis).toBe("Kukulova - Zličín - Rakovník");
  });

  test("testovací ukázka (rabin) se dekóduje", () => {
    const a = dekodovatAlerts(fixture("golemio/alerts-rabin.pb"));
    expect(a.length).toBeGreaterThan(0);
    for (const x of a) expect(x.id).toMatch(/^alert-/);
  });

  test("čeština má přednost před angličtinou, zastávky a neznámá pole", () => {
    const alert = [
      ...pole(5, pole(5, t("U957Z1P"))),
      ...pole(10, [...preklad("Header EN", "en"), ...preklad("Nadpis CZ", "cs")]),
      ...cislo(99, 7), // neznámé pole se přeskočí
      ...cislo(14, 4),
    ];
    const feed = Uint8Array.from(pole(2, [...pole(1, t("alert-x")), ...pole(5, alert)]));
    const [a] = dekodovatAlerts(feed);
    expect(a).toMatchObject({ id: "alert-x", stopIds: ["U957Z1P"], nadpis: "Nadpis CZ", zavaznost: 4 });
  });

  test("smazaná entita se vynechá", () => {
    const feed = Uint8Array.from(pole(2, [...pole(1, t("a")), ...cislo(2, 1), ...pole(5, cislo(14, 2))]));
    expect(dekodovatAlerts(feed)).toEqual([]);
  });

  test.each([
    ["useknutá délka", Uint8Array.from([0x12, 0x50, 0x01])],
    ["nekonečný varint", Uint8Array.from([0x08, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff])],
    ["neplatný typ pole", Uint8Array.from([0x0b])],
    ["pole 0", Uint8Array.from([0x00, 0x01])],
  ])("vadná data: %s = neplatna_odpoved, ne pád", (_n, data) => {
    expect(() => dekodovatAlerts(data)).toThrow(DppError);
  });

  test("prázdný feed = žádné alerty", () => {
    expect(dekodovatAlerts(new Uint8Array())).toEqual([]);
  });
});

describe("RSS PID", () => {
  test("mimořádnosti: linky strukturovaně, čas v unixových sekundách", () => {
    const p = parsovatRss(fixture("pid/rss-mimoradnosti.xml"));
    expect(p.length).toBeGreaterThan(0);
    expect(p[0]).toMatchObject({ guid: "102237124-9", od: 1796068380, do: 1796074200, linky: ["304"] });
  });

  test("výluky: víc linek, priorita, HTML obsah", () => {
    const p = parsovatRss(fixture("pid/rss-vyluky.xml"));
    expect(p).toHaveLength(8);
    expect(p[0]!.linky.length).toBeGreaterThan(1);
    expect(p[0]!.priorita).toBe(1);
    expect(p[0]!.obsah).toContain("<");
  });

  test("jedna linka i prázdné dateTo", () => {
    const xml = `<?xml version="1.0"?><rss><channel><item><title>T</title><guid>g1</guid><dateFrom>100</dateFrom><dateTo></dateTo><lines><line>21</line></lines><description>x</description></item></channel></rss>`;
    expect(parsovatRss(Buffer.from(xml))).toEqual([{ guid: "g1", nadpis: "T", odkaz: null, od: 100, do: null, linky: ["21"], priorita: null, obsah: "x" }]);
  });

  test("podivné linky se zahodí", () => {
    const xml = `<?xml version="1.0"?><rss><channel><item><title>T</title><guid>g</guid><lines><line>21</line><line>../../x</line><line>${"9".repeat(30)}</line></lines></item></channel></rss>`;
    const [p] = parsovatRss(Buffer.from(xml));
    expect(p!.linky).toEqual(["21"]);
  });

  test("DOCTYPE s externí entitou (XXE) = odmítnuto", () => {
    const xml = `<?xml version="1.0"?><!DOCTYPE r [<!ENTITY x SYSTEM "file:///etc/passwd">]><rss><channel><item><title>&x;</title><guid>g</guid></item></channel></rss>`;
    expect(() => parsovatRss(Buffer.from(xml))).toThrow(DppError);
  });

  test("neplatné XML", () => {
    expect(() => parsovatRss(Buffer.from("<rss><channel><item>"))).toThrow(DppError);
    expect(() => parsovatRss(Buffer.from("<html></html>"))).toThrow(DppError);
  });
});

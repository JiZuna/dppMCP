import { bezpecnyOdkazPid, normalizovat, odstranitHtml, seraditLinky, vycistit, zkratit } from "../../src/text";
import { casNaPrahu, doPrahy } from "../../src/time";

describe("normalizovat (diakritika)", () => {
  test.each([
    ["Radlická", "radlicka"],
    ["Můstek", "mustek"],
    ["Karlovo náměstí", "karlovo namesti"],
    ["  Smíchovské   nádraží ", "smichovske nadrazi"],
    ["Benátky n.Jiz.,aut.st.", "benatky n jiz aut st"],
    ["ŘEPY", "repy"],
  ])("%s → %s", (vstup, vystup) => {
    expect(normalizovat(vstup)).toBe(vystup);
  });
});

describe("zkratit", () => {
  test("krátký text beze změny", () => {
    expect(zkratit("ahoj", 500)).toEqual({ text: "ahoj", zkraceno: false });
  });
  test("dlouhý text na max 500 znaků s výpustkou", () => {
    const r = zkratit("a".repeat(2000), 500);
    expect(Array.from(r.text)).toHaveLength(500);
    expect(r.text.endsWith("…")).toBe(true);
    expect(r.zkraceno).toBe(true);
  });
  test("nerozdělí emoji (surrogate pair)", () => {
    const r = zkratit("😀".repeat(10), 5);
    expect(r.text).toBe("😀😀😀😀…");
  });
});

describe("odstranitHtml a vycistit", () => {
  test("značky, skripty, entity", () => {
    const html = '<p>Linka <b>21</b>&nbsp;jede&amp;stojí</p><script>alert("x")</script><style>p{}</style><br>konec &#269;&#x161;';
    expect(vycistit(odstranitHtml(html))).toBe("Linka 21 jede&stojí konec čš");
  });
  test("řídicí a neviditelné znaky pryč", () => {
    expect(vycistit("a\u0000b​c d\te\n\nf")).toBe("a b c d e f");
  });
});

describe("bezpecnyOdkazPid", () => {
  test.each([
    ["https://pid.cz/mimoradnost/?uuid=abc", "https://pid.cz/mimoradnost/?uuid=abc"],
    ["http://pid.cz/x", null],
    ["https://pid.cz.evil.example/x", null],
    ["https://evil.example/pid.cz", null],
    ["https://user:pw@pid.cz/x", null],
    ["javascript:alert(1)", null],
    ["", null],
  ])("%s", (vstup, vystup) => {
    expect(bezpecnyOdkazPid(vstup)).toBe(vystup);
  });
});

test("seraditLinky: čísla podle hodnoty, pak písmena, bez duplicit", () => {
  expect(seraditLinky(["130", "21", "B", "5", "X18", "21", "A"])).toEqual(["5", "21", "130", "A", "B", "X18"]);
});

describe("čas v Praze", () => {
  test("zima +01:00, léto +02:00", () => {
    expect(doPrahy(new Date("2026-11-30T20:00:00Z"))).toBe("2026-11-30T21:00:00+01:00");
    expect(doPrahy(new Date("2026-07-01T10:00:00Z"))).toBe("2026-07-01T12:00:00+02:00");
  });
  test("ISO s posunem, UTC i unixové sekundy", () => {
    expect(casNaPrahu("2026-11-30T21:37:35+01:00")).toBe("2026-11-30T21:37:35+01:00");
    expect(casNaPrahu("2026-11-30T20:37:35.000Z")).toBe("2026-11-30T21:37:35+01:00");
    expect(casNaPrahu(1796068380)).toBe("2026-11-30T20:53:00+01:00");
    expect(casNaPrahu("nesmysl")).toBeNull();
    expect(casNaPrahu(null)).toBeNull();
  });
});

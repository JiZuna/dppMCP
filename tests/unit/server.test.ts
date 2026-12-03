import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { vytvoritServer } from "../../src/server";
import { json, TESTOVACI_KLIC, testKontext, type TestKontext } from "../helpers/kontext";

let t: TestKontext;
let client: Client;

beforeEach(async () => {
  t = await testKontext();
  const [a, b] = InMemoryTransport.createLinkedPair();
  await vytvoritServer(t.ctx).connect(a);
  client = new Client({ name: "test", version: "0" });
  await client.connect(b);
});
afterEach(async () => {
  await client.close();
  await t.server.stop();
});

describe("MCP server", () => {
  test("tools/list: 7 nástrojů, anotace, vstupní i výstupní schéma", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((x) => x.name).sort()).toEqual([
      "get_departures",
      "get_disruptions",
      "get_transfers",
      "get_trip",
      "get_vehicle_positions",
      "plan_journey",
      "search_stops",
    ]);
    for (const tool of tools) {
      expect(tool.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false, openWorldHint: true });
      expect(tool.inputSchema.type).toBe("object");
      expect(tool.outputSchema?.type).toBe("object");
      expect(tool.description!.length).toBeGreaterThan(20);
    }
  });

  test("popisy nástrojů neobsahují data ze zdrojů", async () => {
    await client.callTool({ name: "get_disruptions", arguments: { kind: "all" } }); // naplní cache
    const { tools } = await client.listTools();
    const popisy = JSON.stringify(tools);
    for (const kus of ["Kukulova", "Zličín", "Rakovník", "pid.cz/mimoradnost"]) expect(popisy).not.toContain(kus);
  });

  test("volání vrací text i structuredContent", async () => {
    const r = await client.callTool({ name: "search_stops", arguments: { query: "radlicka", limit: 2 } });
    expect(r.isError).toBeFalsy();
    const sc = r.structuredContent as { zastavky: { nazev: string }[] };
    expect(sc.zastavky[0]!.nazev).toBe("Radlická");
    expect(JSON.parse((r.content as { text: string }[])[0]!.text)).toEqual(sc);
  });

  test("neplatný vstup: chyba bez ozvěny hodnoty", async () => {
    const r = await client.callTool({ name: "get_departures", arguments: { stop: "x", limit: 999, navic: "ZNACKA-VSTUPU" } });
    expect(r.isError).toBe(true);
    const text = (r.content as { text: string }[])[0]!.text;
    expect(JSON.parse(text).chyba).toBe("neplatny_vstup");
    expect(text).not.toContain("ZNACKA-VSTUPU");
    expect(text).not.toContain("999");
  });

  test("neznámý nástroj", async () => {
    const r = await client.callTool({ name: "spust_pracku", arguments: {} });
    expect(r.isError).toBe(true);
  });

  test("klíč se neobjeví v žádném výsledku ani chybě", async () => {
    const vysledky = [
      await client.callTool({ name: "search_stops", arguments: { query: "andel" } }),
      await client.callTool({ name: "get_departures", arguments: { stop: "Radlická" } }),
      await client.callTool({ name: "get_disruptions", arguments: { kind: "all" } }),
      await client.callTool({ name: "get_vehicle_positions", arguments: { line: "9" } }),
    ];
    t.server.nastavit("/golemio/v2/pid/departureboards", json(`{"error":"bad token ${TESTOVACI_KLIC}"}`, 401));
    t.ctx.cache.vymazat();
    const chyba = await client.callTool({ name: "get_departures", arguments: { stop: "U957Z1P" } });
    expect(chyba.isError).toBe(true);
    expect(JSON.parse((chyba.content as { text: string }[])[0]!.text).chyba).toBe("neplatny_klic");
    for (const v of [...vysledky, chyba]) expect(JSON.stringify(v)).not.toContain(TESTOVACI_KLIC);
  });
});

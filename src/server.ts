#!/usr/bin/env node
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult, type Tool } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { loadConfig } from "./config.js";
import { vytvoritKontext, type Kontext } from "./context.js";
import { bezpecnaChyba } from "./errors.js";
import type { Nastroj } from "./tools/common.js";
import { getDepartures } from "./tools/departures.js";
import { getDisruptions } from "./tools/disruptions.js";
import { searchStops } from "./tools/searchStops.js";
import { getVehiclePositions } from "./tools/vehicles.js";

/**
 * MCP server dpp (Pražská integrovaná doprava) přes stdio. Obyčejný server: žádné úrovně, identity ani pravidla,
 * ty patří do MCP brány nebo klienta. Všechny nástroje jen čtou. Logy jdou jen na stderr (stdout patří protokolu).
 */

export const VERZE = "0.1.0";
export const NASTROJE: readonly Nastroj[] = [searchStops, getDepartures, getDisruptions, getVehiclePositions] as unknown as Nastroj[];

function jsonSchema(schema: z.ZodType, io: "input" | "output"): Tool["inputSchema"] {
  const s = z.toJSONSchema(schema, { io, unrepresentable: "any" }) as Record<string, unknown>;
  delete s.$schema;
  return s as Tool["inputSchema"];
}

export function seznamNastroju(): Tool[] {
  return NASTROJE.map((n) => ({
    name: n.name,
    title: n.anotace.title,
    description: n.description,
    inputSchema: jsonSchema(n.vstup, "input"),
    outputSchema: jsonSchema(n.vystup, "output") as Tool["outputSchema"],
    annotations: { ...n.anotace },
  }));
}

function chybaVysledek(kod: string, zprava: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text: JSON.stringify({ chyba: kod, zprava }) }] };
}

export async function zavolatNastroj(ctx: Kontext, jmeno: string, args: unknown): Promise<CallToolResult> {
  const n = NASTROJE.find((x) => x.name === jmeno);
  if (!n) return chybaVysledek("neznamy_nastroj", "Neznámý nástroj.");
  const vstup = n.vstup.safeParse(args ?? {});
  if (!vstup.success) {
    // Jen cesty a druhy chyb, ne hodnoty ze vstupu.
    const detail = vstup.error.issues.map((i) => `${i.path.join(".") || "(vstup)"}: ${i.code}`).join("; ");
    return chybaVysledek("neplatny_vstup", `Neplatný vstup: ${detail}`);
  }
  try {
    const out = await n.spustit(vstup.data, ctx);
    const overeno = n.vystup.parse(out) as Record<string, unknown>;
    return { content: [{ type: "text", text: JSON.stringify(overeno) }], structuredContent: overeno };
  } catch (e) {
    const c = bezpecnaChyba(e);
    if (c.kod === "interni") process.stderr.write(`[dpp] interní chyba v ${jmeno}: ${e instanceof Error ? e.name : typeof e}\n`);
    return chybaVysledek(c.kod, c.zprava);
  }
}

export function vytvoritServer(ctx: Kontext): Server {
  const server = new Server({ name: "dpp", version: VERZE }, { capabilities: { tools: {} } });
  const nastroje = seznamNastroju();
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: nastroje }));
  server.setRequestHandler(CallToolRequestSchema, async (req) => zavolatNastroj(ctx, req.params.name, req.params.arguments));
  return server;
}

export async function main(): Promise<void> {
  let ctx: Kontext;
  try {
    const cfg = loadConfig();
    ctx = vytvoritKontext(cfg);
    process.stderr.write(`[dpp] prostředí ${cfg.prostredi}, klíč Golemio ${cfg.golemioKey ? "nastaven" : "chybí"}, data ${cfg.dataDir}\n`);
  } catch (e) {
    process.stderr.write(`[dpp] start selhal: ${bezpecnaChyba(e).zprava}\n`);
    process.exit(1);
  }
  await vytvoritServer(ctx).connect(new StdioServerTransport());
}

if (require.main === module) {
  void main();
}

import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

/**
 * Lokální testovací HTTP server na 127.0.0.1: přehrává nahrané ukázky z tests/fixtures a umí
 * simulovat chyby (pomalá odpověď, příliš velká odpověď, přesměrování, 429, 401). Zaznamenává dotazy.
 */

export type Obsluha = (req: IncomingMessage, res: ServerResponse) => void;

export interface Zaznam {
  cesta: string;
  query: string;
  hlavicky: IncomingMessage["headers"];
}

export const FIXTURES = join(__dirname, "..", "fixtures");

export function fixture(cesta: string): Buffer {
  return readFileSync(join(FIXTURES, cesta));
}

export function json(data: unknown, status = 200, hlavicky: Record<string, string> = {}): Obsluha {
  return (_req, res) => {
    res.writeHead(status, { "content-type": "application/json", ...hlavicky });
    res.end(typeof data === "string" || Buffer.isBuffer(data) ? data : JSON.stringify(data));
  };
}

export function soubor(cesta: string, typ: string, hlavicky: Record<string, string> = {}): Obsluha {
  return (_req, res) => {
    res.writeHead(200, { "content-type": typ, ...hlavicky });
    res.end(fixture(cesta));
  };
}

export class ReplayServer {
  readonly zaznamy: Zaznam[] = [];
  private readonly trasy = new Map<string, Obsluha>();
  private server: Server | null = null;
  port = 0;

  nastavit(cesta: string, obsluha: Obsluha): this {
    this.trasy.set(cesta, obsluha);
    return this;
  }

  get base(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  async start(): Promise<void> {
    this.server = createServer((req, res) => {
      const u = new URL(req.url ?? "/", "http://127.0.0.1");
      this.zaznamy.push({ cesta: u.pathname, query: u.search, hlavicky: req.headers });
      const o = this.trasy.get(u.pathname);
      if (!o) {
        res.writeHead(404, { "content-type": "application/json" });
        res.end('{"error":"not found"}');
        return;
      }
      o(req, res);
    });
    await new Promise<void>((r) => this.server!.listen(0, "127.0.0.1", r));
    this.port = (this.server!.address() as AddressInfo).port;
  }

  async stop(): Promise<void> {
    if (!this.server) return;
    this.server.closeAllConnections();
    await new Promise<void>((r) => this.server!.close(() => r()));
    this.server = null;
  }
}

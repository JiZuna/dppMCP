import { DppError } from "../../src/errors";
import { TtlCache } from "../../src/http/cache";
import { HttpClient, retryAfterMs } from "../../src/http/fetcher";
import { RateLimiter, type Hodiny } from "../../src/http/rateLimiter";
import { ReplayServer } from "../helpers/replayServer";
import { TESTOVACI_KLIC } from "../helpers/kontext";

const server = new ReplayServer();

beforeAll(async () => {
  server
    .nastavit("/ok", (_q, r) => r.end("ahoj"))
    .nastavit("/pomalu", (_q, r) => {
      setTimeout(() => r.end("pozde"), 2000).unref();
    })
    .nastavit("/pomale-telo", (_q, r) => {
      r.writeHead(200);
      r.write("zacatek");
      setTimeout(() => r.end("konec"), 2000).unref();
    })
    .nastavit("/velke-delka", (_q, r) => {
      r.writeHead(200, { "content-length": "2000" });
      r.end("x".repeat(2000));
    })
    .nastavit("/velke-proud", (_q, r) => {
      // bez content-length (chunked): limit se musí hlídat při čtení
      r.writeHead(200);
      for (let i = 0; i < 20; i++) r.write("y".repeat(100));
      r.end();
    })
    .nastavit("/presmerovani-cizi", (_q, r) => {
      r.writeHead(302, { location: "https://evil.example/x" });
      r.end();
    })
    .nastavit("/presmerovani-stejne", (_q, r) => {
      r.writeHead(301, { location: "/ok" });
      r.end();
    })
    .nastavit("/429", (_q, r) => {
      r.writeHead(429, { "retry-after": "30" });
      r.end("Too many");
    })
    .nastavit("/401", (_q, r) => {
      r.writeHead(401, { "content-type": "application/json" });
      r.end(`{"error":"invalid token ${TESTOVACI_KLIC}"}`); // server vrací klíč v textu: nesmí projít do chyby
    })
    .nastavit("/500", (_q, r) => {
      r.writeHead(500);
      r.end("Internal: SECRET STACK TRACE");
    })
    .nastavit("/etag", (q, r) => {
      if (q.headers["if-none-match"] === '"v1"') {
        r.writeHead(304);
        r.end();
        return;
      }
      r.writeHead(200, { etag: '"v1"' });
      r.end("data");
    });
  await server.start();
});
afterAll(() => server.stop());

function klient(maxBytes = 1000, timeoutMs = 500, omezovac?: RateLimiter): HttpClient {
  return new HttpClient({
    povoleneDomeny: new Set(["127.0.0.1"]),
    povolitLokalniHttp: true,
    timeoutMs,
    maxBytes,
    omezovac: omezovac ? () => omezovac : undefined,
  });
}

async function chyba(p: Promise<unknown>): Promise<DppError> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(DppError);
    return e as DppError;
  }
  throw new Error("čekala se chyba");
}

describe("HttpClient", () => {
  test("běžná odpověď", async () => {
    const r = await klient().get(`${server.base}/ok`);
    expect(r.telo.toString()).toBe("ahoj");
  });

  test("doména mimo seznam", async () => {
    const e = await chyba(klient().get("https://evil.example/x"));
    expect(e.kod).toBe("domena");
  });

  test("http:// mimo 127.0.0.1 odmítnuto i pro povolenou doménu", async () => {
    const c = new HttpClient({ povoleneDomeny: new Set(["pid.cz"]), timeoutMs: 500, maxBytes: 1000 });
    expect((await chyba(c.get("http://pid.cz/feed/"))).kod).toBe("domena");
  });

  test("podobná doména neprojde (přesná shoda hostu)", async () => {
    const c = new HttpClient({ povoleneDomeny: new Set(["pid.cz"]), timeoutMs: 500, maxBytes: 1000 });
    expect((await chyba(c.get("https://pid.cz.evil.example/x"))).kod).toBe("domena");
    expect((await chyba(c.get("https://evilpid.cz/x"))).kod).toBe("domena");
  });

  test("přihlašovací údaje v adrese odmítnuty", async () => {
    const e = await chyba(klient().get(`http://user:pw@127.0.0.1:${server.port}/ok`));
    expect(e.kod).toBe("domena");
  });

  test("přesměrování na cizí doménu odmítnuto", async () => {
    const e = await chyba(klient().get(`${server.base}/presmerovani-cizi`));
    expect(e.kod).toBe("presmerovani");
    expect(e.message).not.toContain("evil");
  });

  test("přesměrování i na stejnou doménu odmítnuto (žádné sledování)", async () => {
    expect((await chyba(klient().get(`${server.base}/presmerovani-stejne`))).kod).toBe("presmerovani");
  });

  test("časový limit na odpověď", async () => {
    expect((await chyba(klient(1000, 300).get(`${server.base}/pomalu`))).kod).toBe("timeout");
  });

  test("časový limit platí i na čtení těla", async () => {
    expect((await chyba(klient(1000, 300).get(`${server.base}/pomale-telo`))).kod).toBe("timeout");
  });

  test("příliš velká odpověď podle content-length", async () => {
    expect((await chyba(klient(1000).get(`${server.base}/velke-delka`))).kod).toBe("prilis_velke");
  });

  test("příliš velká odpověď bez content-length (proud)", async () => {
    expect((await chyba(klient(1000).get(`${server.base}/velke-proud`))).kod).toBe("prilis_velke");
  });

  test("401: chyba neobsahuje text odpovědi ani klíč", async () => {
    const e = await chyba(klient().get(`${server.base}/401`, { hlavicky: { "X-Access-Token": TESTOVACI_KLIC } }));
    expect(e.kod).toBe("neplatny_klic");
    expect(e.message).not.toContain(TESTOVACI_KLIC);
    expect(e.message).not.toContain("invalid token");
  });

  test("500: chyba neobsahuje text odpovědi", async () => {
    const e = await chyba(klient().get(`${server.base}/500`));
    expect(e.kod).toBe("http");
    expect(e.message).not.toContain("SECRET");
  });

  test("chyba neobsahuje parametry adresy", async () => {
    const e = await chyba(klient().get(`${server.base}/500?token=${TESTOVACI_KLIC}`));
    expect(e.message).not.toContain(TESTOVACI_KLIC);
  });

  test("nedostupný server = chyba sit", async () => {
    expect((await chyba(klient().get("http://127.0.0.1:1/x"))).kod).toBe("sit");
  });

  test("429 zablokuje omezovač podle Retry-After", async () => {
    const om = new RateLimiter(10, 8000);
    const c = klient(1000, 500, om);
    expect((await chyba(c.get(`${server.base}/429`))).kod).toBe("limit_dotazu");
    // další dotaz by čekal 30 s > časový limit: hned chyba, žádné opakování
    expect((await chyba(c.get(`${server.base}/ok`))).kod).toBe("limit_dotazu");
  });

  test("podmíněný dotaz: 304", async () => {
    const r = await klient().get(`${server.base}/etag`, { etag: '"v1"' });
    expect(r.nezmeneno).toBe(true);
  });

  test("User-Agent bez osobních údajů", async () => {
    await klient().get(`${server.base}/ok`);
    expect(server.zaznamy.at(-1)?.hlavicky["user-agent"]).toBe("dpp-mcp/0.1.0");
  });
});

test("retryAfterMs: sekundy, datum, meze", () => {
  expect(retryAfterMs("30")).toBe(30000);
  expect(retryAfterMs(null)).toBe(8000);
  expect(retryAfterMs("0")).toBe(1000);
  expect(retryAfterMs("99999")).toBe(300000);
  expect(retryAfterMs(new Date(10_000).toUTCString(), 0)).toBe(10000);
  expect(retryAfterMs("nesmysl")).toBe(8000);
});

describe("RateLimiter", () => {
  function hodiny(): Hodiny & { t: number } {
    const h = { t: 0, now: () => h.t, sleep: async (ms: number) => void (h.t += ms) };
    return h;
  }

  test("nejvýš N dotazů za okno, další čeká", async () => {
    const h = hodiny();
    const om = new RateLimiter(2, 8000, h);
    await om.ziskat(60000);
    await om.ziskat(60000);
    expect(h.t).toBe(0);
    await om.ziskat(60000);
    expect(h.t).toBe(8000);
  });

  test("čekání delší než limit = chyba", async () => {
    const h = hodiny();
    const om = new RateLimiter(1, 8000, h);
    await om.ziskat(1000);
    await expect(om.ziskat(1000)).rejects.toMatchObject({ kod: "limit_dotazu" });
  });
});

describe("TtlCache", () => {
  test("platnost a souběžné dotazy sdílejí jedno načtení", async () => {
    let t = 0;
    const c = new TtlCache(10, () => t);
    let volani = 0;
    const nacist = async () => ++volani;
    const [a, b] = await Promise.all([c.ziskat("k", 1000, nacist), c.ziskat("k", 1000, nacist)]);
    expect([a, b, volani]).toEqual([1, 1, 1]);
    t = 999;
    expect(await c.ziskat("k", 1000, nacist)).toBe(1);
    t = 1001;
    expect(await c.ziskat("k", 1000, nacist)).toBe(2);
  });

  test("chyba se neukládá", async () => {
    const c = new TtlCache();
    await expect(c.ziskat("k", 1000, async () => Promise.reject(new Error("x")))).rejects.toThrow("x");
    expect(await c.ziskat("k", 1000, async () => 5)).toBe(5);
  });

  test("limit počtu položek", async () => {
    const c = new TtlCache(2);
    await c.ziskat("a", 1e6, async () => 1);
    await c.ziskat("b", 1e6, async () => 2);
    await c.ziskat("c", 1e6, async () => 3);
    let znovu = false;
    await c.ziskat("a", 1e6, async () => ((znovu = true), 1));
    expect(znovu).toBe(true);
  });
});

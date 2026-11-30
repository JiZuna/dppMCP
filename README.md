# dpp-mcp

MCP server (stdio) pro **Pražskou integrovanou dopravu**: vyhledání zastávek, živé odjezdy, mimořádnosti a výluky, polohy vozidel. Vyhledání spojení (`plan_journey`) přibude v další verzi.

Je to obyčejný MCP server bez vlastních oprávnění, identit a pravidel. Všechny nástroje jen čtou. Řízení přístupu patří do MCP klienta nebo brány.

Data: [Golemio API](https://api.golemio.cz/pid/docs/openapi/) (Operátor ICT) a [otevřená data PID](https://pid.cz/o-systemu/opendata/) (ROPID).

## Nástroje

| Nástroj | Co dělá | Vrací volný text od cizích lidí |
|---|---|---|
| `search_stops(query, limit?)` | Zastávky podle názvu, toleruje chybějící diakritiku. Vrací GTFS id nástupišť, linky, pásma a polohu. | ne (názvy z číselníku ROPID) |
| `get_departures(stop, lines?, limit?, minutes_after?)` | Živé odjezdy včetně zpoždění a zrušených spojů. `stop` je název nebo GTFS id. | **ne.** Informační texty z tabulí se zahodí, zůstane jen příznak `ma_infotexty` |
| `get_disruptions(lines?, stops?, kind?, limit?)` | Mimořádnosti, výluky a infotexty. `kind`: `current`, `planned` (do 14 dní), `all`. | **ano**: `nadpis` (≤ 200 znaků) a `text` (≤ 500 znaků) od dopravce |
| `get_vehicle_positions(line, near_stop?, limit?)` | Polohy vozidel linky, zpoždění, poslední a další zastávka. S `near_stop` seřazené podle vzdálenosti. | ne |

Anotace: všechny nástroje `readOnlyHint: true`, `destructiveHint: false`, `openWorldHint: true`. Výstupy mají `outputSchema` a vracejí `structuredContent`.

### Mimořádnosti: co je strukturované

| Zdroj | Linky | Zastávky | Klíč |
|---|---|---|---|
| Golemio JIS (`/v1/jis/events/custom-format`), hlavní zdroj | ano | ne | ano |
| Golemio infotexty (`/v3/pid/infotexts`) | ne | ano | ano |
| GTFS-RT alerts (`/v2/vehiclepositions/gtfsrt/alerts.pb`), záloha | ano | ne | ne |
| RSS PID (`pid.cz/feed/rss-mimoradnosti/`, `rss-vyluky/`), záloha | ano | ne | ne |

Filtr `stops` proto hledá dvojí shodu:
- přímou (infotext uvádí zastávku): `shoda: "zastavka"`;
- přes linky, které zastávkou projíždějí: `shoda: "linka"`.

Záložní zdroje se použijí, když chybí klíč nebo JIS neodpovídá. Výstup to označí `zalozni_rezim: true`.

## Instalace

Potřebuje Node.js 26 (`engines` je `>=26.13.1 <27`).

```
npm install
npm run build
```

### Klíč Golemio

Klíč je zdarma, registrace je na [api.golemio.cz/api-keys](https://api.golemio.cz/api-keys) (produkce). Testovací prostředí `rabin.golemio.cz` má **vlastní** registraci na [rabin.golemio.cz/api-keys](https://rabin.golemio.cz/api-keys), produkční klíč tam neplatí.

Bez klíče funguje `search_stops` a `get_disruptions` v záložním režimu.

## Konfigurace

**Tajemství jen v proměnných prostředí:**

| Proměnná | Význam |
|---|---|
| `GOLEMIO_API_KEY` | klíč pro produkci (`api.golemio.cz`) |
| `GOLEMIO_API_KEY_TEST` | klíč pro testovací prostředí (`rabin.golemio.cz`) |
| `DPP_ENV` | `production` (výchozí) nebo `test`. `npm run dev` a testy používají `test` |
| `DPP_CONFIG` | jiná cesta ke konfiguraci (výchozí `config/dpp.json`) |
| `DPP_DATA_DIR` | složka pro stažená data. Výchozí `%LOCALAPPDATA%\dppMCP`, `~/Library/Caches/dppMCP` nebo `~/.cache/dppMCP` |

V režimu `test` se použije jen `GOLEMIO_API_KEY_TEST` a jen host `rabin.golemio.cz`, v produkci naopak. Klíč jde jen v hlavičce `X-Access-Token`. Nikdy se neobjeví v adrese, logu, chybě ani výstupu.

**Netajné nastavení je v [config/dpp.json](config/dpp.json):** adresy zdrojů, časové limity, limity velikosti, platnost cache, délka textů.

- Adresy smí mířit jen na domény napevno v kódu: `api.golemio.cz`, `rabin.golemio.cz`, `pid.cz`, `data.pid.cz`.
- Jen přes https a bez parametrů. Jinak se server nespustí.
- Neznámý klíč v souboru je chyba, aby se překlep neztratil.

### Ukázka pro MCP klienta

```json
{
  "mcpServers": {
    "dpp": {
      "command": "node",
      "args": ["--use-system-ca", "C:\\cesta\\k\\dppMCP\\dist\\server.js"],
      "env": { "GOLEMIO_API_KEY": "<klíč>" }
    }
  }
}
```

`--use-system-ca` použije úložiště certifikátů systému. Je potřeba, když antivirus (např. Avast) kontroluje HTTPS. Ověřování certifikátů zůstává zapnuté, nikdy ho nevypínej.

## Ochrany pro každého uživatele

- **Domény:** jen povolené domény, jen https, žádné přesměrování (ani na stejnou doménu).
- **Limity spojení:** časový limit na celý dotaz včetně těla. Limit velikosti odpovědi: 5 MB, seznam zastávek 40 MB.
- **Ohleduplnost k API:**
  - nejvýš 10 dotazů za 8 s na Golemio (polovina limitu 20/8 s);
  - po 429 se respektuje `Retry-After`, bez opakovacích smyček.
- **Cache:** odjezdy 20 s, polohy 10 s, mimořádnosti 60 s. Seznam zastávek denně, přes ETag s kopií na disku.
- **Volný text:**
  - zbaví se HTML a řídicích znaků a zkrátí se;
  - odkazy jen na `https://pid.cz`;
  - nikdy se nedostane do popisu nástroje ani do chybové hlášky.
- **Chybové hlášky:** jen host a stavový kód, nikdy text odpovědi serveru.
- **Výstup:** logy jen na stderr. RSS s DOCTYPE a externí entitou (XXE) se odmítne.

## Vývoj a testy

```
npm run dev                # server v testovacím prostředí (klíč GOLEMIO_API_KEY_TEST z .env)
npm run typecheck
npm test                   # jednotkové testy (Jest), bez sítě: lokální server přehrává tests/fixtures
npm run test:integration   # proti testovacímu prostředí rabin.golemio.cz, nikdy proti produkci
npm run smoke:live -- --ano-produkce   # ručně: 5 dotazů na produkci (GOLEMIO_API_KEY)
npm run record:fixtures    # nové ukázky z testovacího prostředí
```

Integrační testy povolí jen `rabin.golemio.cz`. Seznam zastávek berou z ukázky, protože `data.pid.cz` testovací prostředí nemá. Bez `GOLEMIO_API_KEY_TEST` se testy s klíčem přeskočí. Data testovacího prostředí se mění a obsahují testovací záznamy, proto testy ověřují schéma a vlastnosti, ne konkrétní hodnoty.

## Omezení

- `plan_journey` zatím není (další verze: vlastní výpočet RAPTOR nad GTFS PID).
- Žádný zdroj mimořádností neuvádí dotčené zastávky strukturovaně (jen infotexty). Shoda podle zastávky je proto hlavně přes linky.
- Testovací prostředí Golemia je vývojová instance: realistická data a k tomu testovací záznamy.

## Licence

Kód: [MIT](LICENSE).

Data:
- © ROPID, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/): GTFS, seznam zastávek, RSS;
- Golemio (Operátor ICT), otevřená data.

Při zobrazení dat uveď zdroj „ROPID / Golemio“.

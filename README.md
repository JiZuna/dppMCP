# dpp-mcp

MCP server (stdio) pro **Pražskou integrovanou dopravu**: vyhledání zastávek, živé odjezdy, mimořádnosti a výluky, polohy vozidel, sledování spoje, přestupy a vyhledání spojení (vlastní výpočet RAPTOR nad jízdním řádem GTFS PID, doplněný o živá data).

Je to obyčejný MCP server bez vlastních oprávnění, identit a pravidel. Všechny nástroje jen čtou. Řízení přístupu patří do MCP klienta nebo brány.

Data: [Golemio API](https://api.golemio.cz/pid/docs/openapi/) (Operátor ICT) a [otevřená data PID](https://pid.cz/o-systemu/opendata/) (ROPID).

## Nástroje

| Nástroj | Co dělá | Vrací volný text od cizích lidí |
|---|---|---|
| `search_stops(query, limit?)` | Zastávky podle názvu, toleruje chybějící diakritiku. Vrací GTFS id nástupišť, linky, pásma a polohu. | ne (názvy z číselníku ROPID) |
| `get_departures(stop, lines?, limit?, minutes_after?)` | Živé odjezdy včetně zpoždění a zrušených spojů. `stop` je název nebo GTFS id. | **ne.** Informační texty z tabulí se zahodí, zůstane jen příznak `ma_infotexty` |
| `get_disruptions(lines?, stops?, kind?, limit?)` | Mimořádnosti, výluky a infotexty. `kind`: `current`, `planned` (do 14 dní), `all`. | **ano**: `nadpis` (≤ 200 znaků) a `text` (≤ 500 znaků) od dopravce |
| `get_vehicle_positions(line, near_stop?, limit?)` | Polohy vozidel linky, zpoždění, poslední a další zastávka. S `near_stop` seřazené podle vzdálenosti. | ne |
| `get_trip(trip_id, stop?, include_passed?)` | Detail jednoho spoje: poloha vozu, zpoždění, zbývající zastávky s plánem a odhadem. Se `stop` vrátí v `hledana_zastavka` odhad příjezdu na tuto zastávku. `trip_id` z `get_departures`, `plan_journey` nebo `get_vehicle_positions`. | ne (zastávky a cíl z jízdního řádu) |
| `get_transfers(trip_id, stop, limit?)` | Přestupní tablo: navazující odjezdy, které jde z příjezdu jedoucího vozu na zastávku `stop` stihnout, s příznakem garantovaného přestupu. Tramvaje, autobusy, trolejbusy a vlaky, ne metro. | **ne.** Infotexty a texty náhradní dopravy se zahodí, zůstanou jen příznaky `ma_infotexty` a `nahradni_doprava` |
| `plan_journey(from, to, depart_at?, avoid_lines?, avoid_stops?, max_transfers?, max_results?)` | Spojení podle jízdního řádu, pro cesty kolem současnosti s živými daty: odhady, zrušené jízdy, ohrožené přestupy. Úseky jízda/pěšky s linkou, zastávkami, časy a `trip_id`. `avoid_lines` a `avoid_stops` vyloučí linky a zastávky, např. dotčené mimořádností. | ne (zastávky, linky a cíle spojů z jízdního řádu) |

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

Záložní zdroje se použijí, když chybí klíč nebo JIS neodpovídá. Výstup to označí `zalozni_rezim: true`, `chyby_zdroju` uvede kód chyby (např. `neplatny_klic`, `timeout`).

### Sledování spoje a živá data

| Zdroj | Co dává | Klíč | Použití |
|---|---|---|---|
| GTFS-RT trip updates (`/v2/vehiclepositions/gtfsrt/trip_updates.pb`, ~4 MB) | zpoždění na každém zastavení spoje, zrušené spoje, vynechané zastávky | ne | `get_trip`, `plan_journey` |
| detail spoje (`/v2/vehiclepositions/{trip_id}`) | aktuální poloha, poslední a příští zastávka, evidenční číslo vozu | ano | `get_trip`, `get_transfers` |
| přestupní tablo (`/v4/pid/transferboards`) | navazující odjezdy pro konkrétní vůz (vlak podle čísla vlaku a CIS) | ano | `get_transfers` |

- **Odhad = jízdní řád + zpoždění.** Zpoždění se podle pravidel GTFS-RT šíří po trase dál, dokud nepřijde další záznam. Zastavení před prvním záznamem odhad nemají (`null`).
- **Párování se spojem:** stejný `trip_id` jede každý den, proto se živá data přiřadí jen jízdě, jejíž začátek se od jízdního řádu liší nejvýš o 3 hodiny. Zastavení se párují podle `stop_id` v pořadí trasy, takže sedí i u okružních linek.
- **`get_trip` bez části zdrojů:** bez klíče nebo při výpadku vrátí, co jde (jízdní řád a GTFS-RT jsou bez klíče), a v `chyby_zdroju` uvede kód chyby.
- **`plan_journey`:** živá data jen pro odjezd od 2 h zpět do 3 h dopředu. Spojení se podle nich nepřepočítávají: zrušená jízda označí spojení `zruseno`, přestup s odhadem rezervy pod nulou je v `ohrozene_prestupy`. Chybějící zpoždění se bere jako jízda podle plánu.

### Vyhledání spojení

Vlastní implementace algoritmu RAPTOR (Delling, Pajor, Werneck 2012) nad GTFS PID. Žádná externí služba ani knihovna.

- **Data:**
  - `https://data.pid.cz/PID_GTFS.zip` (~47 MB) se stahuje podmíněně (ETag), nejvýš jednou za `gtfs.kontrola_h`;
  - jízdní řád dne se sestaví a uloží do `DPP_DATA_DIR/gtfs`;
  - v produkci se dnešek připraví na pozadí hned po startu (`gtfs.pripravit_pri_startu`);
  - když stažení selže, použije se uložená verze.
- **Kalendář:** `calendar.txt` a `calendar_dates.txt` (svátky jsou v datech PID). Noční spoje předchozího dne s časy přes 24:00 se počítají.
- **Přestupy:**
  - na stejné zastávce `gtfs.min_prestup_s` (výchozí 60 s) nebo čas z `transfers.txt`;
  - pěšky mezi zastávkami do `gtfs.pesky_okruh_m` (400 m), v rámci uzlu do `gtfs.pesky_uzel_m` (800 m);
  - doba chůze = vzdálenost × `oklika` ÷ `rychlost_chuze_kmh` + `prirazka_pesky_s` (120 s: schody, eskalátory, orientace).
- **Výsledek:**
  - Pareto množina (příjezd × počet přestupů) z několika časů odjezdu v okně 90 minut;
  - dominovaná spojení se vyřadí, řazení podle odjezdu.
- **Vyloučení:**
  - `avoid_lines` přijímá označení (`B`, `21`) i GTFS `route_id` (`L992`);
  - na vyloučené zastávce nejde nastoupit, vystoupit ani na ni dojít pěšky;
  - výchozí a cílovou zastávku vyloučit nejde.

Měření nad celým PID (Windows PC, 1. 12. 2026, `npm run measure:raptor`):

| | Výsledek |
|---|---|
| Sestavení dne | 2,1 s |
| Špička paměti při sestavení | ~280 MB RSS |
| Uložený den | 16 MB, načtení z disku 6 ms |
| Dotaz | průměr 3,6 ms |
| Jedno volání `plan_journey` (více časů odjezdu) | ~50 ms |

Rozsah dne: 18 491 zastávek, 56 254 spojů, 66 488 pěších přesunů.

**Ověření správnosti** (`npm run verify:raptor`): na 500 náhodných dotazech nad celým PID se router shoduje s naivním referenčním výpočtem (stejný model, bez optimalizací). Každé nalezené spojení je zkontrolované, že ho jde projet.

Porovnání s knihovnou [minotor](https://github.com/aubryio/minotor) (`npm run compare:minotor`, jen devDependency):
- s co nejbližšími parametry přestupů: shoda příjezdu ±1 min v 89 %;
- zbytek tvoří rozdílné modely přestupů, které nejdou nastavit stejně.

## Instalace

Potřebuje Node.js 26 (`engines` je `>=26.13.1 <27`).

```
npm install
npm run build
```

### Klíč Golemio

Klíč je zdarma, registrace je na [api.golemio.cz/api-keys](https://api.golemio.cz/api-keys) (produkce). Testovací prostředí `rabin.golemio.cz` má **vlastní** registraci na [rabin.golemio.cz/api-keys](https://rabin.golemio.cz/api-keys), produkční klíč tam neplatí.

Bez klíče funguje `search_stops`, `get_disruptions` v záložním režimu, `plan_journey` (i s živými daty z GTFS-RT) a `get_trip` bez polohy vozu.

## Konfigurace

**Tajemství jen v proměnných prostředí:**

| Proměnná | Význam |
|---|---|
| `GOLEMIO_API_KEY` | klíč pro produkci (`api.golemio.cz`) |
| `GOLEMIO_API_KEY_TEST` | klíč pro testovací prostředí (`rabin.golemio.cz`) |
| `DPP_ENV` | `production` (výchozí) nebo `test`. `npm run dev` a testy používají `test` |
| `DPP_CONFIG` | jiná cesta ke konfiguraci (výchozí `config/dpp.json`) |
| `DPP_DATA_DIR` | složka pro stažená data (seznam zastávek, GTFS, připravené dny, ~100 MB). Výchozí `%LOCALAPPDATA%\dppMCP`, `~/Library/Caches/dppMCP` nebo `~/.cache/dppMCP` |

V režimu `test` se použije jen `GOLEMIO_API_KEY_TEST` a jen host `rabin.golemio.cz`, v produkci naopak. Klíč jde jen v hlavičce `X-Access-Token`. Nikdy se neobjeví v adrese, logu, chybě ani výstupu.

**Netajné nastavení je v [config/dpp.json](config/dpp.json):** adresy zdrojů, časové limity, limity velikosti, platnost cache, délka textů a parametry vyhledání spojení (sekce `gtfs`).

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
- **Limity spojení:** časový limit na celý dotaz včetně těla. Limit velikosti odpovědi: 5 MB, GTFS-RT trip updates 20 MB, seznam zastávek 40 MB, GTFS 150 MB (stahuje se proudově do souboru).
- **GTFS zip:** vlastní čtení zipu kontroluje skutečnou velikost rozbalených dat proti adresáři (ochrana proti zip bombě), šifrované a zip64 soubory odmítne.
- **Ohleduplnost k API:**
  - nejvýš 10 dotazů za 8 s na Golemio (polovina limitu 20/8 s);
  - po 429 se respektuje `Retry-After`, bez opakovacích smyček.
- **Cache:** odjezdy a přestupní tablo 20 s, polohy a detail spoje 10 s, GTFS-RT trip updates 30 s, mimořádnosti 60 s. Seznam zastávek denně, přes ETag s kopií na disku.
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
npm run smoke:live -- --ano-produkce   # ručně: 9 dotazů na produkci (GOLEMIO_API_KEY), stáhne i GTFS
npm run record:fixtures    # nové ukázky z testovacího prostředí (-- --spoje: jen detail spoje a přestupní tablo)
npm run build:gtfs-slice -- <PID_GTFS.zip>          # výřez GTFS pro testy
npm run measure:raptor -- <PID_GTFS.zip> [YYYYMMDD] # čas a paměť nad celým PID
npm run verify:raptor -- <PID_GTFS.zip> [YYYYMMDD] [počet]   # shoda s referenčním výpočtem
npm run compare:minotor -- <PID_GTFS.zip> [YYYYMMDD] [počet] [--stejne]
```

Testy vyhledání spojení běží nad výřezem GTFS (`tests/fixtures/gtfs/pid-vyrez.zip`, linky B, 4, 5, 12, 15, 21, 130) a nad ručně psanými malými GTFS pro okrajové případy (zákaz nástupu, předjíždění, přestupní časy, výjimky v kalendáři).

Integrační testy povolí jen `rabin.golemio.cz`. Seznam zastávek berou z ukázky, protože `data.pid.cz` testovací prostředí nemá. Bez `GOLEMIO_API_KEY_TEST` se testy s klíčem přeskočí. Data testovacího prostředí se mění a obsahují testovací záznamy, proto testy ověřují schéma a vlastnosti, ne konkrétní hodnoty.

## Omezení

- **`plan_journey` hledá podle jízdního řádu:** živá data (zpoždění, zrušení) jen doplní k nalezeným spojením, nepřepočítá je. Při `zruseno` nebo `ohrozene_prestupy` je potřeba hledat znovu (pozdější `depart_at`, `avoid_lines`). Mimořádnosti nezná: je potřeba je předat přes `avoid_lines` a `avoid_stops`.
- **`get_transfers` jen pro jedoucí spoj:** potřebuje evidenční číslo vozu (u vlaku číslo vlaku), které Golemio zná jen u sledovaného vozidla. Pro metro přestupní tablo Golemio nevede.
- **`get_trip` hledá spoj v dnešním jízdním řádu** (včetně nočních spojů předchozího dne). Bez jízdního řádu vrátí jen zastavení z živých dat, bez plánovaných časů.
- Plánované výluky jsou v denním GTFS PID obvykle už zapracované (náhradní spoje), ne vždy.
- Garantované návaznosti konkrétních spojů z `transfers.txt` (hlavně vlaky) se zatím nepoužívají, počítá se běžný čas na přestup.
- Pěší přesuny jsou vzdušnou čarou s koeficientem okliky, ne podle skutečné sítě chodníků.
- Data platí ~14 dní dopředu. Spojení na pozdější datum vrátí chybu `nenalezeno`.
- První `plan_journey` po startu (bez připravených dat) trvá jednotky až desítky sekund (stažení 47 MB a sestavení dne).
- Žádný zdroj mimořádností neuvádí dotčené zastávky strukturovaně (jen infotexty). Shoda podle zastávky je proto hlavně přes linky.
- Testovací prostředí Golemia je vývojová instance: realistická data a k tomu testovací záznamy.

## Licence

Kód: [MIT](LICENSE).

Data:
- © ROPID, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/): GTFS, seznam zastávek, RSS;
- Golemio (Operátor ICT), otevřená data.

Při zobrazení dat uveď zdroj „ROPID / Golemio“.

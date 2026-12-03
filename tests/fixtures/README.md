# Nahrané ukázky pro testy

| Soubor | Původ | Licence |
|---|---|---|
| `golemio/jis-events.json`, `infotexts.json`, `departures-radlicka.json`, `vehicles.json`, `alerts-rabin.pb` | Golemio, **testovací** prostředí `https://rabin.golemio.cz`, 30. 11. 2026, zkráceno | data Golemio (Operátor ICT) |
| `golemio/trip-detail.json`, `transferboards.json` | Golemio, **testovací** prostředí, 3. 12. 2026 (`npm run record:fixtures -- --spoje`): detail jedoucí tramvaje 9 a přestupní tablo na její příští zastávce. Testy si detail upraví na spoj z výřezu GTFS | data Golemio (Operátor ICT) |
| `golemio/alerts-produkce.pb` | veřejný GTFS-RT feed `https://api.golemio.cz/v2/vehiclepositions/gtfsrt/alerts.pb` (bez klíče), 30. 11. 2026 | data Golemio (Operátor ICT) |
| `pid/stops.json` | výřez z `https://data.pid.cz/stops/json/stops.json` (12 názvů zastávek) | © ROPID, CC BY 4.0 |
| `gtfs/pid-vyrez.zip` | výřez z `https://data.pid.cz/PID_GTFS.zip` (platnost 30. 11.–13. 12. 2026): linky B, 4, 5, 12, 15, 21, 130, služby 30. 11.–6. 12., spoje s prvním odjezdem 14:00–26:00. Skript `npm run build:gtfs-slice -- <zip>` | © ROPID, CC BY 4.0 |
| `pid/rss-mimoradnosti.xml`, `pid/rss-vyluky.xml` | `https://pid.cz/feed/rss-mimoradnosti/`, `https://pid.cz/feed/rss-vyluky/` (výluky zkráceny na 8 položek) | © ROPID, CC BY 4.0 |

GTFS-RT trip updates se nenahrávají (celé PID ~4 MB): testy si je skládají přes `tests/helpers/gtfsrtZapis.ts` ke spojům z výřezu GTFS.

Data obsahují skutečné texty dopravce. Testovací prostředí obsahuje i testovací záznamy („E2E TEST …“).

Nové nahrání: `npm run record:fixtures` (Golemio test, klíč `GOLEMIO_API_KEY_TEST`) a
`npm run record:fixtures -- --pid-dir <složka>` (výřez z dříve stažených veřejných souborů PID).
Testy pracují s pevným časem 30. 11. 2026 21:00; po novém nahrání je potřeba upravit `TED` v `tests/helpers/kontext.ts`.

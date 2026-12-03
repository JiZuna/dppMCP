import { DppError } from "../errors.js";

/**
 * Minimální dekodér GTFS Realtime (protobuf) pro service alerts a trip updates. Čísla polí podle
 * https://gtfs.org/documentation/realtime/proto/ (gtfs-realtime.proto, Apache-2.0):
 *   FeedMessage: 1 header { 3 timestamp }, 2 entity
 *   FeedEntity: 1 id, 2 is_deleted, 3 trip_update, 5 alert
 *   Alert: 1 active_period, 5 informed_entity, 6 cause, 7 effect, 8 url, 10 header_text, 11 description_text, 14 severity_level
 *   TimeRange: 1 start, 2 end (uint64, unixové sekundy)
 *   EntitySelector: 1 agency_id, 2 route_id, 3 route_type, 5 stop_id
 *   TranslatedString: 1 translation { 1 text, 2 language }
 *   TripUpdate: 1 trip, 2 stop_time_update, 3 vehicle, 4 timestamp, 5 delay (int32)
 *   TripDescriptor: 1 trip_id, 2 start_time, 3 start_date, 4 schedule_relationship (3 = CANCELED)
 *   VehicleDescriptor: 1 id, 2 label
 *   StopTimeUpdate: 1 stop_sequence, 2 arrival, 3 departure, 4 stop_id, 5 schedule_relationship (1 = SKIPPED)
 *   StopTimeEvent: 1 delay (int32, sekundy), 2 time (int64, unixové sekundy)
 * Ostatní pole se přeskočí. Vadná data skončí chybou neplatna_odpoved, ne pádem.
 */

export interface GtfsRtAlert {
  id: string;
  obdobi: { start: number | null; end: number | null }[];
  routeIds: string[];
  stopIds: string[];
  pricina: number | null;
  efekt: number | null;
  zavaznost: number | null;
  url: string | null;
  nadpis: string | null;
  popis: string | null;
}

const MAX_DELKA = 20_000_000;
const dekoder = new TextDecoder("utf-8", { fatal: false });

class Ctecka {
  pos = 0;
  constructor(readonly buf: Uint8Array) {}

  get konec(): boolean {
    return this.pos >= this.buf.length;
  }

  varint(): number {
    let vysledek = 0;
    let nasobek = 1;
    for (let i = 0; i < 10; i++) {
      if (this.pos >= this.buf.length) throw chyba();
      const b = this.buf[this.pos++]!;
      vysledek += (b & 0x7f) * nasobek;
      if ((b & 0x80) === 0) return vysledek;
      nasobek *= 128;
    }
    throw chyba();
  }

  /**
   * int32: záporné hodnoty jsou v protobufu 10bajtový varint (64bitový doplněk), který by se v `number` zaokrouhlil.
   * Stačí dolních 32 bitů z prvních pěti bajtů.
   */
  int32(): number {
    let dolni = 0;
    for (let i = 0; i < 10; i++) {
      if (this.pos >= this.buf.length) throw chyba();
      const b = this.buf[this.pos++]!;
      if (i < 5) dolni |= (b & 0x7f) << (7 * i);
      if ((b & 0x80) === 0) return dolni | 0;
    }
    throw chyba();
  }

  bajty(): Uint8Array {
    const delka = this.varint();
    if (delka > this.buf.length - this.pos) throw chyba();
    const out = this.buf.subarray(this.pos, this.pos + delka);
    this.pos += delka;
    return out;
  }

  preskocit(typ: number): void {
    if (typ === 0) this.varint();
    else if (typ === 1) this.posun(8);
    else if (typ === 2) this.bajty();
    else if (typ === 5) this.posun(4);
    else throw chyba();
  }

  private posun(n: number): void {
    if (this.pos + n > this.buf.length) throw chyba();
    this.pos += n;
  }

  /** Projde zprávu a pro každé pole zavolá obsluhu; nepřečtené pole se přeskočí. */
  pole(obsluha: (cislo: number, typ: number) => boolean): void {
    while (!this.konec) {
      const klic = this.varint();
      const cislo = Math.floor(klic / 8);
      const typ = klic % 8;
      if (cislo === 0) throw chyba();
      if (!obsluha(cislo, typ)) this.preskocit(typ);
    }
  }
}

function chyba(): DppError {
  return new DppError("neplatna_odpoved", "GTFS-RT: vadná data protobuf.");
}

function text(b: Uint8Array): string {
  return dekoder.decode(b);
}

/** TranslatedString: přednostně čeština (nebo překlad bez jazyka), jinak první překlad. */
function prelozenoText(b: Uint8Array): string | null {
  const r = new Ctecka(b);
  let prvni: string | null = null;
  let cesky: string | null = null;
  r.pole((c, t) => {
    if (c !== 1 || t !== 2) return false;
    const tr = new Ctecka(r.bajty());
    let txt: string | null = null;
    let jazyk = "";
    tr.pole((c2, t2) => {
      if (c2 === 1 && t2 === 2) {
        txt = text(tr.bajty());
        return true;
      }
      if (c2 === 2 && t2 === 2) {
        jazyk = text(tr.bajty());
        return true;
      }
      return false;
    });
    if (txt !== null) {
      prvni ??= txt;
      if (jazyk === "cs" || jazyk === "cze" || jazyk === "") cesky ??= txt;
    }
    return true;
  });
  return cesky ?? prvni;
}

function obdobi(b: Uint8Array): { start: number | null; end: number | null } {
  const r = new Ctecka(b);
  let start: number | null = null;
  let end: number | null = null;
  r.pole((c, t) => {
    if (t !== 0) return false;
    if (c === 1) start = r.varint();
    else if (c === 2) end = r.varint();
    else return false;
    return true;
  });
  return { start, end };
}

function alert(b: Uint8Array, id: string): GtfsRtAlert {
  const a: GtfsRtAlert = { id, obdobi: [], routeIds: [], stopIds: [], pricina: null, efekt: null, zavaznost: null, url: null, nadpis: null, popis: null };
  const r = new Ctecka(b);
  r.pole((c, t) => {
    if (t === 2) {
      if (c === 1) a.obdobi.push(obdobi(r.bajty()));
      else if (c === 5) {
        const e = new Ctecka(r.bajty());
        e.pole((c2, t2) => {
          if (t2 !== 2) return false;
          if (c2 === 2) a.routeIds.push(text(e.bajty()));
          else if (c2 === 5) a.stopIds.push(text(e.bajty()));
          else return false;
          return true;
        });
      } else if (c === 8) a.url = prelozenoText(r.bajty());
      else if (c === 10) a.nadpis = prelozenoText(r.bajty());
      else if (c === 11) a.popis = prelozenoText(r.bajty());
      else return false;
      return true;
    }
    if (t === 0) {
      if (c === 6) a.pricina = r.varint();
      else if (c === 7) a.efekt = r.varint();
      else if (c === 14) a.zavaznost = r.varint();
      else return false;
      return true;
    }
    return false;
  });
  return a;
}

// --- Trip updates ---

export interface RtZastaveni {
  /** stop_sequence z GTFS (v PID 1, 2, 3 …) */
  poradi: number | null;
  stopId: string | null;
  /** Zpoždění příjezdu/odjezdu v sekundách (záporné = náskok). */
  prijezdZpozdeni: number | null;
  odjezdZpozdeni: number | null;
  /** Absolutní čas příjezdu/odjezdu v unixových sekundách, když ho zdroj místo zpoždění posílá. */
  prijezdCas: number | null;
  odjezdCas: number | null;
  preskoceno: boolean;
}

export interface GtfsRtSpoj {
  tripId: string;
  /** YYYYMMDD a HH:MM:SS (může přes 24:00) začátku spoje podle jízdního řádu */
  startDatum: string | null;
  startCas: string | null;
  zruseno: boolean;
  /** Označení vozidla (VehicleDescriptor.label), v PID evidenční číslo */
  vozidlo: string | null;
  /** Zpoždění celého spoje, když zdroj neposílá zastavení */
  zpozdeni: number | null;
  zastaveni: RtZastaveni[];
}

export interface TripUpdatesFeed {
  /** Čas vytvoření feedu, unixové sekundy */
  cas: number | null;
  spoje: GtfsRtSpoj[];
}

function udalost(b: Uint8Array): { zpozdeni: number | null; cas: number | null } {
  const r = new Ctecka(b);
  let zpozdeni: number | null = null;
  let cas: number | null = null;
  r.pole((c, t) => {
    if (t !== 0) return false;
    if (c === 1) zpozdeni = r.int32();
    else if (c === 2) cas = r.varint();
    else return false;
    return true;
  });
  return { zpozdeni, cas };
}

function zastaveni(b: Uint8Array): RtZastaveni {
  const z: RtZastaveni = { poradi: null, stopId: null, prijezdZpozdeni: null, odjezdZpozdeni: null, prijezdCas: null, odjezdCas: null, preskoceno: false };
  const r = new Ctecka(b);
  r.pole((c, t) => {
    if (t === 0 && c === 1) z.poradi = r.varint();
    else if (t === 0 && c === 5) z.preskoceno = r.varint() === 1;
    else if (t === 2 && c === 4) z.stopId = text(r.bajty());
    else if (t === 2 && (c === 2 || c === 3)) {
      const u = udalost(r.bajty());
      if (c === 2) {
        z.prijezdZpozdeni = u.zpozdeni;
        z.prijezdCas = u.cas;
      } else {
        z.odjezdZpozdeni = u.zpozdeni;
        z.odjezdCas = u.cas;
      }
    } else return false;
    return true;
  });
  return z;
}

function tripUpdate(b: Uint8Array): GtfsRtSpoj | null {
  const s: GtfsRtSpoj = { tripId: "", startDatum: null, startCas: null, zruseno: false, vozidlo: null, zpozdeni: null, zastaveni: [] };
  const r = new Ctecka(b);
  r.pole((c, t) => {
    if (t === 2 && c === 1) {
      const d = new Ctecka(r.bajty());
      d.pole((c2, t2) => {
        if (t2 === 2 && c2 === 1) s.tripId = text(d.bajty());
        else if (t2 === 2 && c2 === 2) s.startCas = text(d.bajty());
        else if (t2 === 2 && c2 === 3) s.startDatum = text(d.bajty());
        else if (t2 === 0 && c2 === 4) s.zruseno = d.varint() === 3;
        else return false;
        return true;
      });
    } else if (t === 2 && c === 2) s.zastaveni.push(zastaveni(r.bajty()));
    else if (t === 2 && c === 3) {
      const v = new Ctecka(r.bajty());
      v.pole((c2, t2) => {
        if (t2 !== 2 || c2 !== 2) return false;
        s.vozidlo = text(v.bajty()) || null;
        return true;
      });
    } else if (t === 0 && c === 5) s.zpozdeni = r.int32();
    else return false;
    return true;
  });
  return s.tripId ? s : null;
}

/** Trip updates (zpoždění po zastaveních, zrušené spoje). Položky bez trip_id se přeskočí. */
export function dekodovatTripUpdates(data: Uint8Array): TripUpdatesFeed {
  if (data.length > MAX_DELKA) throw chyba();
  const out: TripUpdatesFeed = { cas: null, spoje: [] };
  const r = new Ctecka(data);
  r.pole((c, t) => {
    if (c === 1 && t === 2) {
      const h = new Ctecka(r.bajty());
      h.pole((c2, t2) => {
        if (c2 !== 3 || t2 !== 0) return false;
        out.cas = h.varint();
        return true;
      });
      return true;
    }
    if (c !== 2 || t !== 2) return false;
    const e = new Ctecka(r.bajty());
    let smazano = false;
    let tu: Uint8Array | null = null;
    e.pole((c2, t2) => {
      if (c2 === 2 && t2 === 0) {
        smazano = e.varint() !== 0;
        return true;
      }
      if (c2 === 3 && t2 === 2) {
        tu = e.bajty();
        return true;
      }
      return false;
    });
    if (tu && !smazano) {
      const s = tripUpdate(tu);
      if (s) out.spoje.push(s);
    }
    return true;
  });
  return out;
}

export function dekodovatAlerts(data: Uint8Array): GtfsRtAlert[] {
  if (data.length > MAX_DELKA) throw chyba();
  const out: GtfsRtAlert[] = [];
  const r = new Ctecka(data);
  r.pole((c, t) => {
    if (c !== 2 || t !== 2) return false;
    const e = new Ctecka(r.bajty());
    let id = "";
    let smazano = false;
    let alertBajty: Uint8Array | null = null;
    e.pole((c2, t2) => {
      if (c2 === 1 && t2 === 2) {
        id = text(e.bajty());
        return true;
      }
      if (c2 === 2 && t2 === 0) {
        smazano = e.varint() !== 0;
        return true;
      }
      if (c2 === 5 && t2 === 2) {
        alertBajty = e.bajty();
        return true;
      }
      return false;
    });
    if (alertBajty && !smazano) out.push(alert(alertBajty, id));
    return true;
  });
  return out;
}

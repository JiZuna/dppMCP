/**
 * Zápis GTFS-RT trip updates (protobuf) pro testy: deterministická živá data ke spojům z výřezu GTFS.
 * Čísla polí stejná jako v src/sources/gtfsrt.ts.
 */

export interface ZapisZastaveni {
  poradi?: number;
  stopId?: string;
  /** zpoždění v sekundách (i záporné) */
  prijezd?: number;
  odjezd?: number;
  /** absolutní čas v unixových sekundách místo zpoždění */
  prijezdCas?: number;
  odjezdCas?: number;
  preskoceno?: boolean;
}

export interface ZapisSpoje {
  tripId: string;
  startDatum?: string;
  startCas?: string;
  zruseno?: boolean;
  vozidlo?: string;
  zpozdeni?: number;
  zastaveni?: ZapisZastaveni[];
  smazano?: boolean;
}

function varint(n: bigint): number[] {
  let v = n < 0n ? (1n << 64n) + n : n;
  const out: number[] = [];
  do {
    let b = Number(v & 0x7fn);
    v >>= 7n;
    if (v > 0n) b |= 0x80;
    out.push(b);
  } while (v > 0n);
  return out;
}

const klic = (cislo: number, typ: number) => varint(BigInt(cislo * 8 + typ));
const cislo = (c: number, v: number) => [...klic(c, 0), ...varint(BigInt(v))];
const zprava = (c: number, obsah: number[]) => [...klic(c, 2), ...varint(BigInt(obsah.length)), ...obsah];
const retezec = (c: number, s: string) => zprava(c, [...Buffer.from(s, "utf8")]);

function udalost(zpozdeni?: number, cas?: number): number[] {
  return [...(zpozdeni !== undefined ? cislo(1, zpozdeni) : []), ...(cas !== undefined ? cislo(2, cas) : [])];
}

function zastaveni(z: ZapisZastaveni): number[] {
  const out: number[] = [];
  if (z.poradi !== undefined) out.push(...cislo(1, z.poradi));
  if (z.prijezd !== undefined || z.prijezdCas !== undefined) out.push(...zprava(2, udalost(z.prijezd, z.prijezdCas)));
  if (z.odjezd !== undefined || z.odjezdCas !== undefined) out.push(...zprava(3, udalost(z.odjezd, z.odjezdCas)));
  if (z.stopId !== undefined) out.push(...retezec(4, z.stopId));
  if (z.preskoceno) out.push(...cislo(5, 1));
  return out;
}

function spoj(s: ZapisSpoje): number[] {
  const trip = [
    ...retezec(1, s.tripId),
    ...(s.startCas ? retezec(2, s.startCas) : []),
    ...(s.startDatum ? retezec(3, s.startDatum) : []),
    ...cislo(4, s.zruseno ? 3 : 0),
  ];
  const tu = [...zprava(1, trip)];
  for (const z of s.zastaveni ?? []) tu.push(...zprava(2, zastaveni(z)));
  if (s.vozidlo) tu.push(...zprava(3, [...retezec(1, `service-${s.vozidlo}`), ...retezec(2, s.vozidlo)]));
  if (s.zpozdeni !== undefined) tu.push(...cislo(5, s.zpozdeni));
  return tu;
}

export function tripUpdatesPb(spoje: ZapisSpoje[], casFeedu = 1_796_068_800): Buffer {
  const out = [...zprava(1, [...retezec(1, "2.0"), ...cislo(2, 0), ...cislo(3, casFeedu)])];
  spoje.forEach((s, i) => {
    const entita = [...retezec(1, `e${i}`), ...(s.smazano ? cislo(2, 1) : []), ...zprava(3, spoj(s))];
    out.push(...zprava(2, entita));
  });
  return Buffer.from(out);
}

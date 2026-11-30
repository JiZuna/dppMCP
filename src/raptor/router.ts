import { NELZE_NASTOUPIT, NELZE_VYSTOUPIT, type JizdniRad } from "./model.js";

/**
 * RAPTOR (Delling, Pajor, Werneck 2012): kola podle počtu jízd. V každém kole se projdou vzory tras
 * od označených zastávek a pak se udělá JEDEN pěší přesun ze zastávek dosažených jízdou.
 *
 * Model (stejný jako v referenčním výpočtu v testech):
 * - příjezd jízdou a příchod pěšky (nebo start) jsou dva různé záznamy,
 * - pěší přesun vychází jen z příjezdu jízdou (pěší přesuny se neřetězí),
 * - k nástupu je člověk připravený v čase min(příjezd jízdou + čas přestupu na zastávce, příchod pěšky).
 * Výsledek je Pareto množina (příjezd do cíle × počet jízd). Vyloučené linky se neprocházejí; na vyloučené
 * zastávce nejde nastoupit, vystoupit ani na ni dojít pěšky.
 */

const INF = 0x3fffffff;

export interface Dotaz {
  zdroje: number[];
  cile: number[];
  /** Čas odjezdu v sekundách od začátku dne jízdního řádu. */
  cas: number;
  maxJizd: number;
  vyloucitLinky?: ReadonlySet<number>;
  vyloucitZastavky?: ReadonlySet<number>;
}

export type Usek =
  | { typ: "jizda"; linka: number; spoj: number; z: number; do: number; odjezd: number; prijezd: number; zastavek: number }
  | { typ: "pesky"; z: number; do: number; doba: number };

export interface Spojeni {
  odjezd: number;
  prijezd: number;
  jizd: number;
  useky: Usek[];
}

/** Záznamy jednoho kola. */
interface Kolo {
  /** Příjezd jízdou a jeho zpětný odkaz (spoj, nástupní zastávka a pozice, výstupní pozice, zda nástup po pěším příchodu). */
  jPrij: Int32Array;
  jSpoj: Int32Array;
  jZ: Int32Array;
  jPozZ: Int32Array;
  jPozDo: Int32Array;
  jNastupPesky: Uint8Array;
  /** Příchod pěšky (v kole 0 i start) a odkud. Start má pOdkud = -1. */
  pPrij: Int32Array;
  pOdkud: Int32Array;
  pDoba: Int32Array;
}

export class Router {
  private readonly S: number;

  constructor(readonly jr: JizdniRad) {
    this.S = jr.zastId.length;
  }

  private noveKolo(): Kolo {
    const S = this.S;
    return {
      jPrij: new Int32Array(S).fill(INF),
      jSpoj: new Int32Array(S),
      jZ: new Int32Array(S),
      jPozZ: new Int32Array(S),
      jPozDo: new Int32Array(S),
      jNastupPesky: new Uint8Array(S),
      pPrij: new Int32Array(S).fill(INF),
      pOdkud: new Int32Array(S),
      pDoba: new Int32Array(S),
    };
  }

  hledat(d: Dotaz): Spojeni[] {
    const { jr, S } = this;
    const K = Math.max(1, d.maxJizd);
    const vylL = d.vyloucitLinky;
    const vylZ = d.vyloucitZastavky;
    const jeCil = new Uint8Array(S);
    for (const c of d.cile) jeCil[c] = 1;

    // Nejlepší dosud: příjezd jízdou (výchozí bod pěších přesunů) a čas připravenosti k nástupu.
    const nejJizda = new Int32Array(S).fill(INF);
    const nejPripraven = new Int32Array(S).fill(INF);
    let nejCil = INF;
    const oznacit = (seznam: number[], znacka: Uint8Array, s: number) => {
      if (!znacka[s]) {
        znacka[s] = 1;
        seznam.push(s);
      }
    };

    const kola: Kolo[] = [this.noveKolo()];
    const k0 = kola[0]!;
    let oznacene: number[] = [];
    let znacka = new Uint8Array(S);
    const pesky = (kolo: Kolo, z: number, cas: number) => {
      for (let f = jr.pesStart[z]!; f < jr.pesStart[z + 1]!; f++) {
        const n = jr.pesCil[f]!;
        const t = cas + jr.pesDoba[f]!;
        if (vylZ?.has(n) || t >= nejPripraven[n]! || t >= nejCil) continue;
        nejPripraven[n] = t;
        if (t < kolo.pPrij[n]!) {
          kolo.pPrij[n] = t;
          kolo.pOdkud[n] = z;
          kolo.pDoba[n] = jr.pesDoba[f]!;
        }
        if (jeCil[n]) nejCil = Math.min(nejCil, t);
        oznacit(oznacene, znacka, n);
      }
    };

    // Kolo 0: start a pěší přesuny ze startu.
    for (const z of d.zdroje) {
      k0.pPrij[z] = d.cas;
      k0.pOdkud[z] = -1;
      nejPripraven[z] = d.cas;
      if (jeCil[z]) nejCil = Math.min(nejCil, d.cas);
      oznacit(oznacene, znacka, z);
    }
    for (const z of [...oznacene]) pesky(k0, z, d.cas);

    const fronta = new Int32Array(jr.vzorLinka.length).fill(-1);
    const vFronte: number[] = [];
    for (let k = 1; k <= K && oznacene.length > 0; k++) {
      const kolo = this.noveKolo();
      kola.push(kolo);
      const pred = kola[k - 1]!;
      vFronte.length = 0;
      for (const s of oznacene) {
        for (let i = jr.zastVzorStart[s]!; i < jr.zastVzorStart[s + 1]!; i++) {
          const p = jr.zastVzor[i]!;
          const poz = jr.zastVzorPoz[i]!;
          if (fronta[p] === -1) {
            vFronte.push(p);
            fronta[p] = poz;
          } else if (poz < fronta[p]!) fronta[p] = poz;
        }
      }
      oznacene = [];
      znacka = new Uint8Array(S);
      const poJizde: number[] = [];

      for (const p of vFronte) {
        const od = fronta[p]!;
        fronta[p] = -1;
        if (vylL?.has(jr.vzorLinka[p]!)) continue;
        const zs = jr.vzorZastStart[p]!;
        const n = jr.vzorZastStart[p + 1]! - zs;
        const prvniSpoj = jr.vzorSpojStart[p]!;
        const konecSpoju = jr.vzorSpojStart[p + 1]!;
        let spoj = -1;
        let nastupZ = -1;
        let nastupPoz = -1;
        let nastupPesky = 0;
        for (let i = od; i < n; i++) {
          const s = jr.vzorZast[zs + i]!;
          const priz = jr.vzorPriznaky[zs + i]!;
          const zakazana = vylZ?.has(s) ?? false;
          // Výstup
          if (spoj >= 0 && !(priz & NELZE_VYSTOUPIT) && !zakazana) {
            const a = jr.prijezd[jr.spojCasStart[spoj]! + i]!;
            if (a < nejJizda[s]! && a < nejCil) {
              nejJizda[s] = a;
              if (a < kolo.jPrij[s]!) {
                kolo.jPrij[s] = a;
                kolo.jSpoj[s] = spoj;
                kolo.jZ[s] = nastupZ;
                kolo.jPozZ[s] = nastupPoz;
                kolo.jPozDo[s] = i;
                kolo.jNastupPesky[s] = nastupPesky;
              }
              if (jeCil[s]) nejCil = Math.min(nejCil, a);
              poJizde.push(s);
              const pripraven = a + jr.zastZmena[s]!;
              if (pripraven < nejPripraven[s]!) {
                nejPripraven[s] = pripraven;
                oznacit(oznacene, znacka, s);
              }
            }
          }
          // Nástup (nebo přestup na dřívější spoj téhož vzoru)
          if (priz & NELZE_NASTOUPIT || zakazana) continue;
          const pj = pred.jPrij[s]! < INF ? pred.jPrij[s]! + jr.zastZmena[s]! : INF;
          const pp = pred.pPrij[s]!;
          const pripraven = Math.min(pj, pp);
          if (pripraven >= INF) continue;
          if (spoj >= 0 && pripraven > jr.odjezd[jr.spojCasStart[spoj]! + i]!) continue;
          let lo = prvniSpoj;
          let hi = spoj >= 0 ? spoj : konecSpoju;
          while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (jr.odjezd[jr.spojCasStart[mid]! + i]! >= pripraven) hi = mid;
            else lo = mid + 1;
          }
          if (lo < konecSpoju && lo !== spoj && jr.odjezd[jr.spojCasStart[lo]! + i]! >= pripraven) {
            spoj = lo;
            nastupZ = s;
            nastupPoz = i;
            nastupPesky = pp <= pj ? 1 : 0;
          }
        }
      }

      // Jeden pěší přesun z příjezdů jízdou v tomto kole.
      for (const s of poJizde) if (kolo.jPrij[s] === nejJizda[s]) pesky(kolo, s, kolo.jPrij[s]!);
    }

    const vysledky: Spojeni[] = [];
    let predchozi = INF;
    for (let k = 1; k < kola.length; k++) {
      let cil = -1;
      let cas = INF;
      let pesCil = false;
      for (const c of d.cile) {
        const kolo = kola[k]!;
        if (kolo.jPrij[c]! < cas) {
          cas = kolo.jPrij[c]!;
          cil = c;
          pesCil = false;
        }
        if (kolo.pPrij[c]! < cas) {
          cas = kolo.pPrij[c]!;
          cil = c;
          pesCil = true;
        }
      }
      if (cil < 0 || cas >= predchozi) continue;
      predchozi = cas;
      vysledky.push(this.rekonstruovat(kola, k, cil, pesCil, d.cas, cas));
    }
    return vysledky;
  }

  private rekonstruovat(kola: Kolo[], k0: number, cil: number, pesCil: boolean, casDotazu: number, prijezd: number): Spojeni {
    const { jr } = this;
    const useky: Usek[] = [];
    let k = k0;
    let s = cil;
    let pesky = pesCil;
    for (let krok = 0; krok < 3 * (k0 + 2); krok++) {
      const kolo = kola[k]!;
      if (pesky) {
        const odkud = kolo.pOdkud[s]!;
        if (odkud < 0) break; // start
        useky.push({ typ: "pesky", z: odkud, do: s, doba: kolo.pDoba[s]! });
        s = odkud;
        pesky = false; // pěší přesun vychází vždy z příjezdu jízdou (v kole 0 ze startu)
        if (k === 0) break;
        continue;
      }
      if (k === 0) break;
      const spoj = kolo.jSpoj[s]!;
      const z = kolo.jZ[s]!;
      const pozZ = kolo.jPozZ[s]!;
      const pozDo = kolo.jPozDo[s]!;
      const zakl = jr.spojCasStart[spoj]!;
      useky.push({
        typ: "jizda",
        linka: jr.vzorLinka[this.vzorSpoje(spoj)]!,
        spoj,
        z,
        do: s,
        odjezd: jr.odjezd[zakl + pozZ]!,
        prijezd: jr.prijezd[zakl + pozDo]!,
        zastavek: pozDo - pozZ,
      });
      pesky = kolo.jNastupPesky[s] === 1;
      s = z;
      k--;
    }
    useky.reverse();
    // Odjezd: první jízda minus pěší úseky před ní (nečeká se zbytečně na startu).
    let odjezd = casDotazu;
    const iPrvni = useky.findIndex((u) => u.typ === "jizda");
    if (iPrvni >= 0) {
      const prvni = useky[iPrvni] as Extract<Usek, { typ: "jizda" }>;
      odjezd = prvni.odjezd - useky.slice(0, iPrvni).reduce((a, u) => a + (u.typ === "pesky" ? u.doba : 0), 0);
    }
    return { odjezd, prijezd, jizd: useky.filter((u) => u.typ === "jizda").length, useky };
  }

  private vzorSpoje(spoj: number): number {
    const v = this.jr.vzorSpojStart;
    let lo = 0;
    let hi = v.length - 2;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (v[mid]! <= spoj) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }
}

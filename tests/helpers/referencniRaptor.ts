import { NELZE_NASTOUPIT, NELZE_VYSTOUPIT, type JizdniRad } from "../../src/raptor/model";
import type { Dotaz, Spojeni } from "../../src/raptor/router";

/**
 * Referenční výpočet pro ověření routeru: stejný model, ale bez optimalizací (bez označování zastávek,
 * bez prořezávání, bez binárního hledání, bez FIFO předpokladu). V každém kole projde VŠECHNY spoje.
 * Vrací nejdřívější příjezd do cíle s nejvýš j jízdami pro j = 0…maxJizd (INF = nedosažitelné).
 */
export const INF = 0x3fffffff;

export function referencniPrijezdy(jr: JizdniRad, d: Dotaz): number[] {
  const S = jr.zastId.length;
  const vylL = d.vyloucitLinky;
  const vylZ = d.vyloucitZastavky;
  const R = new Int32Array(S).fill(INF); // nejlepší příjezd jízdou
  const W = new Int32Array(S).fill(INF); // nejlepší příchod pěšky / start
  const peskyZ = (s: number, cas: number) => {
    for (let f = jr.pesStart[s]!; f < jr.pesStart[s + 1]!; f++) {
      const n = jr.pesCil[f]!;
      if (vylZ?.has(n)) continue;
      W[n] = Math.min(W[n]!, cas + jr.pesDoba[f]!);
    }
  };
  for (const z of d.zdroje) W[z] = Math.min(W[z]!, d.cas);
  for (const z of d.zdroje) peskyZ(z, d.cas);
  const cil = () => Math.min(...d.cile.map((c) => Math.min(R[c]!, W[c]!)));
  const vysledek = [cil()];

  for (let k = 1; k <= d.maxJizd; k++) {
    const pripraven = new Int32Array(S);
    for (let s = 0; s < S; s++) pripraven[s] = Math.min(R[s]! < INF ? R[s]! + jr.zastZmena[s]! : INF, W[s]!);
    const noveR = new Int32Array(S).fill(INF);
    for (let p = 0; p < jr.vzorLinka.length; p++) {
      if (vylL?.has(jr.vzorLinka[p]!)) continue;
      const zs = jr.vzorZastStart[p]!;
      const n = jr.vzorZastStart[p + 1]! - zs;
      for (let t = jr.vzorSpojStart[p]!; t < jr.vzorSpojStart[p + 1]!; t++) {
        const zakl = jr.spojCasStart[t]!;
        let naPalube = false;
        for (let i = 0; i < n; i++) {
          const s = jr.vzorZast[zs + i]!;
          const priz = jr.vzorPriznaky[zs + i]!;
          if (vylZ?.has(s)) continue;
          if (naPalube && !(priz & NELZE_VYSTOUPIT)) noveR[s] = Math.min(noveR[s]!, jr.prijezd[zakl + i]!);
          if (!naPalube && !(priz & NELZE_NASTOUPIT) && pripraven[s]! <= jr.odjezd[zakl + i]!) naPalube = true;
        }
      }
    }
    for (let s = 0; s < S; s++) {
      if (noveR[s]! < R[s]!) {
        R[s] = noveR[s]!;
        peskyZ(s, noveR[s]!);
      }
    }
    vysledek.push(cil());
  }
  return vysledek;
}

/** Nejdřívější příjezd z výsledku routeru s nejvýš j jízdami (s ohledem na čistě pěší spojení z kola 0). */
export function prijezdyRouteru(spojeni: Spojeni[], maxJizd: number, pesky0: number): number[] {
  const out = [pesky0];
  for (let j = 1; j <= maxJizd; j++) {
    const nej = Math.min(INF, ...spojeni.filter((s) => s.jizd <= j).map((s) => s.prijezd));
    out.push(Math.min(nej, pesky0));
  }
  return out;
}

/** Ověří, že spojení jde projet: navazující úseky, časy podle spoje, čas na přestup, pěší přesuny z dat. */
export function chybaSpojeni(jr: JizdniRad, sp: Spojeni, zdroje: number[], cile: number[], cas: number): string | null {
  const prvni = sp.useky[0];
  if (!prvni) return "prázdné spojení";
  if (!zdroje.includes(prvni.z)) return "nezačíná ve výchozí zastávce";
  let kde = prvni.z;
  let t = cas;
  let poJizde = false;
  for (const u of sp.useky) {
    if (u.z !== kde) return "úseky nenavazují";
    if (u.typ === "pesky") {
      if (sp.useky.indexOf(u) > 0 && !poJizde) return "dva pěší úseky za sebou";
      let ok = false;
      for (let f = jr.pesStart[u.z]!; f < jr.pesStart[u.z + 1]!; f++) if (jr.pesCil[f] === u.do && jr.pesDoba[f] === u.doba) ok = true;
      if (!ok) return "pěší úsek není mezi pěšími přesuny";
      t += u.doba;
      poJizde = false;
    } else {
      const potreba = t + (poJizde ? jr.zastZmena[u.z]! : 0);
      if (u.odjezd < potreba) return `nástup před příchodem (${u.odjezd} < ${potreba})`;
      // Pozice nástupu a výstupu ve spoji: zastávky u.z a u.do, časy podle jízdního řádu, rozdíl = počet zastávek.
      const zakl = jr.spojCasStart[u.spoj]!;
      let vzor = 0;
      while (vzor + 1 < jr.vzorSpojStart.length && jr.vzorSpojStart[vzor + 1]! <= u.spoj) vzor++;
      const zs = jr.vzorZastStart[vzor]!;
      const n = jr.vzorZastStart[vzor + 1]! - zs;
      let ok = false;
      for (let pz = 0; pz + u.zastavek < n && !ok; pz++) {
        const pd = pz + u.zastavek;
        ok =
          u.zastavek > 0 &&
          jr.vzorZast[zs + pz] === u.z &&
          jr.vzorZast[zs + pd] === u.do &&
          jr.odjezd[zakl + pz] === u.odjezd &&
          jr.prijezd[zakl + pd] === u.prijezd &&
          !(jr.vzorPriznaky[zs + pz]! & NELZE_NASTOUPIT) &&
          !(jr.vzorPriznaky[zs + pd]! & NELZE_VYSTOUPIT);
      }
      if (!ok) return "časy nebo zastávky jízdy neodpovídají spoji";
      t = u.prijezd;
      poJizde = true;
    }
    kde = u.do;
  }
  if (!cile.includes(kde)) return "nekončí v cíli";
  if (t !== sp.prijezd) return "příjezd nesedí";
  return null;
}

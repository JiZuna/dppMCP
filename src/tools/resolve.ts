import type { Kontext } from "../context.js";
import { DppError } from "../errors.js";
import { GTFS_ID, type Rozpoznani } from "../sources/stopsRegistry.js";

/**
 * Zastávka ze vstupu (název nebo GTFS id) na GTFS id. Když seznam zastávek nejde načíst,
 * projde aspoň zadané GTFS id; název bez seznamu rozpoznat nejde.
 */
export async function rozpoznatZastavku(ctx: Kontext, vstup: string): Promise<Rozpoznani & { gtfsIds: string[] }> {
  try {
    await ctx.zastavky.pripravit();
  } catch (e) {
    if (GTFS_ID.test(vstup.trim()) && /Z/.test(vstup)) return { skupina: null, gtfsIds: [vstup.trim()] };
    throw e;
  }
  const r = ctx.zastavky.rozpoznat(vstup);
  if (!r || r.gtfsIds.length === 0) throw new DppError("nenalezeno", "Zastávka nebyla nalezena. Zkus search_stops.");
  return r;
}

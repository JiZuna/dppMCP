import { z } from "zod";
import type { Kontext } from "../context.js";

export interface Anotace {
  title: string;
  readOnlyHint: true;
  destructiveHint: false;
  idempotentHint: true;
  openWorldHint: boolean;
}

/**
 * Definice nástroje. Popisy jsou pevné české texty; nikdy do nich nejde obsah z dat (zejména ne volný text).
 */
export interface Nastroj<I extends z.ZodType = z.ZodType, O extends z.ZodType = z.ZodType> {
  name: string;
  description: string;
  vstup: I;
  vystup: O;
  anotace: Anotace;
  spustit(args: z.output<I>, ctx: Kontext): Promise<z.output<O>>;
}

export function nastroj<I extends z.ZodType, O extends z.ZodType>(n: Nastroj<I, O>): Nastroj<I, O> {
  return n;
}

/** Označení linky ve vstupu: 15, B, X18, S9 nebo GTFS route_id L15. */
export const LinkaVstup = z.string().trim().min(1).max(10).regex(/^[A-Za-z0-9]+$/, "linka: jen písmena a číslice");
/** Zastávka ve vstupu: název (i bez diakritiky) nebo GTFS id. */
export const ZastavkaVstup = z.string().trim().min(1).max(100);

export const TYP_VOZIDLA = ["tram", "metro", "vlak", "bus", "privoz", "lanovka", "trolejbus", "jine"] as const;
export const TypVozidla = z.enum(TYP_VOZIDLA);

export function typVozidla(gtfsTyp: number | null | undefined): (typeof TYP_VOZIDLA)[number] {
  switch (gtfsTyp) {
    case 0:
      return "tram";
    case 1:
      return "metro";
    case 2:
      return "vlak";
    case 3:
      return "bus";
    case 4:
      return "privoz";
    case 7:
      return "lanovka";
    case 11:
      return "trolejbus";
    default:
      return "jine";
  }
}

export const IsoCas = z.string().describe("ISO 8601, pražský čas s posunem");

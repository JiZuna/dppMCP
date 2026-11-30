/**
 * Chyby serveru. Zprávy jsou pevné české texty doplněné jen o bezpečné údaje (host, stavový kód).
 * Nikdy neobsahují klíč, úplnou adresu s parametry ani text z odpovědi cizího serveru.
 */
export type ChybaKod =
  | "chybi_klic"
  | "neplatny_klic"
  | "timeout"
  | "prilis_velke"
  | "domena"
  | "presmerovani"
  | "http"
  | "sit"
  | "limit_dotazu"
  | "neplatna_odpoved"
  | "nenalezeno"
  | "neplatny_vstup"
  | "konfigurace";

export class DppError extends Error {
  constructor(
    readonly kod: ChybaKod,
    message: string,
  ) {
    super(message);
    this.name = "DppError";
  }
}

/** Převede libovolnou chybu na bezpečný tvar pro výstup nástroje. Neznámé chyby nevypisuje (mohou nést cizí text). */
export function bezpecnaChyba(e: unknown): { kod: ChybaKod | "interni"; zprava: string } {
  if (e instanceof DppError) return { kod: e.kod, zprava: e.message };
  return { kod: "interni", zprava: "Interní chyba serveru." };
}

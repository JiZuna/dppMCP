import { DppError } from "../errors.js";

export interface Hodiny {
  now(): number;
  sleep(ms: number): Promise<void>;
}

export const skutecneHodiny: Hodiny = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
};

/**
 * Klouzavé okno: nejvýš `max` dotazů za `oknoMs`. Golemio povoluje 20 dotazů za 8 s na klíč, server
 * používá polovinu. Po 429 se dotazy zastaví do Retry-After. Čeká jen do zadaného limitu, pak chyba.
 */
export class RateLimiter {
  private casy: number[] = [];
  private blokovanoDo = 0;

  constructor(
    private readonly max: number,
    private readonly oknoMs: number,
    private readonly hodiny: Hodiny = skutecneHodiny,
  ) {}

  async ziskat(maxCekaniMs: number): Promise<void> {
    const zacatek = this.hodiny.now();
    for (;;) {
      const now = this.hodiny.now();
      this.casy = this.casy.filter((t) => now - t < this.oknoMs);
      let cekat = 0;
      if (this.blokovanoDo > now) cekat = this.blokovanoDo - now;
      else if (this.casy.length >= this.max) cekat = this.casy[0]! + this.oknoMs - now;
      if (cekat <= 0) {
        this.casy.push(now);
        return;
      }
      if (now - zacatek + cekat > maxCekaniMs) {
        throw new DppError("limit_dotazu", "Překročen limit dotazů na Golemio, zkus to za chvíli.");
      }
      await this.hodiny.sleep(cekat);
    }
  }

  blokovat(ms: number): void {
    this.blokovanoDo = Math.max(this.blokovanoDo, this.hodiny.now() + ms);
  }
}

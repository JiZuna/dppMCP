/**
 * Cache s platností. Souběžné dotazy na stejný klíč sdílejí jeden běžící požadavek.
 * Chyby se neukládají. Nejstarší položky se mažou nad limit počtu.
 */
export class TtlCache {
  private readonly data = new Map<string, { plati: number; hodnota: unknown }>();
  private readonly bezi = new Map<string, Promise<unknown>>();

  constructor(
    private readonly maxPolozek = 500,
    private readonly now: () => number = Date.now,
  ) {}

  async ziskat<T>(klic: string, ttlMs: number, nacist: () => Promise<T>): Promise<T> {
    const ulozeno = this.data.get(klic);
    if (ulozeno && ulozeno.plati > this.now()) return ulozeno.hodnota as T;
    const probihajici = this.bezi.get(klic);
    if (probihajici) return probihajici as Promise<T>;

    const p = (async () => {
      try {
        const hodnota = await nacist();
        this.data.delete(klic);
        this.data.set(klic, { plati: this.now() + ttlMs, hodnota });
        while (this.data.size > this.maxPolozek) {
          const nejstarsi = this.data.keys().next().value;
          if (nejstarsi === undefined) break;
          this.data.delete(nejstarsi);
        }
        return hodnota;
      } finally {
        this.bezi.delete(klic);
      }
    })();
    this.bezi.set(klic, p);
    return p;
  }

  vymazat(): void {
    this.data.clear();
  }
}

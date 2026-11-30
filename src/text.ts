/**
 * Práce s textem. Volný text z cizích zdrojů (mimořádnosti, infotexty, RSS) se vždy čistí a zkracuje.
 * Nikdy se nevkládá do popisů nástrojů ani do chybových hlášek.
 */

/** Klíč pro hledání: bez diakritiky, malá písmena, interpunkce jako mezera. */
export function normalizovat(s: string): string {
  return s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

const ENTITY: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", hellip: "…" };

/** HTML na prostý text: bez skriptů, stylů a značek, entity převedené. */
export function odstranitHtml(html: string): string {
  return html
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<\s*(br|\/p|\/li|\/h[1-6]|\/div|\/tr)\b[^>]*>/gi, "\n")
    .replace(/<[^>]*>/g, " ")
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, kod: string) => {
      if (kod[0] === "#") {
        const n = kod[1] === "x" || kod[1] === "X" ? parseInt(kod.slice(2), 16) : parseInt(kod.slice(1), 10);
        return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : " ";
      }
      return ENTITY[kod.toLowerCase()] ?? m;
    });
}

/** Odstraní řídicí a neviditelné formátovací znaky a sloučí mezery do jedné. */
export function vycistit(s: string): string {
  return s
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Zkrátí na nejvýš `max` znaků (kódových bodů, nerozdělí emoji). Delší text končí „…“. */
export function zkratit(s: string, max: number): { text: string; zkraceno: boolean } {
  const znaky = Array.from(s);
  if (znaky.length <= max) return { text: s, zkraceno: false };
  return { text: znaky.slice(0, Math.max(0, max - 1)).join("").trimEnd() + "…", zkraceno: true };
}

/** Odkaz jen na https://pid.cz (bez přihlášení), jinak null. */
export function bezpecnyOdkazPid(url: string | undefined | null): string | null {
  if (!url) return null;
  try {
    const u = new URL(url.trim());
    if (u.protocol !== "https:" || u.hostname !== "pid.cz" || u.username || u.password) return null;
    return u.toString();
  } catch {
    return null;
  }
}

/** Přirozené řazení linek: čísla podle hodnoty, pak písmena (A, B, C, S9, X18…). */
export function seraditLinky(linky: Iterable<string>): string[] {
  return [...new Set(linky)].sort((a, b) => {
    const na = /^\d+$/.test(a) ? Number(a) : NaN;
    const nb = /^\d+$/.test(b) ? Number(b) : NaN;
    if (!Number.isNaN(na) && !Number.isNaN(nb)) return na - nb;
    if (!Number.isNaN(na)) return -1;
    if (!Number.isNaN(nb)) return 1;
    return a.localeCompare(b, "cs", { numeric: true });
  });
}

import { inspect } from "node:util";

/**
 * Obal tajné hodnoty (klíč Golemio). Hodnota je jen v soukromém poli, JSON.stringify, String() i util.inspect
 * (console.log) vrátí "***". Hodnotu dostane jen kód, který ji výslovně čte přes value().
 */
export class Secret {
  readonly #value: string;

  constructor(value: string) {
    this.#value = value;
  }

  value(): string {
    return this.#value;
  }

  toJSON(): string {
    return "***";
  }

  toString(): string {
    return "***";
  }

  [inspect.custom](): string {
    return "Secret(***)";
  }
}

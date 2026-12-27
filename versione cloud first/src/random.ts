// Numeri pseudocasuali ripetibili (mulberry32): stesso seme, stessa sequenza.

export type Weighted<T> = [value: T, weight: number][];

export class Random {
  private state: number;
  constructor(seed: number) {
    this.state = seed;
  }

  /** Tra 0 (incluso) e 1 (escluso). */
  next(): number {
    this.state = (this.state + 0x6d2b79f5) | 0;
    let x = Math.imul(this.state ^ (this.state >>> 15), 1 | this.state);
    x ^= x + Math.imul(x ^ (x >>> 7), 61 | x);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  }

  chance(probability: number): boolean {
    return this.next() < probability;
  }

  /** Intero tra min e max, estremi inclusi. */
  int(min: number, max: number): number {
    return min + Math.floor(this.next() * (max - min + 1));
  }

  pick<T>(options: Weighted<T>): T {
    let remaining = this.next() * options.reduce((sum, [, weight]) => sum + weight, 0);
    for (const [value, weight] of options) {
      remaining -= weight;
      if (remaining <= 0) return value;
    }
    return options[options.length - 1][0];
  }
}

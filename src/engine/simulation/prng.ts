/**
 * Deterministic, fast, faction-neutral seeded PRNG and hashing utilities
 * dedicated strictly to the simulation engine.
 *
 * Visual VFX, crowd aesthetics, and procedural commentary text stay isolated
 * from this PRNG so rendering, camera cuts, or UI state never perturb match outcomes.
 */

/**
 * FNV-1a 32-bit hash combined with Murmur3 finalizer avalanche.
 * Produces well-distributed unsigned 32-bit integers from arbitrary string/number keys.
 */
export function hashSeed(...parts: Array<string | number>): number {
  let h = 2166136261 >>> 0;
  for (let p = 0; p < parts.length; p++) {
    const str = String(parts[p]);
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    // Field separator to avoid boundary collisions (e.g. "12"+"3" vs "1"+"23")
    h ^= 0xff;
    h = Math.imul(h, 16777619) >>> 0;
  }
  // Murmur3 32-bit avalanche mix
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

/**
 * Converts a 32-bit unsigned hash into a uniform float in [0, 1).
 */
export function hashToUnitFloat(...parts: Array<string | number>): number {
  return hashSeed(...parts) / 4294967296;
}

/**
 * Mulberry32 deterministic PRNG.
 */
export class SeededPRNG {
  private state: number;

  constructor(seed: number) {
    this.state = seed >>> 0;
  }

  /** Returns a uniform float in [0, 1). */
  public next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(this.state ^ (this.state >>> 15), 1 | this.state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** Returns a uniform float in [min, max). */
  public range(min: number, max: number): number {
    return min + this.next() * (max - min);
  }
}

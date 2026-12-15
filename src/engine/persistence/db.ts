import {
  AthleteProfile,
  CommentatorMemory,
  FantasyRosterState,
  LeaguePersistentState,
  MatchArchiveRecord,
} from '../../types/league';
import { normalizeCoachState } from '../simulation/coachAI';

const DB_NAME = 'rps_wars_eternal_league_v1';
const DB_VERSION = 1;

const STORE_KV = 'kv';
const STORE_ATHLETES = 'athletes';
const STORE_MATCHES = 'matches';

export interface PersistedLeagueBundle {
  leagueState: LeaguePersistentState;
  athletes: AthleteProfile[];
  matches: MatchArchiveRecord[];
  commentatorMemory: CommentatorMemory;
  fantasyState: FantasyRosterState;
}

class EternalLeagueDB {
  private dbPromise: Promise<IDBDatabase | null> | null = null;
  private memoryFallback = new Map<string, unknown>();
  private resetGeneration = 0;

  private open(): Promise<IDBDatabase | null> {
    if (this.dbPromise) return this.dbPromise;
    this.dbPromise = new Promise((resolve) => {
      if (typeof window === 'undefined' || !window.indexedDB) {
        resolve(null);
        return;
      }
      try {
        const req = window.indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_KV)) {
            db.createObjectStore(STORE_KV);
          }
          if (!db.objectStoreNames.contains(STORE_ATHLETES)) {
            db.createObjectStore(STORE_ATHLETES, { keyPath: 'id' });
          }
          if (!db.objectStoreNames.contains(STORE_MATCHES)) {
            const matchStore = db.createObjectStore(STORE_MATCHES, {
              keyPath: 'id',
            });
            matchStore.createIndex('timestamp', 'timestamp', { unique: false });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
    return this.dbPromise;
  }

  private async getKV<T>(key: string): Promise<T | null> {
    const db = await this.open();
    if (!db) {
      return (this.memoryFallback.get(key) as T) ?? null;
    }
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_KV, 'readonly');
        const store = tx.objectStore(STORE_KV);
        const req = store.get(key);
        req.onsuccess = () => resolve((req.result as T) ?? null);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  private async putKV<T>(key: string, value: T): Promise<void> {
    const gen = this.resetGeneration;
    const db = await this.open();
    if (gen !== this.resetGeneration) return;
    if (!db) {
      this.memoryFallback.set(key, value);
      return;
    }
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_KV, 'readwrite');
        tx.objectStore(STORE_KV).put(value, key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  public async loadAll(): Promise<PersistedLeagueBundle | null> {
    const leagueState = await this.getKV<LeaguePersistentState>('leagueState');
    const commentatorMemory = await this.getKV<CommentatorMemory>('commentatorMemory');
    const fantasyState = await this.getKV<FantasyRosterState>('fantasyState');

    if (!leagueState || !commentatorMemory || !fantasyState) {
      return null;
    }

    const db = await this.open();
    let athletes: AthleteProfile[] = [];
    let matches: MatchArchiveRecord[] = [];

    if (!db) {
      athletes = (this.memoryFallback.get('athletes') as AthleteProfile[]) ?? [];
      matches = (this.memoryFallback.get('matches') as MatchArchiveRecord[]) ?? [];
    } else {
      athletes = await new Promise((resolve) => {
        try {
          const tx = db.transaction(STORE_ATHLETES, 'readonly');
          const req = tx.objectStore(STORE_ATHLETES).getAll();
          req.onsuccess = () => resolve((req.result as AthleteProfile[]) ?? []);
          req.onerror = () => resolve([]);
        } catch {
          resolve([]);
        }
      });

      matches = await new Promise((resolve) => {
        try {
          const tx = db.transaction(STORE_MATCHES, 'readonly');
          const req = tx.objectStore(STORE_MATCHES).getAll();
          req.onsuccess = () => {
            const list = (req.result as MatchArchiveRecord[]) ?? [];
            list.sort((a, b) => b.timestamp - a.timestamp);
            resolve(list.slice(0, 120));
          };
          req.onerror = () => resolve([]);
        } catch {
          resolve([]);
        }
      });
    }

    if (athletes.length !== 33) {
      return null;
    }

    // Backward-compatible normalization for existing saved universes
    for (const faction of ['rock', 'paper', 'scissors'] as const) {
      const standing = leagueState.standings?.[faction];
      if (standing && typeof standing.draws !== 'number') {
        standing.draws = 0;
      }
      if (leagueState.coaches?.[faction]) {
        leagueState.coaches[faction] = normalizeCoachState(
          leagueState.coaches[faction],
        );
      }
    }

    if (typeof commentatorMemory.allTimeDraws !== 'number') {
      commentatorMemory.allTimeDraws = 0;
    }

    const normalizedMatches: MatchArchiveRecord[] = matches.map((m) => {
      const isDraw = Boolean(m.isDraw || m.winner === null);
      return {
        ...m,
        seed: typeof m.seed === 'number' ? m.seed : 0,
        arenaVersion: m.arenaVersion ?? 'classic_rectangular_v1',
        isDraw,
        drawReason: m.drawReason ?? (isDraw ? 'arena_wipeout' : null),
        tiedFactions: Array.isArray(m.tiedFactions) ? m.tiedFactions : [],
      };
    });

    return {
      leagueState,
      athletes,
      matches: normalizedMatches,
      commentatorMemory,
      fantasyState,
    };
  }

  public async saveBundle(
    leagueState: LeaguePersistentState,
    athletes: AthleteProfile[],
    commentatorMemory: CommentatorMemory,
    fantasyState: FantasyRosterState,
    newMatches: MatchArchiveRecord[] = [],
  ): Promise<void> {
    const gen = this.resetGeneration;
    const stampedLeague: LeaguePersistentState = {
      ...leagueState,
      lastSavedAt: Date.now(),
    };

    const db = await this.open();
    if (gen !== this.resetGeneration) return;
    if (!db) {
      this.memoryFallback.set('leagueState', stampedLeague);
      this.memoryFallback.set('commentatorMemory', commentatorMemory);
      this.memoryFallback.set('fantasyState', fantasyState);
      this.memoryFallback.set('athletes', athletes);
      const existing = (this.memoryFallback.get('matches') as MatchArchiveRecord[]) ?? [];
      const seen = new Set<string>();
      const deduped: MatchArchiveRecord[] = [];
      for (const m of [...newMatches, ...existing]) {
        if (!seen.has(m.id)) {
          seen.add(m.id);
          deduped.push(m);
        }
      }
      this.memoryFallback.set('matches', deduped.slice(0, 120));
      return;
    }

    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(
          [STORE_KV, STORE_ATHLETES, STORE_MATCHES],
          'readwrite',
        );
        const kv = tx.objectStore(STORE_KV);
        kv.put(stampedLeague, 'leagueState');
        kv.put(commentatorMemory, 'commentatorMemory');
        kv.put(fantasyState, 'fantasyState');

        const athleteStore = tx.objectStore(STORE_ATHLETES);
        for (const a of athletes) {
          athleteStore.put(a);
        }

        if (newMatches.length > 0) {
          const matchStore = tx.objectStore(STORE_MATCHES);
          for (const m of newMatches) {
            matchStore.put(m);
          }
        }

        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  public async saveFantasyOnly(fantasyState: FantasyRosterState): Promise<void> {
    await this.putKV('fantasyState', fantasyState);
  }

  public async resetAll(): Promise<void> {
    this.resetGeneration += 1;
    this.memoryFallback.clear();
    const db = await this.open();
    if (!db) return;
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(
          [STORE_KV, STORE_ATHLETES, STORE_MATCHES],
          'readwrite',
        );
        tx.objectStore(STORE_KV).clear();
        tx.objectStore(STORE_ATHLETES).clear();
        tx.objectStore(STORE_MATCHES).clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }
}

export const leagueDB = new EternalLeagueDB();

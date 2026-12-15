import {
  AthleteProfile,
  CommentatorMemory,
  FantasyRosterState,
  LeaguePersistentState,
  MatchArchiveRecord,
  PersistentFan,
} from '../../types/league';
import { ensurePersistentFans } from '../broadcast/persistentFans';
import { ensureIndividualMemories } from '../broadcast/punditEngine';
import { LEGACY_VENUE_NAME } from '../simulation/arenaGeometry';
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
  persistentFans?: PersistentFan[];
}

const EMERGENCY_BACKUP_KEY = 'rps_wars_eternal_emergency_backup_v1';

export interface PersistenceStatus {
  lastSuccessfulSaveAt: number | null;
  backend: 'indexeddb' | 'localstorage_backup' | 'memory';
  lastError: string | null;
  saveAttempts: number;
  saveFailures: number;
  estimatedDbSizeKB: number;
}

class EternalLeagueDB {
  private dbPromise: Promise<IDBDatabase | null> | null = null;
  private memoryFallback = new Map<string, unknown>();
  private resetGeneration = 0;
  private status: PersistenceStatus = {
    lastSuccessfulSaveAt: null,
    backend: 'indexeddb',
    lastError: null,
    saveAttempts: 0,
    saveFailures: 0,
    estimatedDbSizeKB: 0,
  };

  public getStatus(): PersistenceStatus {
    return { ...this.status };
  }

  private open(): Promise<IDBDatabase | null> {
    if (this.dbPromise) return this.dbPromise;
    this.dbPromise = new Promise((resolve) => {
      if (typeof window === 'undefined' || !window.indexedDB) {
        this.status.backend = 'memory';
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
        req.onsuccess = () => {
          this.status.backend = 'indexeddb';
          resolve(req.result);
        };
        req.onerror = () => {
          this.status.lastError = 'IndexedDB open error';
          this.status.backend = 'localstorage_backup';
          resolve(null);
        };
      } catch (err) {
        this.status.lastError = err instanceof Error ? err.message : 'IndexedDB open exception';
        this.status.backend = 'localstorage_backup';
        resolve(null);
      }
    });
    return this.dbPromise;
  }

  private writeEmergencyBackup(
    leagueState: LeaguePersistentState,
    athletes: AthleteProfile[],
    commentatorMemory: CommentatorMemory,
    fantasyState: FantasyRosterState,
    recentMatches: MatchArchiveRecord[],
    persistentFans?: PersistentFan[],
  ): boolean {
    if (typeof window === 'undefined' || !window.localStorage) return false;
    try {
      const compact: PersistedLeagueBundle = {
        leagueState,
        athletes,
        commentatorMemory,
        fantasyState,
        matches: recentMatches.slice(0, 24),
        persistentFans,
      };
      const serialized = JSON.stringify(compact);
      this.status.estimatedDbSizeKB = Number((serialized.length / 1024).toFixed(1));
      window.localStorage.setItem(EMERGENCY_BACKUP_KEY, serialized);
      return true;
    } catch {
      return false;
    }
  }

  private readEmergencyBackup(): PersistedLeagueBundle | null {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    try {
      const raw = window.localStorage.getItem(EMERGENCY_BACKUP_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as PersistedLeagueBundle;
      if (
        !parsed ||
        !parsed.leagueState ||
        !Array.isArray(parsed.athletes) ||
        parsed.athletes.length !== 33
      ) {
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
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

  private normalizeBundle(bundle: PersistedLeagueBundle): PersistedLeagueBundle {
    const { leagueState, athletes, commentatorMemory, fantasyState } = bundle;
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
    ensureIndividualMemories(commentatorMemory);

    const seenIds = new Set<string>();
    const normalizedMatches: MatchArchiveRecord[] = [];
    for (const m of bundle.matches ?? []) {
      if (!m || !m.id || seenIds.has(m.id)) continue;
      seenIds.add(m.id);
      const isDraw = Boolean(m.isDraw || m.winner === null);
      // Historical matches without rulesetVersion strictly retain their original v1.0 (36s) ruleset
      const rulesetVersion = m.rulesetVersion ?? 'v1.0_36s_ot';
      const regulationSeconds =
        typeof m.regulationSeconds === 'number'
          ? m.regulationSeconds
          : rulesetVersion === 'v1.1_42s_ot'
            ? 42
            : 36;
      normalizedMatches.push({
        ...m,
        seed: typeof m.seed === 'number' ? m.seed : 0,
        arenaVersion: m.arenaVersion ?? 'classic_rectangular_v1',
        venueName: m.venueName ?? LEGACY_VENUE_NAME,
        rulesetVersion,
        regulationSeconds,
        isDraw,
        drawReason: m.drawReason ?? (isDraw ? 'arena_wipeout' : null),
        tiedFactions: Array.isArray(m.tiedFactions) ? m.tiedFactions : [],
      });
    }
    normalizedMatches.sort((a, b) => b.timestamp - a.timestamp);

    const persistentFans = ensurePersistentFans(bundle.persistentFans, athletes);

    return {
      leagueState,
      athletes,
      matches: normalizedMatches.slice(0, 120),
      commentatorMemory,
      fantasyState,
      persistentFans,
    };
  }

  public async loadAll(): Promise<PersistedLeagueBundle | null> {
    const leagueState = await this.getKV<LeaguePersistentState>('leagueState');
    const commentatorMemory = await this.getKV<CommentatorMemory>('commentatorMemory');
    const fantasyState = await this.getKV<FantasyRosterState>('fantasyState');
    const persistentFans = await this.getKV<PersistentFan[]>('persistentFans');

    const db = await this.open();
    let athletes: AthleteProfile[] = [];
    let matches: MatchArchiveRecord[] = [];

    if (leagueState && commentatorMemory && fantasyState) {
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
    }

    const idbBundle =
      leagueState && commentatorMemory && fantasyState && athletes.length === 33
        ? this.normalizeBundle({
            leagueState,
            athletes,
            matches,
            commentatorMemory,
            fantasyState,
            persistentFans: persistentFans ?? undefined,
          })
        : null;

    const backupBundle = this.readEmergencyBackup();
    const normalizedBackup = backupBundle ? this.normalizeBundle(backupBundle) : null;

    // Choose whichever persisted copy has progressed further (prevents losing recent matches after IDB failure)
    if (idbBundle && normalizedBackup) {
      if (
        normalizedBackup.leagueState.totalMatchesCompleted >
        idbBundle.leagueState.totalMatchesCompleted
      ) {
        this.status.backend = 'localstorage_backup';
        return normalizedBackup;
      }
      return idbBundle;
    }

    if (idbBundle) return idbBundle;
    if (normalizedBackup) {
      this.status.backend = 'localstorage_backup';
      return normalizedBackup;
    }

    return null;
  }

  public async saveBundle(
    leagueState: LeaguePersistentState,
    athletes: AthleteProfile[],
    commentatorMemory: CommentatorMemory,
    fantasyState: FantasyRosterState,
    newMatches: MatchArchiveRecord[] = [],
    persistentFans?: PersistentFan[],
  ): Promise<boolean> {
    const gen = this.resetGeneration;
    this.status.saveAttempts += 1;
    const now = Date.now();
    const stampedLeague: LeaguePersistentState = {
      ...leagueState,
      lastSavedAt: now,
    };

    const existingMem = (this.memoryFallback.get('matches') as MatchArchiveRecord[]) ?? [];
    const seen = new Set<string>();
    const dedupedMatches: MatchArchiveRecord[] = [];
    for (const m of [...newMatches, ...existingMem]) {
      if (m && m.id && !seen.has(m.id)) {
        seen.add(m.id);
        dedupedMatches.push(m);
      }
    }
    const trimmedMatches = dedupedMatches.slice(0, 120);

    // Always keep memory mirror warm
    this.memoryFallback.set('leagueState', stampedLeague);
    this.memoryFallback.set('commentatorMemory', commentatorMemory);
    this.memoryFallback.set('fantasyState', fantasyState);
    this.memoryFallback.set('athletes', athletes);
    this.memoryFallback.set('matches', trimmedMatches);
    if (persistentFans) {
      this.memoryFallback.set('persistentFans', persistentFans);
    }

    // Track approximate persisted bundle size (KB) for long-duration reliability monitoring
    try {
      const approxLen =
        JSON.stringify(stampedLeague).length +
        JSON.stringify(commentatorMemory).length +
        JSON.stringify(trimmedMatches.slice(0, 40)).length +
        (persistentFans ? JSON.stringify(persistentFans).length : 0);
      this.status.estimatedDbSizeKB = Number((approxLen / 1024).toFixed(1));
    } catch {
      // ignore size estimate error
    }

    const db = await this.open();
    if (gen !== this.resetGeneration) return false;

    let idbOk = false;
    if (db) {
      const attemptWrite = (): Promise<boolean> =>
        new Promise<boolean>((resolve) => {
          try {
            const tx = db.transaction(
              [STORE_KV, STORE_ATHLETES, STORE_MATCHES],
              'readwrite',
            );
            const kv = tx.objectStore(STORE_KV);
            kv.put(stampedLeague, 'leagueState');
            kv.put(commentatorMemory, 'commentatorMemory');
            kv.put(fantasyState, 'fantasyState');
            if (persistentFans) {
              kv.put(persistentFans, 'persistentFans');
            }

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

            tx.oncomplete = () => resolve(true);
            tx.onerror = () => resolve(false);
            tx.onabort = () => resolve(false);
          } catch {
            resolve(false);
          }
        });

      idbOk = await attemptWrite();
      if (!idbOk && gen === this.resetGeneration) {
        // Retry once cleanly before falling back
        idbOk = await attemptWrite();
      }
    }

    // Mirror compact snapshot to localStorage so unexpected reloads or IDB hiccups never lose Eternal League progress
    const backupOk = this.writeEmergencyBackup(
      stampedLeague,
      athletes,
      commentatorMemory,
      fantasyState,
      trimmedMatches,
      persistentFans,
    );

    if (idbOk) {
      this.status.backend = 'indexeddb';
      this.status.lastSuccessfulSaveAt = now;
      this.status.lastError = null;
      return true;
    }

    if (backupOk) {
      this.status.backend = 'localstorage_backup';
      this.status.lastSuccessfulSaveAt = now;
      this.status.lastError = 'IndexedDB write failed; saved to localStorage backup';
      this.status.saveFailures += 1;
      return true;
    }

    this.status.backend = 'memory';
    this.status.saveFailures += 1;
    this.status.lastError = 'Both IndexedDB and localStorage backup unavailable';
    return false;
  }

  public async saveFantasyOnly(fantasyState: FantasyRosterState): Promise<void> {
    await this.putKV('fantasyState', fantasyState);
  }

  public async exportLeagueRecordsJSON(): Promise<string> {
    const bundle = await this.loadAll();
    const payload = {
      exportedAt: new Date().toISOString(),
      network: 'RPSN Eternal League Archive',
      bundle,
    };
    return JSON.stringify(payload, null, 2);
  }

  public async resetAll(): Promise<void> {
    this.resetGeneration += 1;
    this.memoryFallback.clear();
    if (typeof window !== 'undefined' && window.localStorage) {
      try {
        window.localStorage.removeItem(EMERGENCY_BACKUP_KEY);
      } catch {
        // ignore
      }
    }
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

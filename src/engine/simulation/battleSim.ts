import {
  AthleteAIState,
  AthleteProfile,
  CoachState,
  CoachTacticId,
  EliminationEvent,
  FactionId,
  LiveAthleteState,
  MatchArchiveRecord,
} from '../../types/league';
import { TACTIC_PROFILES } from './coachAI';
import { beats, FACTION_LIST, FACTIONS } from './leagueData';

export const ARENA_HALF_W = 28; // X: -28 to +28 (56m)
export const ARENA_HALF_D = 19; // Z: -19 to +19 (38m)
export const ELIM_RADIUS = 1.48;
export const OVERTIME_START_SEC = 36;

export interface BattleStepResult {
  newEliminations: EliminationEvent[];
  finished: boolean;
  winner: FactionId | null;
}

export class BattleSimulation {
  public matchId: string;
  public season: number;
  public week: number;
  public matchInWeek: number;
  public athletes: LiveAthleteState[] = [];
  public profileMap = new Map<string, AthleteProfile>();
  public tactics: Record<FactionId, CoachTacticId>;
  public clock = 0;
  public overtimeActive = false;
  public overtimeRadius = 34;
  public eliminationsLog: EliminationEvent[] = [];
  public factionEliminationOrder: FactionId[] = [];
  public finished = false;
  public winner: FactionId | null = null;
  public crowdHype = 38;
  private elimCounter = 0;

  constructor(
    matchId: string,
    season: number,
    week: number,
    matchInWeek: number,
    profiles: AthleteProfile[],
    coaches: Record<FactionId, CoachState>,
  ) {
    this.matchId = matchId;
    this.season = season;
    this.week = week;
    this.matchInWeek = matchInWeek;
    this.tactics = {
      rock: coaches.rock.currentTactic,
      paper: coaches.paper.currentTactic,
      scissors: coaches.scissors.currentTactic,
    };

    for (const p of profiles) {
      this.profileMap.set(p.id, p);
    }
    this.spawnFormations(profiles);
  }

  private spawnFormations(profiles: AthleteProfile[]): void {
    // Equilateral triad anchor zones on the championship pitch
    const anchors: Record<FactionId, { cx: number; cz: number; facing: number }> = {
      rock: { cx: -17.5, cz: 9.5, facing: Math.atan2(-9.5, 17.5) },
      paper: { cx: 17.5, cz: 9.5, facing: Math.atan2(-9.5, -17.5) },
      scissors: { cx: 0, cz: -13.2, facing: Math.PI * 0.5 },
    };

    const byFaction: Record<FactionId, AthleteProfile[]> = {
      rock: [],
      paper: [],
      scissors: [],
    };
    for (const p of profiles) {
      byFaction[p.faction].push(p);
    }

    for (const faction of FACTION_LIST) {
      const group = byFaction[faction];
      const anchor = anchors[faction];
      const tactic = TACTIC_PROFILES[this.tactics[faction]];
      const cosF = Math.cos(anchor.facing);
      const sinF = Math.sin(anchor.facing);

      group.forEach((profile, idx) => {
        // Compute local (forward, lateral) offset based on coach's formation
        let fwd = 0;
        let lat = 0;

        if (tactic.formationStyle === 'wedge') {
          const row = Math.floor(idx / 3);
          const col = (idx % 3) - 1;
          fwd = 3.2 - row * 1.65 - Math.abs(col) * 0.8;
          lat = col * (2.2 + row * 0.75);
        } else if (tactic.formationStyle === 'phalanx') {
          const row = idx < 5 ? 0 : idx < 9 ? 1 : 2;
          const rowCount = row === 0 ? 5 : row === 1 ? 4 : 2;
          const posInRow = row === 0 ? idx : row === 1 ? idx - 5 : idx - 9;
          fwd = 1.4 - row * 1.4;
          lat = (posInRow - (rowCount - 1) / 2) * 1.85;
        } else if (tactic.formationStyle === 'wings') {
          const side = idx % 2 === 0 ? 1 : -1;
          const rank = Math.floor(idx / 2);
          fwd = 1.6 - rank * 1.1;
          lat = side * (3.6 + (rank % 3) * 1.4);
        } else if (tactic.formationStyle === 'dispersed') {
          const angle = (idx / group.length) * Math.PI * 2;
          fwd = Math.cos(angle) * 3.2;
          lat = Math.sin(angle) * 5.6;
        } else {
          // chevron
          const row = idx < 4 ? 0 : idx < 8 ? 1 : 2;
          const rowCount = row === 0 ? 4 : row === 1 ? 4 : 3;
          const posInRow = row === 0 ? idx : row === 1 ? idx - 4 : idx - 8;
          fwd = 2.0 - row * 1.6;
          lat = (posInRow - (rowCount - 1) / 2) * 2.55;
        }

        // Small deterministic organic jitter
        const jitterX = (Math.random() - 0.5) * 0.9;
        const jitterZ = (Math.random() - 0.5) * 0.9;

        const worldX = Math.max(
          -ARENA_HALF_W + 2,
          Math.min(ARENA_HALF_W - 2, anchor.cx + cosF * fwd - sinF * lat + jitterX),
        );
        const worldZ = Math.max(
          -ARENA_HALF_D + 2,
          Math.min(ARENA_HALF_D - 2, anchor.cz + sinF * fwd + cosF * lat + jitterZ),
        );

        this.athletes.push({
          id: profile.id,
          faction,
          number: profile.number,
          name: profile.name,
          x: worldX,
          z: worldZ,
          vx: 0,
          vz: 0,
          facing: anchor.facing,
          alive: true,
          eliminatedAt: null,
          eliminatedBy: null,
          stamina: 100,
          sprinting: false,
          aiState: 'HUNT',
          targetId: null,
          matchElims: 0,
          clutchElims: 0,
          attackAnim: 0,
          hitFlash: 0,
          stridePhase: Math.random() * Math.PI * 2,
        });
      });
    }
  }

  public getAliveCounts(): Record<FactionId, number> {
    const counts: Record<FactionId, number> = { rock: 0, paper: 0, scissors: 0 };
    for (const a of this.athletes) {
      if (a.alive) counts[a.faction] += 1;
    }
    return counts;
  }

  public getEliminationCounts(): Record<FactionId, number> {
    const elims: Record<FactionId, number> = { rock: 0, paper: 0, scissors: 0 };
    for (const a of this.athletes) {
      elims[a.faction] += a.matchElims;
    }
    return elims;
  }

  public step(dt: number): BattleStepResult {
    if (this.finished) {
      return { newEliminations: [], finished: true, winner: this.winner };
    }

    const clampedDt = Math.min(dt, 0.05);
    this.clock += clampedDt;
    this.crowdHype = Math.max(22, this.crowdHype - clampedDt * 2.6);

    // Overtime ring activation to guarantee exciting decisive finishes
    if (this.clock >= OVERTIME_START_SEC) {
      this.overtimeActive = true;
      const otElapsed = this.clock - OVERTIME_START_SEC;
      this.overtimeRadius = Math.max(4.5, 31 - otElapsed * 1.15);
    }

    const counts = this.getAliveCounts();
    const aliveFactions = FACTION_LIST.filter((f) => counts[f] > 0);
    if (aliveFactions.length <= 1) {
      this.finished = true;
      this.winner = aliveFactions[0] ?? 'rock';
      return { newEliminations: [], finished: true, winner: this.winner };
    }

    const onlyTwoLeft = aliveFactions.length === 2;
    const dominantDuelist =
      onlyTwoLeft && beats(aliveFactions[0], aliveFactions[1])
        ? aliveFactions[0]
        : onlyTwoLeft
          ? aliveFactions[1]
          : null;

    // Precompute faction centroids for flanking & regrouping utility
    const centroids: Record<FactionId, { x: number; z: number; count: number }> = {
      rock: { x: 0, z: 0, count: 0 },
      paper: { x: 0, z: 0, count: 0 },
      scissors: { x: 0, z: 0, count: 0 },
    };
    for (const a of this.athletes) {
      if (!a.alive) continue;
      centroids[a.faction].x += a.x;
      centroids[a.faction].z += a.z;
      centroids[a.faction].count += 1;
    }
    for (const f of FACTION_LIST) {
      if (centroids[f].count > 0) {
        centroids[f].x /= centroids[f].count;
        centroids[f].z /= centroids[f].count;
      }
    }

    // 1. Utility-based AI steering + finite state machine for each living athlete
    for (const a of this.athletes) {
      if (!a.alive) {
        if (a.hitFlash > 0) a.hitFlash = Math.max(0, a.hitFlash - clampedDt * 2.5);
        continue;
      }

      if (a.attackAnim > 0) a.attackAnim = Math.max(0, a.attackAnim - clampedDt * 3.0);
      if (a.hitFlash > 0) a.hitFlash = Math.max(0, a.hitFlash - clampedDt * 2.5);

      const profile = this.profileMap.get(a.id)!;
      const tactic = TACTIC_PROFILES[this.tactics[a.faction]];
      const preyFaction = FACTIONS[a.faction].prey;
      const predFaction = FACTIONS[a.faction].predator;

      let nearestPrey: LiveAthleteState | null = null;
      let nearestPreyDistSq = Infinity;
      let nearestPred: LiveAthleteState | null = null;
      let nearestPredDistSq = Infinity;

      let evadeX = 0;
      let evadeZ = 0;
      let sepX = 0;
      let sepZ = 0;
      let allyX = 0;
      let allyZ = 0;
      let nearbyAllies = 0;

      for (const other of this.athletes) {
        if (!other.alive || other.id === a.id) continue;
        const dx = other.x - a.x;
        const dz = other.z - a.z;
        const dSq = dx * dx + dz * dz;

        if (other.faction === preyFaction) {
          if (dSq < nearestPreyDistSq) {
            nearestPreyDistSq = dSq;
            nearestPrey = other;
          }
        } else if (other.faction === predFaction) {
          if (dSq < nearestPredDistSq) {
            nearestPredDistSq = dSq;
            nearestPred = other;
          }
          // Repulsion field from all predators within 14m
          if (dSq < 196 && dSq > 0.001) {
            const dist = Math.sqrt(dSq);
            const strength = Math.pow((14 - dist) / 14, 1.85);
            evadeX -= (dx / dist) * strength;
            evadeZ -= (dz / dist) * strength;
          }
        } else {
          // Same faction: personal separation + tactical cohesion
          if (dSq < 6.25 && dSq > 0.001) {
            const dist = Math.sqrt(dSq);
            sepX -= (dx / dist) * ((2.5 - dist) / 2.5);
            sepZ -= (dz / dist) * ((2.5 - dist) / 2.5);
          } else if (dSq < 120) {
            allyX += dx;
            allyZ += dz;
            nearbyAllies += 1;
          }
        }
      }

      const nearestPreyDist = Math.sqrt(nearestPreyDistSq);
      const nearestPredDist = Math.sqrt(nearestPredDistSq);

      // Compute utility scores for FSM states
      const attrAgg = profile.attributes.aggression / 100;
      const attrTac = profile.attributes.tactics / 100;
      const attrClutch = profile.attributes.clutch / 100;
      const outnumbered = counts[a.faction] <= 3;

      // Strategic 3-way awareness: if prey has only 1-2 left while predator has >5,
      // high-tactics athletes weigh survival/evasion slightly higher!
      const prematureWipePenalty =
        !onlyTwoLeft && counts[preyFaction] <= 2 && counts[predFaction] >= 5
          ? 0.55 + (1 - attrTac) * 0.35
          : 1.0;

      const huntUtility =
        nearestPrey !== null
          ? ((22 / (nearestPreyDist + 3.2)) *
              tactic.huntWeight *
              (0.7 + attrAgg * 0.65) *
              prematureWipePenalty) +
            (dominantDuelist === a.faction ? 3.5 : 0)
          : 0;

      const evadeUtility =
        nearestPred !== null
          ? (18.5 / (nearestPredDist + 1.8)) *
            tactic.evadeWeight *
            (1.15 - attrAgg * 0.25)
          : 0;

      const flankUtility =
        nearestPrey !== null && nearestPreyDist > 5.5 && nearestPreyDist < 22
          ? 1.45 * tactic.flankWeight * attrTac * prematureWipePenalty
          : 0;

      const regroupUtility =
        nearbyAllies < 2 && counts[a.faction] >= 4 && nearestPredDist < 14
          ? 1.6 * tactic.cohesionWeight
          : 0;

      // Pick FSM state
      let aiState: AthleteAIState = 'HUNT';
      if (outnumbered && (this.overtimeActive || nearestPreyDist < 7)) {
        aiState = 'CLUTCH_DUEL';
      } else if (evadeUtility > huntUtility * 1.12 && nearestPredDist < 11.5) {
        aiState = 'EVADE';
      } else if (regroupUtility > huntUtility && regroupUtility > evadeUtility) {
        aiState = 'REGROUP';
      } else if (flankUtility > huntUtility * 0.9 && nearestPreyDist > 7) {
        aiState = 'FLANK';
      } else {
        aiState = 'HUNT';
      }
      a.aiState = aiState;
      a.targetId = nearestPrey ? nearestPrey.id : null;

      // Compose desired direction vector
      let steerX = 0;
      let steerZ = 0;

      if (nearestPrey) {
        // Predictive intercept lead based on tactics
        const leadTime = Math.min(0.65, nearestPreyDist * 0.045) * attrTac;
        const tx = nearestPrey.x + nearestPrey.vx * leadTime;
        const tz = nearestPrey.z + nearestPrey.vz * leadTime;
        const dx = tx - a.x;
        const dz = tz - a.z;
        const len = Math.hypot(dx, dz) || 1;
        const hx = dx / len;
        const hz = dz / len;

        if (aiState === 'FLANK') {
          // Angle 32 deg laterally around prey
          const side = (a.number % 2 === 0 ? 1 : -1) * 0.54;
          steerX += (hx - hz * side) * (1.2 + huntUtility * 0.25);
          steerZ += (hz + hx * side) * (1.2 + huntUtility * 0.25);
        } else {
          const huntMult = aiState === 'EVADE' ? 0.35 : 1.35 + huntUtility * 0.3;
          steerX += hx * huntMult;
          steerZ += hz * huntMult;
        }
      }

      // Evasion steering
      const evadeLen = Math.hypot(evadeX, evadeZ);
      if (evadeLen > 0.001) {
        const evadeMult =
          aiState === 'EVADE'
            ? 2.25
            : aiState === 'CLUTCH_DUEL'
              ? 1.15
              : 1.25 * tactic.evadeWeight;
        steerX += (evadeX / evadeLen) * evadeMult;
        steerZ += (evadeZ / evadeLen) * evadeMult;
      }

      // Regrouping / formation cohesion
      if (aiState === 'REGROUP' && centroids[a.faction].count > 1) {
        const cx = centroids[a.faction].x - a.x;
        const cz = centroids[a.faction].z - a.z;
        const cLen = Math.hypot(cx, cz) || 1;
        steerX += (cx / cLen) * 1.1;
        steerZ += (cz / cLen) * 1.1;
      } else if (nearbyAllies > 0 && tactic.cohesionWeight > 1.0) {
        const aLen = Math.hypot(allyX, allyZ) || 1;
        steerX += (allyX / aLen) * 0.35 * (tactic.cohesionWeight - 0.8);
        steerZ += (allyZ / aLen) * 0.35 * (tactic.cohesionWeight - 0.8);
      }

      // Ally separation so athletes don't stack
      steerX += sepX * 1.45;
      steerZ += sepZ * 1.45;

      // Soft arena wall avoidance
      const margin = 4.2;
      if (a.x < -ARENA_HALF_W + margin) {
        steerX += ((-ARENA_HALF_W + margin - a.x) / margin) * 2.6;
      } else if (a.x > ARENA_HALF_W - margin) {
        steerX -= ((a.x - (ARENA_HALF_W - margin)) / margin) * 2.6;
      }
      if (a.z < -ARENA_HALF_D + margin) {
        steerZ += ((-ARENA_HALF_D + margin - a.z) / margin) * 2.6;
      } else if (a.z > ARENA_HALF_D - margin) {
        steerZ -= ((a.z - (ARENA_HALF_D - margin)) / margin) * 2.6;
      }

      // Overtime ring inward pull
      if (this.overtimeActive) {
        const distCenter = Math.hypot(a.x, a.z);
        if (distCenter > this.overtimeRadius - 2.2) {
          const pull = (distCenter - (this.overtimeRadius - 2.2)) * 1.35;
          steerX -= (a.x / (distCenter || 1)) * pull;
          steerZ -= (a.z / (distCenter || 1)) * pull;
        }
      }

      // Subtle dynamic juke noise so chases look lifelike
      const wave = Math.sin(this.clock * 2.3 + a.number * 1.7) * 0.16;
      steerX += wave;
      steerZ += Math.cos(this.clock * 1.9 + a.number * 2.1) * 0.16;

      // Normalize desired velocity
      const steerMag = Math.hypot(steerX, steerZ);
      let dirX = steerMag > 0.001 ? steerX / steerMag : Math.cos(a.facing);
      let dirZ = steerMag > 0.001 ? steerZ / steerMag : Math.sin(a.facing);

      // Stamina & Sprint logic
      const wantsSprint =
        (aiState === 'EVADE' && nearestPredDist < 8.5) ||
        (aiState === 'HUNT' && nearestPreyDist < 9.5) ||
        aiState === 'CLUTCH_DUEL' ||
        dominantDuelist === a.faction;

      if (wantsSprint && a.stamina > tactic.sprintThreshold * 0.5) {
        a.sprinting = true;
        const drain = (24 - profile.attributes.stamina * 0.12) * clampedDt;
        a.stamina = Math.max(0, a.stamina - drain);
      } else {
        a.sprinting = false;
        const regen = (11 + profile.attributes.stamina * 0.1) * clampedDt;
        a.stamina = Math.min(100, a.stamina + regen);
      }

      // Compute speed (m/s)
      const baseSpeed = 5.4 + (profile.attributes.speed / 100) * 3.1;
      const sprintBonus = a.sprinting ? 1.24 : 1.0;
      const clutchBonus =
        outnumbered || this.overtimeActive ? 1 + attrClutch * 0.08 : 1.0;
      const pursuitLockBonus = dominantDuelist === a.faction ? 1.28 : 1.0;
      const targetSpeed = baseSpeed * sprintBonus * clutchBonus * pursuitLockBonus;

      const accel = 5.5 + (profile.attributes.agility / 100) * 7.5;
      const blend = 1 - Math.exp(-accel * clampedDt);
      a.vx += (dirX * targetSpeed - a.vx) * blend;
      a.vz += (dirZ * targetSpeed - a.vz) * blend;

      a.x += a.vx * clampedDt;
      a.z += a.vz * clampedDt;

      // Hard pitch clamp
      const boundX = ARENA_HALF_W - 0.9;
      const boundZ = ARENA_HALF_D - 0.9;
      if (a.x < -boundX) {
        a.x = -boundX;
        a.vx = Math.abs(a.vx) * 0.4;
      } else if (a.x > boundX) {
        a.x = boundX;
        a.vx = -Math.abs(a.vx) * 0.4;
      }
      if (a.z < -boundZ) {
        a.z = -boundZ;
        a.vz = Math.abs(a.vz) * 0.4;
      } else if (a.z > boundZ) {
        a.z = boundZ;
        a.vz = -Math.abs(a.vz) * 0.4;
      }

      if (this.overtimeActive) {
        const dCenter = Math.hypot(a.x, a.z);
        if (dCenter > this.overtimeRadius) {
          const clampScale = this.overtimeRadius / dCenter;
          a.x *= clampScale;
          a.z *= clampScale;
        }
      }

      const speedNow = Math.hypot(a.vx, a.vz);
      if (speedNow > 0.25) {
        const desiredFacing = Math.atan2(a.vx, a.vz);
        let diff = desiredFacing - a.facing;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        a.facing += diff * Math.min(1, clampedDt * 11);
        a.stridePhase += speedNow * clampedDt * 2.15;
      }
    }

    // 2. Simultaneous collision & elimination checks
    const newEliminations: EliminationEvent[] = [];
    const elimRadiusSq = ELIM_RADIUS * ELIM_RADIUS;

    for (let i = 0; i < this.athletes.length; i++) {
      const a = this.athletes[i];
      if (!a.alive) continue;

      for (let j = i + 1; j < this.athletes.length; j++) {
        const b = this.athletes[j];
        if (!b.alive) continue;
        if (a.faction === b.faction) continue;

        const dx = a.x - b.x;
        const dz = a.z - b.z;
        const dSq = dx * dx + dz * dz;
        if (dSq > elimRadiusSq) continue;

        let killer: LiveAthleteState | null = null;
        let victim: LiveAthleteState | null = null;
        if (beats(a.faction, b.faction)) {
          killer = a;
          victim = b;
        } else if (beats(b.faction, a.faction)) {
          killer = b;
          victim = a;
        }

        if (killer && victim) {
          victim.alive = false;
          victim.eliminatedAt = this.clock;
          victim.eliminatedBy = killer.id;
          victim.hitFlash = 1.0;

          killer.matchElims += 1;
          killer.attackAnim = 1.0;
          killer.stamina = Math.min(100, killer.stamina + 18); // adrenaline surge

          const remaining = this.getAliveCounts();
          const wasClutch =
            remaining[killer.faction] <= 3 || this.overtimeActive;
          if (wasClutch) killer.clutchElims += 1;

          // Record faction elimination order when a faction hits 0
          if (
            remaining[victim.faction] === 0 &&
            !this.factionEliminationOrder.includes(victim.faction)
          ) {
            this.factionEliminationOrder.push(victim.faction);
          }

          this.crowdHype = Math.min(
            100,
            this.crowdHype + (remaining[victim.faction] === 0 ? 28 : 11),
          );

          this.elimCounter += 1;
          const ev: EliminationEvent = {
            id: `${this.matchId}_e${this.elimCounter}`,
            time: this.clock,
            killerId: killer.id,
            killerName: killer.name,
            killerFaction: killer.faction,
            victimId: victim.id,
            victimName: victim.name,
            victimFaction: victim.faction,
            x: victim.x,
            z: victim.z,
            wasClutch,
            killerMatchElims: killer.matchElims,
            remainingCounts: remaining,
          };
          this.eliminationsLog.push(ev);
          newEliminations.push(ev);
        }
      }
    }

    // Check victory condition
    const finalCounts = this.getAliveCounts();
    const survivingFactions = FACTION_LIST.filter((f) => finalCounts[f] > 0);
    if (survivingFactions.length <= 1) {
      this.finished = true;
      this.winner = survivingFactions[0] ?? 'rock';
      this.crowdHype = 100;
    }

    return {
      newEliminations,
      finished: this.finished,
      winner: this.winner,
    };
  }

  public buildArchiveRecord(
    simulatedOffline: boolean,
    postMatchSummary: string[],
  ): MatchArchiveRecord {
    const finalCounts = this.getAliveCounts();
    const elimCounts = this.getEliminationCounts();
    const winner: FactionId = this.winner ?? 'rock';

    // Determine 2nd and 3rd place from elimination order
    const losers = FACTION_LIST.filter((f) => f !== winner);
    const thirdPlace =
      this.factionEliminationOrder[0] && this.factionEliminationOrder[0] !== winner
        ? this.factionEliminationOrder[0]
        : losers[0];
    const runnerUp = losers.find((f) => f !== thirdPlace) ?? losers[1];

    // Score fantasy points per athlete and find MVP
    const performers = this.athletes.map((a) => {
      const survived = a.alive;
      const winBonus = a.faction === winner ? 8 : 0;
      const survivalBonus = survived ? 10 : Math.floor((a.eliminatedAt ?? 0) / 8);
      const elimPts = a.matchElims * 6;
      const clutchPts = a.clutchElims * 4;
      const fantasyPoints = elimPts + survivalBonus + winBonus + clutchPts;
      return {
        athleteId: a.id,
        name: a.name,
        faction: a.faction,
        eliminations: a.matchElims,
        survived,
        fantasyPoints,
      };
    });

    performers.sort((a, b) => {
      if (b.fantasyPoints !== a.fantasyPoints) return b.fantasyPoints - a.fantasyPoints;
      return b.eliminations - a.eliminations;
    });

    const mvp = performers[0];

    // Turning point description
    const firstWipe = this.factionEliminationOrder[0];
    const wipeEvent = this.eliminationsLog.find(
      (e) => e.remainingCounts[e.victimFaction] === 0,
    );
    const turningPoint = wipeEvent
      ? `At ${wipeEvent.time.toFixed(1)}s, ${wipeEvent.killerName} (${FACTIONS[wipeEvent.killerFaction].name}) eliminated the final ${FACTIONS[wipeEvent.victimFaction].name} athlete, tilting the endgame in favor of ${FACTIONS[winner].teamName}.`
      : firstWipe
        ? `${FACTIONS[firstWipe].teamName} fell first, allowing ${FACTIONS[winner].teamName} to control the closing phase.`
        : `${FACTIONS[winner].teamName} executed ${TACTIC_PROFILES[this.tactics[winner]].label} cleanly through the final whistle.`;

    const headline = `${FACTIONS[winner].teamName} Claim S${this.season} W${this.week} Victory Behind ${mvp.name}'s ${mvp.eliminations}-Elimination Showcase`;

    return {
      id: this.matchId,
      season: this.season,
      week: this.week,
      matchInWeek: this.matchInWeek,
      timestamp: Date.now(),
      simulatedOffline,
      winner,
      runnerUp,
      thirdPlace,
      durationSeconds: Number(this.clock.toFixed(1)),
      overtimeTriggered: this.overtimeActive,
      finalCounts,
      eliminationsByFaction: elimCounts,
      tacticsUsed: { ...this.tactics },
      mvp,
      turningPoint,
      headline,
      postMatchSummary,
      topPerformers: performers.slice(0, 6),
    };
  }
}

/**
 * Runs a full 33-athlete 3-way match headlessly at fixed 30Hz physics
 * for instant offline catch-up simulation.
 */
export function runHeadlessMatch(
  matchId: string,
  season: number,
  week: number,
  matchInWeek: number,
  profiles: AthleteProfile[],
  coaches: Record<FactionId, CoachState>,
): { sim: BattleSimulation; archive: MatchArchiveRecord } {
  const sim = new BattleSimulation(
    matchId,
    season,
    week,
    matchInWeek,
    profiles,
    coaches,
  );
  const dt = 1 / 30;
  let guard = 0;
  while (!sim.finished && guard < 3600) {
    sim.step(dt);
    guard += 1;
  }
  const archive = sim.buildArchiveRecord(true, [
    `Offline simulation completed in ${sim.clock.toFixed(1)}s with ${FACTIONS[sim.winner ?? 'rock'].teamName} standing last.`,
  ]);
  return { sim, archive };
}

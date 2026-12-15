import {
  FactionActivePlayMetrics,
  FactionId,
  IndirectAssistChainType,
  IndirectAssistRecord,
  LiveAthleteState,
  RefereeEvent,
  RefereeEventType,
  StrategicDoctrineId,
} from '../../types/league';
import { createZeroDoctrineRecord } from './coachAI';
import { FACTION_LIST, FACTIONS } from './leagueData';

/**
 * Observation-only Active Play Engagement Monitor + Interaction-Chain Indirect Assist Tracker.
 *
 * Design guarantees:
 * 1. 100% deterministic, zero RNG, canonical-order-invariant.
 * 2. Observation-only: NEVER mutates athlete velocities, stamina, collisions, or scoring.
 * 3. Distinguishes meaningful tactical restraint (e.g., protecting low prey count against active
 *    predators) from prolonged disengagement or running in circles.
 * 4. Indirect Assists require a documented multi-tick physical interaction chain (pursuit duration,
 *    heading deflection/movement change, and interception distance reduction) within a bounded
 *    time window prior to the elimination event, preventing duplicate or win-collinear credit.
 */

export interface AthletePosSnap {
  x: number;
  z: number;
  vx: number;
  vz: number;
}

export interface MonitorFactionContext {
  doctrine: StrategicDoctrineId;
  preyPreservation: number;
  predatorThreat: number;
  ownCount: number;
  predCount: number;
  preyCount: number;
  distPreyToPred: number;
}

interface AthleteMotionHistory {
  samples: Array<{ time: number; x: number; z: number; heading: number; speed: number }>;
  ignoredWindowSeconds: number;
  ignoredCooldownUntil: number;
}

interface FactionMonitorState {
  meaningfulPursuitTicks: number;
  necessaryEvasionTicks: number;
  successfulBaitTicks: number;
  screeningTicks: number;
  tacticalRepositioningTicks: number;
  opponentMovementShiftTicks: number;
  validRestraintTicks: number;
  safeOpportunitiesIgnored: number;
  continuousDisengagementSeconds: number;
  continuousActiveRecoverySeconds: number;
  longestInactivePeriodSeconds: number;
  totalInactiveSeconds: number;
  passivityWarnings: number;
  engagementOrders: number;
  warningsCleared: number;
  status: RefereeEventType;
}

interface InteractionChainState {
  assistingFaction: FactionId;
  chainType: IndirectAssistChainType;
  initiatingAthleteId: string;
  initiatingAthleteName: string;
  pursuingPredatorId: string;
  pursuingPredatorName: string;
  preyAthleteId: string;
  preyAthleteName: string;
  doctrine: StrategicDoctrineId;
  startedAt: number;
  lastActiveAt: number;
  sustainedSeconds: number;
  initialHeadingRad: number;
  maxHeadingChangeRad: number;
  initialInterceptDist: number;
  minInterceptDist: number;
}

// Documented thresholds for observational referee warnings
const PASSIVITY_WARNING_SECONDS = 6.0;
const ENGAGEMENT_ORDER_SECONDS = 11.0;
const WARNING_CLEAR_ACTIVE_SECONDS = 1.5;

// Documented attribution rules for Indirect Assists (observed facilitation)
const BAIT_CHAIN_MIN_PURSUIT_SEC = 0.65; // >= ~20 ticks of active predator pursuit of bait runner
const BAIT_CHAIN_MIN_REDUCTION_M = 3.2; // predator genuinely drawn >= 3.2m closer to prey during chain
const BAIT_CHAIN_MIN_HEADING_RAD = 0.24; // >= ~13.8 deg predator heading shift during lure
const BAIT_CHAIN_WINDOW_SEC = 3.5;

const HERD_CHAIN_MIN_PRESSURE_SEC = 0.65; // >= ~20 ticks of active behind-prey herding pressure
const HERD_CHAIN_MIN_REDUCTION_M = 3.2; // pressured prey driven >= 3.2m closer to predator during chain
const HERD_CHAIN_MIN_HEADING_RAD = 0.2; // >= ~11.5 deg prey heading shift under herding pressure
const HERD_CHAIN_WINDOW_SEC = 3.2;

function angleDiffRad(a: number, b: number): number {
  let d = a - b;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return Math.abs(d);
}

function createInitialFactionMonitor(): FactionMonitorState {
  return {
    meaningfulPursuitTicks: 0,
    necessaryEvasionTicks: 0,
    successfulBaitTicks: 0,
    screeningTicks: 0,
    tacticalRepositioningTicks: 0,
    opponentMovementShiftTicks: 0,
    validRestraintTicks: 0,
    safeOpportunitiesIgnored: 0,
    continuousDisengagementSeconds: 0,
    continuousActiveRecoverySeconds: 0,
    longestInactivePeriodSeconds: 0,
    totalInactiveSeconds: 0,
    passivityWarnings: 0,
    engagementOrders: 0,
    warningsCleared: 0,
    status: 'PLAY_ON',
  };
}

export class ActivePlayAndAssistTracker {
  private readonly matchId: string;
  private refEventCounter = 0;
  private assistCounter = 0;

  private motionHistory = new Map<string, AthleteMotionHistory>();
  private factionState: Record<FactionId, FactionMonitorState> = {
    rock: createInitialFactionMonitor(),
    paper: createInitialFactionMonitor(),
    scissors: createInitialFactionMonitor(),
  };
  public refereeEvents: RefereeEvent[] = [];

  // Active interaction chains keyed by `${chainType}:${assistingFaction}:${predId}:${preyId}`
  private activeChains = new Map<string, InteractionChainState>();
  // Prevent duplicate assist credit on the same eliminated predator
  private creditedVictimIds = new Set<string>();
  public indirectAssistRecords: IndirectAssistRecord[] = [];
  public indirectAssists: Record<FactionId, number> = {
    rock: 0,
    paper: 0,
    scissors: 0,
  };
  public indirectAssistsByDoctrine: Record<
    FactionId,
    Record<StrategicDoctrineId, number>
  > = {
    rock: createZeroDoctrineRecord(),
    paper: createZeroDoctrineRecord(),
    scissors: createZeroDoctrineRecord(),
  };

  constructor(matchId: string) {
    this.matchId = matchId;
  }

  /**
   * Updates the observation-only engagement monitor and interaction-chain trackers
   * for one fixed simulation timestep.
   */
  public observeTick(
    clock: number,
    dt: number,
    timeSinceLastElim: number,
    canonicalAthletes: readonly LiveAthleteState[],
    posSnapshot: ReadonlyMap<string, AthletePosSnap>,
    contexts: Record<FactionId, MonitorFactionContext>,
  ): void {
    // 1. Update rolling 2.0s motion history for every alive athlete (used for circle-rejection & heading shifts)
    const aliveByFaction: Record<FactionId, LiveAthleteState[]> = {
      rock: [],
      paper: [],
      scissors: [],
    };
    for (const a of canonicalAthletes) {
      if (!a.alive) continue;
      aliveByFaction[a.faction].push(a);

      const snap = posSnapshot.get(a.id);
      const x = snap ? snap.x : a.x;
      const z = snap ? snap.z : a.z;
      const vx = snap ? snap.vx : a.vx;
      const vz = snap ? snap.vz : a.vz;
      const speed = Math.hypot(vx, vz);
      const heading = speed > 0.2 ? Math.atan2(vx, vz) : a.facing;

      let hist = this.motionHistory.get(a.id);
      if (!hist) {
        hist = { samples: [], ignoredWindowSeconds: 0, ignoredCooldownUntil: 0 };
        this.motionHistory.set(a.id, hist);
      }
      // Store sample every ~0.1s (3 ticks) to keep overhead minimal while tracking chord vs arc
      const last = hist.samples[hist.samples.length - 1];
      if (!last || clock - last.time >= 0.095) {
        hist.samples.push({ time: clock, x, z, heading, speed });
        while (hist.samples.length > 0 && clock - hist.samples[0].time > 2.2) {
          hist.samples.shift();
        }
      }
    }

    // 2. Evaluate each surviving faction's active play & interaction chains
    for (const faction of FACTION_LIST) {
      const ctx = contexts[faction];
      const own = aliveByFaction[faction];
      if (own.length === 0) continue;

      const preyFaction = FACTIONS[faction].prey;
      const predFaction = FACTIONS[faction].predator;
      const preys = aliveByFaction[preyFaction];
      const preds = aliveByFaction[predFaction];
      const st = this.factionState[faction];

      let pursuitCount = 0;
      let evasionCount = 0;
      let baitActiveCount = 0;
      let screeningCount = 0;
      let repositioningCount = 0;
      let opponentShiftCount = 0;

      let minOwnPredDist = Infinity;
      let minOwnPreyDist = Infinity;

      for (const a of own) {
        const aSnap = posSnapshot.get(a.id)!;
        const aSpeed = Math.hypot(aSnap.vx, aSnap.vz);

        // Find nearest prey and nearest predator for this athlete
        let nearestPrey: LiveAthleteState | null = null;
        let nearestPreyDist = Infinity;
        for (const y of preys) {
          const ySnap = posSnapshot.get(y.id)!;
          const d = Math.hypot(ySnap.x - aSnap.x, ySnap.z - aSnap.z);
          if (d < nearestPreyDist) {
            nearestPreyDist = d;
            nearestPrey = y;
          }
        }
        if (nearestPreyDist < minOwnPreyDist) minOwnPreyDist = nearestPreyDist;

        let nearestPred: LiveAthleteState | null = null;
        let nearestPredDist = Infinity;
        for (const p of preds) {
          const pSnap = posSnapshot.get(p.id)!;
          const d = Math.hypot(pSnap.x - aSnap.x, pSnap.z - aSnap.z);
          if (d < nearestPredDist) {
            nearestPredDist = d;
            nearestPred = p;
          }
        }
        if (nearestPredDist < minOwnPredDist) minOwnPredDist = nearestPredDist;

        // A. Check circular / arbitrary movement rejection over rolling 1.5-2.0s window
        const hist = this.motionHistory.get(a.id)!;
        let isRunningInCircles = false;
        let hasNetDisplacement = false;
        if (hist.samples.length >= 6) {
          const first = hist.samples[0];
          const last = hist.samples[hist.samples.length - 1];
          const chord = Math.hypot(last.x - first.x, last.z - first.z);
          let pathLen = 0;
          for (let k = 1; k < hist.samples.length; k++) {
            pathLen += Math.hypot(
              hist.samples[k].x - hist.samples[k - 1].x,
              hist.samples[k].z - hist.samples[k - 1].z,
            );
          }
          if (pathLen > 3.5 && chord < pathLen * 0.42) {
            isRunningInCircles = true;
          }
          if (chord >= 3.0 && !isRunningInCircles) {
            hasNetDisplacement = true;
          }
        }

        // B. Meaningful pursuit: actually closing distance toward prey (not circling)
        if (nearestPrey && nearestPreyDist <= 13.5 && aSpeed > 1.5 && !isRunningInCircles) {
          const ySnap = posSnapshot.get(nearestPrey.id)!;
          const toYX = ySnap.x - aSnap.x;
          const toYZ = ySnap.z - aSnap.z;
          const d = nearestPreyDist || 1;
          const closingVel =
            ((aSnap.vx - ySnap.vx) * toYX + (aSnap.vz - ySnap.vz) * toYZ) / d;
          const align = (aSnap.vx * toYX + aSnap.vz * toYZ) / (aSpeed * d);
          if (align > 0.55 && (closingVel > 0.85 || nearestPreyDist < 4.8)) {
            pursuitCount += 1;
          }
        }

        // C. Necessary evasion: genuinely threatened by a close predator and moving away/laterally
        if (nearestPred && nearestPredDist <= 7.8 && aSpeed > 1.2) {
          const pSnap = posSnapshot.get(nearestPred.id)!;
          const awayX = aSnap.x - pSnap.x;
          const awayZ = aSnap.z - pSnap.z;
          const d = nearestPredDist || 1;
          const evadeAlign = (aSnap.vx * awayX + aSnap.vz * awayZ) / (aSpeed * d);
          if (evadeAlign > 0.15 || nearestPredDist < 5.2) {
            evasionCount += 1;
          }
        }

        // D. Screening: positioning prey cleanly between self and an approaching predator
        if (
          nearestPrey &&
          nearestPred &&
          nearestPredDist <= 13.5 &&
          nearestPreyDist <= 11.5
        ) {
          const ySnap = posSnapshot.get(nearestPrey.id)!;
          const pSnap = posSnapshot.get(nearestPred.id)!;
          const syX = aSnap.x - ySnap.x;
          const syZ = aSnap.z - ySnap.z;
          const ypX = ySnap.x - pSnap.x;
          const ypZ = ySnap.z - pSnap.z;
          const syL = Math.hypot(syX, syZ) || 1;
          const ypL = Math.hypot(ypX, ypZ) || 1;
          const shieldAlign = (syX * ypX + syZ * ypZ) / (syL * ypL);
          if (shieldAlign > 0.42) {
            screeningCount += 1;
          }
        }

        // E. Successful baiting & strict Bait Interaction Chain tracking
        if (
          a.tacticalRole === 'bait_runner' &&
          nearestPred &&
          nearestPredDist <= 10.8 &&
          preys.length > 0
        ) {
          const pSnap = posSnapshot.get(nearestPred.id)!;
          const pSpd = Math.hypot(pSnap.vx, pSnap.vz);
          if (pSpd > 1.2) {
            const toBaitX = aSnap.x - pSnap.x;
            const toBaitZ = aSnap.z - pSnap.z;
            const dPB = nearestPredDist || 1;
            const predChasingBait =
              (pSnap.vx * toBaitX + pSnap.vz * toBaitZ) / (pSpd * dPB);

            if (predChasingBait > 0.48) {
              // Find the relevant prey athlete closest to the predator/bait corridor
              let bestPrey: LiveAthleteState | null = null;
              let bestPredPreyDist = Infinity;
              for (const y of preys) {
                const ySnap = posSnapshot.get(y.id)!;
                const dPY = Math.hypot(pSnap.x - ySnap.x, pSnap.z - ySnap.z);
                if (dPY < bestPredPreyDist) {
                  bestPredPreyDist = dPY;
                  bestPrey = y;
                }
              }

              if (bestPrey && bestPredPreyDist <= 19.5) {
                const ySnap = posSnapshot.get(bestPrey.id)!;
                const toPreyFromBaitX = ySnap.x - aSnap.x;
                const toPreyFromBaitZ = ySnap.z - aSnap.z;
                const dBY = Math.hypot(toPreyFromBaitX, toPreyFromBaitZ) || 1;
                const baitMovingToPrey =
                  aSpeed > 1.0
                    ? (aSnap.vx * toPreyFromBaitX + aSnap.vz * toPreyFromBaitZ) /
                      (aSpeed * dBY)
                    : 0;
                const predHeadingToPrey =
                  (pSnap.vx * (ySnap.x - pSnap.x) + pSnap.vz * (ySnap.z - pSnap.z)) /
                  (pSpd * (bestPredPreyDist || 1));

                if (baitMovingToPrey > 0.32 && predHeadingToPrey > 0.25) {
                  baitActiveCount += 1;
                  this.recordChainTick(
                    'bait_lure',
                    faction,
                    a,
                    nearestPred,
                    bestPrey,
                    ctx.doctrine,
                    clock,
                    dt,
                    Math.atan2(pSnap.vx, pSnap.vz),
                    bestPredPreyDist,
                  );
                }
              }
            }
          }
        }

        // F. Strict Herding Interaction Chain tracking (active behind-prey pressure driving prey toward predator)
        if (
          nearestPrey &&
          preds.length > 0 &&
          nearestPreyDist <= 8.8 &&
          (ctx.doctrine === 'sandwich' || a.tacticalRole === 'pressure_runner')
        ) {
          const ySnap = posSnapshot.get(nearestPrey.id)!;
          const ySpd = Math.hypot(ySnap.vx, ySnap.vz);
          let closestPredToPrey: LiveAthleteState | null = null;
          let dPreyPred = Infinity;
          for (const p of preds) {
            const pSnap = posSnapshot.get(p.id)!;
            const d = Math.hypot(pSnap.x - ySnap.x, pSnap.z - ySnap.z);
            if (d < dPreyPred) {
              dPreyPred = d;
              closestPredToPrey = p;
            }
          }
          if (closestPredToPrey && dPreyPred <= 17.5 && ySpd > 1.0) {
            const pSnap = posSnapshot.get(closestPredToPrey.id)!;
            const ayX = aSnap.x - ySnap.x;
            const ayZ = aSnap.z - ySnap.z;
            const ypX = ySnap.x - pSnap.x;
            const ypZ = ySnap.z - pSnap.z;
            const ayL = Math.hypot(ayX, ayZ) || 1;
            const ypL = Math.hypot(ypX, ypZ) || 1;
            const behindPreyAlign = (ayX * ypX + ayZ * ypZ) / (ayL * ypL);
            // Prey actively driven toward predator
            const preyTowardPred =
              (ySnap.vx * (pSnap.x - ySnap.x) + ySnap.vz * (pSnap.z - ySnap.z)) /
              (ySpd * (dPreyPred || 1));

            if (behindPreyAlign > 0.48 && preyTowardPred > 0.42) {
              this.recordChainTick(
                'herding_pressure',
                faction,
                a,
                closestPredToPrey,
                nearestPrey,
                ctx.doctrine,
                clock,
                dt,
                Math.atan2(ySnap.vx, ySnap.vz),
                dPreyPred,
              );
            }
          }
        }

        // G. Tactical repositioning (purposeful non-circular displacement within tactical engagement band)
        if (
          hasNetDisplacement &&
          (nearestPreyDist <= 19.0 || nearestPredDist <= 19.0) &&
          (ctx.doctrine === 'sandwich' ||
            ctx.doctrine === 'bait' ||
            ctx.doctrine === 'betrayal' ||
            ctx.doctrine === 'living_shield' ||
            ctx.doctrine === 'total_execution' ||
            a.tacticalRole === 'flanker' ||
            a.tacticalRole === 'bait_runner' ||
            a.tacticalRole === 'interceptor')
        ) {
          repositioningCount += 1;
        }

        // H. Opponent movement shift caused in our vicinity (heading delta >= 20 deg over ~0.5s)
        const checkOpponentShift = (opp: LiveAthleteState | null, oppDist: number) => {
          if (!opp || oppDist > 13.5) return false;
          const oppHist = this.motionHistory.get(opp.id);
          if (!oppHist || oppHist.samples.length < 4) return false;
          const cur = oppHist.samples[oppHist.samples.length - 1];
          const prev = oppHist.samples[Math.max(0, oppHist.samples.length - 5)];
          return (
            cur.speed > 1.2 &&
            prev.speed > 1.2 &&
            angleDiffRad(cur.heading, prev.heading) >= 0.35
          );
        };
        if (
          checkOpponentShift(nearestPrey, nearestPreyDist) ||
          checkOpponentShift(nearestPred, nearestPredDist)
        ) {
          opponentShiftCount += 1;
        }

        // I. Safe engagement opportunities ignored
        const safeOpportunity =
          nearestPrey !== null &&
          nearestPreyDist <= 8.5 &&
          (ctx.predCount === 0 ||
            (ctx.preyCount >= 4 &&
              nearestPredDist >= 14.0 &&
              ctx.preyPreservation < 0.45));

        if (safeOpportunity && nearestPrey) {
          const ySnap = posSnapshot.get(nearestPrey.id)!;
          const toYX = ySnap.x - aSnap.x;
          const toYZ = ySnap.z - aSnap.z;
          const d = nearestPreyDist || 1;
          const align =
            aSpeed > 0.5 ? (aSnap.vx * toYX + aSnap.vz * toYZ) / (aSpeed * d) : 0;
          if (align < 0.05) {
            hist.ignoredWindowSeconds += dt;
            if (
              hist.ignoredWindowSeconds >= 1.5 &&
              clock >= hist.ignoredCooldownUntil
            ) {
              st.safeOpportunitiesIgnored += 1;
              hist.ignoredWindowSeconds = 0;
              hist.ignoredCooldownUntil = clock + 4.0;
            }
          } else {
            hist.ignoredWindowSeconds = Math.max(0, hist.ignoredWindowSeconds - dt * 2);
          }
        } else {
          hist.ignoredWindowSeconds = Math.max(0, hist.ignoredWindowSeconds - dt * 2);
        }
      }

      // Accumulate faction-level engagement ticks
      const activePursuit = pursuitCount >= Math.max(1, Math.ceil(own.length * 0.2));
      const activeEvasion = evasionCount >= 1;
      const activeBait = baitActiveCount >= 1;
      const activeScreening = screeningCount >= Math.max(2, Math.ceil(own.length * 0.28));
      const activeReposition =
        repositioningCount >= Math.max(2, Math.ceil(own.length * 0.4));
      const activeOpponentShift = opponentShiftCount >= Math.max(1, Math.ceil(own.length * 0.2));

      if (activePursuit) st.meaningfulPursuitTicks += 1;
      if (activeEvasion) st.necessaryEvasionTicks += 1;
      if (activeBait) st.successfulBaitTicks += 1;
      if (activeScreening) st.screeningTicks += 1;
      if (activeReposition) st.tacticalRepositioningTicks += 1;
      if (activeOpponentShift) st.opponentMovementShiftTicks += 1;

      // Distinguish valid temporary tactical restraint from prolonged disengagement / stalemate
      const validTacticalRestraint =
        ctx.predCount > 0 &&
        ctx.preyCount > 0 &&
        timeSinceLastElim <= 7.0 &&
        ((ctx.preyCount <= 2 &&
          ctx.predCount >= 2 &&
          (minOwnPreyDist <= 15.5 || minOwnPredDist <= 16.5)) ||
          (ctx.distPreyToPred <= 9.5 &&
            timeSinceLastElim <= 4.5 &&
            st.continuousDisengagementSeconds < 4.5));

      if (validTacticalRestraint) {
        st.validRestraintTicks += 1;
      }

      const engagedThisTick =
        activePursuit ||
        activeEvasion ||
        activeBait ||
        activeScreening ||
        (activeReposition && activeOpponentShift && timeSinceLastElim <= 8.0) ||
        validTacticalRestraint;

      // Only evaluate passivity once opening 2.0s deployment settles and >= 2 factions are active
      const canEvaluatePassivity =
        clock >= 2.0 && (ctx.predCount > 0 || ctx.preyCount > 0);

      if (!canEvaluatePassivity || engagedThisTick) {
        if (st.status === 'PASSIVITY_WARNING' || st.status === 'ENGAGEMENT_ORDER') {
          st.continuousActiveRecoverySeconds += dt;
          if (st.continuousActiveRecoverySeconds >= WARNING_CLEAR_ACTIVE_SECONDS) {
            st.warningsCleared += 1;
            st.status = 'WARNING_CLEARED';
            st.continuousDisengagementSeconds = 0;
            st.continuousActiveRecoverySeconds = 0;
            this.emitRefereeEvent(
              clock,
              faction,
              'WARNING_CLEARED',
              0,
              ctx.doctrine,
              `${FACTIONS[faction].name} resumed meaningful tactical engagement; passivity notice cleared.`,
            );
            st.status = 'PLAY_ON';
          }
        } else {
          st.continuousDisengagementSeconds = Math.max(
            0,
            st.continuousDisengagementSeconds - dt * 1.5,
          );
          st.continuousActiveRecoverySeconds = 0;
        }
      } else {
        st.continuousActiveRecoverySeconds = 0;
        st.continuousDisengagementSeconds += dt;
        st.totalInactiveSeconds += dt;
        if (st.continuousDisengagementSeconds > st.longestInactivePeriodSeconds) {
          st.longestInactivePeriodSeconds = st.continuousDisengagementSeconds;
        }

        if (
          st.status === 'PLAY_ON' &&
          st.continuousDisengagementSeconds >= PASSIVITY_WARNING_SECONDS
        ) {
          st.status = 'PASSIVITY_WARNING';
          st.passivityWarnings += 1;
          this.emitRefereeEvent(
            clock,
            faction,
            'PASSIVITY_WARNING',
            st.continuousDisengagementSeconds,
            ctx.doctrine,
            `${FACTIONS[faction].name} disengaged for ${st.continuousDisengagementSeconds.toFixed(1)}s without active pursuit, baiting, screening, or valid restraint.`,
          );
        } else if (
          st.status === 'PASSIVITY_WARNING' &&
          st.continuousDisengagementSeconds >= ENGAGEMENT_ORDER_SECONDS
        ) {
          st.status = 'ENGAGEMENT_ORDER';
          st.engagementOrders += 1;
          this.emitRefereeEvent(
            clock,
            faction,
            'ENGAGEMENT_ORDER',
            st.continuousDisengagementSeconds,
            ctx.doctrine,
            `${FACTIONS[faction].name} reached ${st.continuousDisengagementSeconds.toFixed(1)}s of continuous disengagement (observation-only order).`,
          );
        }
      }
    }

    // 3. Prune expired interaction chains outside their attribution windows
    for (const [key, chain] of this.activeChains.entries()) {
      const maxWindow =
        chain.chainType === 'bait_lure'
          ? BAIT_CHAIN_WINDOW_SEC
          : HERD_CHAIN_WINDOW_SEC;
      if (clock - chain.lastActiveAt > maxWindow) {
        this.activeChains.delete(key);
      }
    }
  }

  private recordChainTick(
    chainType: IndirectAssistChainType,
    assistingFaction: FactionId,
    initiator: LiveAthleteState,
    predator: LiveAthleteState,
    prey: LiveAthleteState,
    doctrine: StrategicDoctrineId,
    clock: number,
    dt: number,
    trackedHeadingRad: number,
    interceptDist: number,
  ): void {
    const key = `${chainType}:${assistingFaction}:${predator.id}:${prey.id}`;
    const existing = this.activeChains.get(key);
    if (!existing || clock - existing.lastActiveAt > 1.2) {
      this.activeChains.set(key, {
        assistingFaction,
        chainType,
        initiatingAthleteId: initiator.id,
        initiatingAthleteName: initiator.name,
        pursuingPredatorId: predator.id,
        pursuingPredatorName: predator.name,
        preyAthleteId: prey.id,
        preyAthleteName: prey.name,
        doctrine,
        startedAt: clock,
        lastActiveAt: clock,
        sustainedSeconds: dt,
        initialHeadingRad: trackedHeadingRad,
        maxHeadingChangeRad: 0,
        initialInterceptDist: interceptDist,
        minInterceptDist: interceptDist,
      });
      return;
    }

    existing.lastActiveAt = clock;
    existing.sustainedSeconds += dt;
    existing.doctrine = doctrine;
    const hDiff = angleDiffRad(trackedHeadingRad, existing.initialHeadingRad);
    if (hDiff > existing.maxHeadingChangeRad) {
      existing.maxHeadingChangeRad = hDiff;
    }
    if (interceptDist < existing.minInterceptDist) {
      existing.minInterceptDist = interceptDist;
    }
  }

  /**
   * Checks whether an elimination event completes a qualifying observed interaction chain.
   * Awards at most ONE Indirect Assist per eliminated athlete (preventing duplicate credit).
   */
  public evaluateEliminationForIndirectAssist(
    clock: number,
    eliminationEventId: string,
    attacker: LiveAthleteState,
    victim: LiveAthleteState,
  ): IndirectAssistRecord | null {
    if (this.creditedVictimIds.has(victim.id)) {
      return null;
    }

    // Only the faction whose PREDATOR is `victim` and whose PREY is `attacker` can earn an indirect assist
    const beneficiaryFaction = FACTIONS[victim.faction].prey;
    if (FACTIONS[beneficiaryFaction].prey !== attacker.faction) {
      return null;
    }

    let bestChain: InteractionChainState | null = null;
    let bestScore = -Infinity;

    for (const chain of this.activeChains.values()) {
      if (
        chain.assistingFaction !== beneficiaryFaction ||
        chain.pursuingPredatorId !== victim.id
      ) {
        continue;
      }

      const age = clock - chain.lastActiveAt;
      const isBait = chain.chainType === 'bait_lure';
      const maxWindow = isBait ? BAIT_CHAIN_WINDOW_SEC : HERD_CHAIN_WINDOW_SEC;
      const minDuration = isBait
        ? BAIT_CHAIN_MIN_PURSUIT_SEC
        : HERD_CHAIN_MIN_PRESSURE_SEC;
      const minReduction = isBait
        ? BAIT_CHAIN_MIN_REDUCTION_M
        : HERD_CHAIN_MIN_REDUCTION_M;
      const minHeading = isBait
        ? BAIT_CHAIN_MIN_HEADING_RAD
        : HERD_CHAIN_MIN_HEADING_RAD;

      if (age > maxWindow) continue;
      if (chain.sustainedSeconds < minDuration) continue;

      // Actual distance reduction achieved strictly DURING the observed interaction chain
      const distReduction = Math.max(
        0,
        chain.initialInterceptDist - chain.minInterceptDist,
      );
      const exactPreyMatch = chain.preyAthleteId === attacker.id;
      const qualifies =
        distReduction >= minReduction &&
        chain.maxHeadingChangeRad >= minHeading &&
        (exactPreyMatch || age <= 1.8);

      if (!qualifies) continue;

      const score =
        (exactPreyMatch ? 10 : 0) +
        distReduction * 1.2 +
        chain.sustainedSeconds * 2.5 -
        age * 1.5;

      if (
        score > bestScore ||
        (Math.abs(score - bestScore) <= 1e-9 &&
          bestChain !== null &&
          chain.initiatingAthleteId.localeCompare(bestChain.initiatingAthleteId) < 0)
      ) {
        bestScore = score;
        bestChain = chain;
      }
    }

    if (!bestChain) return null;

    this.creditedVictimIds.add(victim.id);
    this.assistCounter += 1;
    const distReduction = Math.max(
      0,
      bestChain.initialInterceptDist - bestChain.minInterceptDist,
    );

    const record: IndirectAssistRecord = {
      id: `${this.matchId}_ia${this.assistCounter}`,
      time: Number(clock.toFixed(2)),
      assistingFaction: beneficiaryFaction,
      initiatingAthleteId: bestChain.initiatingAthleteId,
      initiatingAthleteName: bestChain.initiatingAthleteName,
      pursuingPredatorId: victim.id,
      pursuingPredatorName: victim.name,
      preyAthleteId: attacker.id,
      preyAthleteName: attacker.name,
      chainType: bestChain.chainType,
      doctrine: bestChain.doctrine,
      pursuitDurationSeconds: Number(bestChain.sustainedSeconds.toFixed(2)),
      headingChangeDeg: Number(((bestChain.maxHeadingChangeRad * 180) / Math.PI).toFixed(1)),
      interceptionDistReductionMeters: Number(distReduction.toFixed(2)),
      eliminationEventId,
      attributionBasis: 'observed_facilitation',
    };

    this.indirectAssistRecords.push(record);
    this.indirectAssists[beneficiaryFaction] += 1;
    this.indirectAssistsByDoctrine[beneficiaryFaction][bestChain.doctrine] += 1;

    // Clean up chains referencing this eliminated victim
    for (const [k, c] of this.activeChains.entries()) {
      if (c.pursuingPredatorId === victim.id || c.preyAthleteId === victim.id) {
        this.activeChains.delete(k);
      }
    }

    return record;
  }

  private emitRefereeEvent(
    clock: number,
    faction: FactionId,
    type: RefereeEventType,
    inactiveSeconds: number,
    doctrine: StrategicDoctrineId,
    detail: string,
  ): void {
    this.refEventCounter += 1;
    this.refereeEvents.push({
      id: `${this.matchId}_ref${this.refEventCounter}`,
      time: Number(clock.toFixed(2)),
      faction,
      type,
      inactiveSeconds: Number(inactiveSeconds.toFixed(2)),
      doctrine,
      detail,
    });
  }

  public getActivePlaySummary(): Record<FactionId, FactionActivePlayMetrics> {
    const out = {} as Record<FactionId, FactionActivePlayMetrics>;
    for (const f of FACTION_LIST) {
      const s = this.factionState[f];
      out[f] = {
        meaningfulPursuitTicks: s.meaningfulPursuitTicks,
        necessaryEvasionTicks: s.necessaryEvasionTicks,
        successfulBaitTicks: s.successfulBaitTicks,
        screeningTicks: s.screeningTicks,
        tacticalRepositioningTicks: s.tacticalRepositioningTicks,
        opponentMovementShiftTicks: s.opponentMovementShiftTicks,
        validRestraintTicks: s.validRestraintTicks,
        safeOpportunitiesIgnored: s.safeOpportunitiesIgnored,
        longestInactivePeriodSeconds: Number(s.longestInactivePeriodSeconds.toFixed(2)),
        totalInactiveSeconds: Number(s.totalInactiveSeconds.toFixed(2)),
        passivityWarnings: s.passivityWarnings,
        engagementOrders: s.engagementOrders,
        warningsCleared: s.warningsCleared,
        currentStatus: s.status,
      };
    }
    return out;
  }
}

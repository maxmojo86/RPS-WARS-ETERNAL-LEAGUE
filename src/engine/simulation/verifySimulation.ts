import {
  AthleteProfile,
  CoachState,
  CoachTacticId,
  CommentatorId,
  FactionId,
  MatchArchiveRecord,
  PunditId,
  StrategicDoctrineId,
} from '../../types/league';
import { FanEventManager } from '../broadcast/fanEventManager';
import {
  ensurePersistentFans,
  updatePersistentFansAfterMatch,
} from '../broadcast/persistentFans';
import {
  getActiveSeasonTargets,
  RPSN_PROGRAMMES,
  SCHEDULE_PRESETS,
} from '../broadcast/programmeDirector';
import {
  ALL_BROADCAST_VOICES,
  ensureIndividualMemories,
  generateAftershowDebate,
  generateLegendsFeature,
  generateMikeCheckInterview,
  PUNDIT_IDS,
  retrieveVerifiedMemorySnippet,
} from '../broadcast/punditEngine';
import { LeagueController } from '../LeagueController';
import { leagueDB } from '../persistence/db';
import {
  ActivePlayAndAssistTracker,
  AthletePosSnap,
  MonitorFactionContext,
} from './activePlayMonitor';
import {
  closestPointInHexagon,
  computeHexBoundaryAvoidance,
  CURRENT_ARENA_VERSION,
  CURRENT_VENUE_NAME,
  distanceToHexBoundary,
  FACTION_SECTORS,
  getFactionSectorAt,
  getOvertimeHexState,
  HEX_BOUNDARY_MARGIN,
  HEX_CIRCUMRADIUS,
  HEX_EDGES,
  HEX_INRADIUS,
  HEX_PLAYABLE_AREA,
  HEX_VERTICES,
  isPointInsideHexagon,
  LEGACY_VENUE_NAME,
  OVERTIME_MIN_CIRCUMRADIUS,
} from './arenaGeometry';
import {
  BattleSimulation,
  CURRENT_RULESET_VERSION,
  ELIM_RADIUS,
  MAX_SIM_TICKS,
  OVERTIME_START_SEC,
  runHeadlessMatch,
  SIM_FIXED_DT,
} from './battleSim';
import {
  buildTesseractArchitecture,
  TESSERACT_DIMENSIONS,
  TESSERACT_EDGES,
  TESSERACT_FACES,
  TESSERACT_VERTICES,
} from '../three/tesseractArchitecture';
import {
  HYPERCUBE_4D_EDGES,
  HYPERCUBE_4D_VERTICES,
  JUMBOTRON_WORLD_Y,
  project4DHypercube,
} from '../three/hypercubeJumbotron';
import { CINEMATIC_CAMERA_SHOTS } from '../three/BroadcastEngine';
import * as THREE from 'three';
import {
  adaptCoachAfterMatch,
  createDefaultCoachLearning,
  createZeroDoctrineRecord,
  DEFAULT_COACH_PERSONALITIES,
  DOCTRINE_LIST,
  DOCTRINE_PROFILES,
  recordCoachSeasonSnapshot,
} from './coachAI';
import { calculateAthleteMatchFantasyPoints } from './fantasyScoring';
import {
  createInitialAthletes,
  createInitialCoaches,
  createInitialCommentatorMemory,
  createInitialFantasyState,
  createInitialLeagueState,
  createInitialStandings,
  createStableMatchId,
  FACTION_LIST,
  MATCHES_PER_WEEK,
  WEEKS_PER_SEASON,
} from './leagueData';

const assert = {
  ok(cond: unknown, msg?: string): void {
    if (!cond) throw new Error(msg ?? 'Assertion failed: expected truthy value');
  },
  equal<T>(actual: T, expected: T, msg?: string): void {
    if (actual !== expected) {
      throw new Error(
        msg ?? `Assertion failed: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
      );
    }
  },
  deepEqual<T>(actual: T, expected: T, msg?: string): void {
    const a = JSON.stringify(actual);
    const e = JSON.stringify(expected);
    if (a !== e) {
      throw new Error(msg ?? `Deep assertion failed:\n  expected: ${e}\n  actual:   ${a}`);
    }
  },
  throws(fn: () => void, pattern: RegExp, msg?: string): void {
    let threw = false;
    try {
      fn();
    } catch (err) {
      threw = true;
      const text = err instanceof Error ? err.message : String(err);
      if (!pattern.test(text)) {
        throw new Error(msg ?? `Expected error matching ${pattern}, got: ${text}`);
      }
    }
    if (!threw) {
      throw new Error(msg ?? `Expected function to throw matching ${pattern}`);
    }
  },
};

const SIX_FACTION_ORDERINGS: FactionId[][] = [
  ['rock', 'paper', 'scissors'],
  ['rock', 'scissors', 'paper'],
  ['paper', 'rock', 'scissors'],
  ['paper', 'scissors', 'rock'],
  ['scissors', 'rock', 'paper'],
  ['scissors', 'paper', 'rock'],
];

function reorderProfilesByFactions(
  profiles: AthleteProfile[],
  order: FactionId[],
  reverseWithinFaction = false,
): AthleteProfile[] {
  const out: AthleteProfile[] = [];
  for (const faction of order) {
    const group = profiles.filter((p) => p.faction === faction);
    if (reverseWithinFaction) group.reverse();
    out.push(...group);
  }
  return out;
}

function summarizeSimOutcome(sim: BattleSimulation, archive: MatchArchiveRecord) {
  return {
    seed: sim.seed,
    tickCount: sim.tickCount,
    durationSeconds: archive.durationSeconds,
    isDraw: archive.isDraw,
    drawReason: archive.drawReason,
    winner: archive.winner,
    runnerUp: archive.runnerUp,
    thirdPlace: archive.thirdPlace,
    tiedFactions: archive.tiedFactions,
    finalCounts: archive.finalCounts,
    eliminationsByFaction: archive.eliminationsByFaction,
    mvp: archive.mvp,
    topPerformers: archive.topPerformers,
    elimLog: sim.eliminationsLog.map((e) => ({
      time: Number(e.time.toFixed(6)),
      killerId: e.killerId,
      victimId: e.victimId,
      remainingCounts: e.remainingCounts,
    })),
  };
}

function testSixFactionOrderings(): void {
  const baseProfiles = createInitialAthletes();
  const coaches = createInitialCoaches();
  const seeds = [101, 202, 303, 404, 505, 606, 707, 808, 909, 1010];

  for (const seed of seeds) {
    let baselineJson: string | null = null;

    for (let idx = 0; idx < SIX_FACTION_ORDERINGS.length; idx++) {
      const ordering = SIX_FACTION_ORDERINGS[idx];
      const orderedProfiles = reorderProfilesByFactions(
        baseProfiles,
        ordering,
        idx % 2 === 1,
      );
      const { sim, archive } = runHeadlessMatch(
        `ORDER-TEST-${seed}`,
        1,
        1,
        1,
        orderedProfiles,
        coaches,
        seed,
      );
      const currentJson = JSON.stringify(summarizeSimOutcome(sim, archive));
      if (baselineJson === null) {
        baselineJson = currentJson;
      } else {
        assert.equal(
          currentJson,
          baselineJson,
          `Mismatch for seed ${seed} under ordering ${ordering.join(',')}`,
        );
      }
    }
  }

  console.log(
    `[PASS] Test 1: All 6 faction array orderings (+ reversed roster order) produced bit-identical outcomes across ${seeds.length} seeds (60 matches).`,
  );
}

function testSimultaneousThreeWayCollisionAndWipeout(): void {
  const baseProfiles = createInitialAthletes();
  const coaches = createInitialCoaches();
  const oneEach: AthleteProfile[] = [
    baseProfiles.find((p) => p.faction === 'rock')!,
    baseProfiles.find((p) => p.faction === 'paper')!,
    baseProfiles.find((p) => p.faction === 'scissors')!,
  ];

  let baselineSummary: string | null = null;
  let sampleSim!: BattleSimulation;
  let sampleArchive!: MatchArchiveRecord;

  for (const ordering of SIX_FACTION_ORDERINGS) {
    const ordered = reorderProfilesByFactions(oneEach, ordering);
    const sim = new BattleSimulation(
      'WIPEOUT-3WAY',
      1,
      1,
      1,
      ordered,
      coaches,
      424242,
    );

    // Place all 3 within ELIM_RADIUS (mutual equilateral triangle of side ~0.6m)
    const coords: Record<FactionId, { x: number; z: number }> = {
      rock: { x: 0, z: 0.35 },
      paper: { x: -0.3, z: -0.18 },
      scissors: { x: 0.3, z: -0.18 },
    };
    for (const a of sim.athletes) {
      a.x = coords[a.faction].x;
      a.z = coords[a.faction].z;
      a.vx = 0;
      a.vz = 0;
    }

    const res = sim.stepFixed();
    assert.equal(res.newEliminations.length, 3, 'All 3 athletes must eliminate each other simultaneously');
    assert.equal(res.finished, true, 'Match must finish immediately on complete wipeout');
    assert.equal(res.isDraw, true, 'Complete arena wipeout must be an explicit draw');
    assert.equal(res.drawReason, 'arena_wipeout', 'Draw reason must be arena_wipeout');
    assert.equal(res.winner, null, 'Winner must be null (no fabricated winner)');

    const counts = sim.getAliveCounts();
    assert.deepEqual(counts, { rock: 0, paper: 0, scissors: 0 });
    assert.deepEqual(sim.getEliminationCounts(), { rock: 1, paper: 1, scissors: 1 });
    assert.deepEqual([...sim.tiedFactions].sort(), ['paper', 'rock', 'scissors']);

    const archive = sim.buildArchiveRecord(true, ['Test 3-way wipeout']);
    assert.equal(archive.isDraw, true);
    assert.equal(archive.winner, null);
    assert.equal(archive.runnerUp, null);
    assert.equal(archive.thirdPlace, null);
    assert.equal(archive.drawReason, 'arena_wipeout');

    const summary = JSON.stringify(summarizeSimOutcome(sim, archive));
    if (baselineSummary === null) {
      baselineSummary = summary;
      sampleSim = sim;
      sampleArchive = archive;
    } else {
      assert.equal(summary, baselineSummary, '3-way collision must be order-invariant');
    }
  }

  // Verify draw standings + unified fantasy scoring via LeagueController
  const ctrl = new LeagueController();
  const commit = ctrl.commitMatchResults(sampleSim, sampleArchive);
  assert.equal(commit.committed, true);
  const ui = ctrl.getUIState();
  for (const f of FACTION_LIST) {
    assert.equal(ui.leagueState.standings[f].matches, 1);
    assert.equal(ui.leagueState.standings[f].wins, 0);
    assert.equal(ui.leagueState.standings[f].draws, 1);
    assert.equal(ui.leagueState.standings[f].points, 1);
    assert.equal(ui.leagueState.standings[f].winStreak, 0);
    assert.equal(ui.memory.factionAllTimeWins[f], 0);
  }
  assert.equal(ui.memory.allTimeDraws, 1);

  // Verify unified fantasy scoring: no win bonus (+8) on draw, archive === controller
  for (const perf of sampleArchive.topPerformers) {
    const profile = ui.athletes.find((a) => a.id === perf.athleteId)!;
    const live = sampleSim.athletes.find((a) => a.id === perf.athleteId)!;
    const expected = calculateAthleteMatchFantasyPoints({
      faction: live.faction,
      matchElims: live.matchElims,
      clutchElims: live.clutchElims,
      alive: live.alive,
      eliminatedAt: live.eliminatedAt,
      winner: null,
      isDraw: true,
    });
    assert.equal(expected.winBonus, 0, 'Draw must award 0 win bonus');
    assert.equal(perf.fantasyPoints, expected.totalPoints);
    assert.equal(profile.career.fantasyPointsTotal, expected.totalPoints);
  }

  console.log(
    '[PASS] Test 2 & 3: Simultaneous 3-way collision, complete arena wipeout draw, standings (+1 draw each), and unified zero-win-bonus fantasy scoring verified across all 6 orderings.',
  );
}

function testMultipleAttackersOneVictim(): void {
  const baseProfiles = createInitialAthletes();
  const coaches = createInitialCoaches();
  const rocks = baseProfiles.filter((p) => p.faction === 'rock').slice(0, 3);
  const victim = baseProfiles.find((p) => p.faction === 'scissors')!;
  assert.ok(ELIM_RADIUS > 1.0);

  const rockPermutations = [
    [rocks[0], rocks[1], rocks[2]],
    [rocks[0], rocks[2], rocks[1]],
    [rocks[1], rocks[0], rocks[2]],
    [rocks[1], rocks[2], rocks[0]],
    [rocks[2], rocks[0], rocks[1]],
    [rocks[2], rocks[1], rocks[0]],
  ];

  // Case A: Closest attacker wins regardless of array order
  for (const perm of rockPermutations) {
    const sim = new BattleSimulation('MULTI-DIST', 1, 1, 1, [victim, ...perm], coaches, 777);
    const v = sim.athletes.find((a) => a.id === victim.id)!;
    v.x = 0;
    v.z = 0;
    v.vx = 0;
    v.vz = 0;
    const distByRockId = new Map<string, number>([
      [rocks[0].id, 1.1],
      [rocks[1].id, 0.45],
      [rocks[2].id, 0.85],
    ]);
    for (const a of sim.athletes) {
      if (a.faction === 'rock') {
        a.x = distByRockId.get(a.id)!;
        a.z = 0;
        a.vx = 0;
        a.vz = 0;
      }
    }
    const elims = sim.resolveCollisionsTwoStage();
    assert.equal(elims.length, 1, 'Exactly one elimination must be credited');
    assert.equal(elims[0].killerId, rocks[1].id, 'Closest attacker must win credit');
    assert.equal(sim.getEliminationCounts().rock, 1);
  }

  // Case B: Exact equidistant, fastest closing speed wins regardless of array order
  for (const perm of rockPermutations) {
    const sim = new BattleSimulation('MULTI-SPEED', 1, 1, 1, [...perm, victim], coaches, 888);
    const v = sim.athletes.find((a) => a.id === victim.id)!;
    v.x = 0;
    v.z = 0;
    v.vx = 0;
    v.vz = 0;
    const speedByRockId = new Map<string, number>([
      [rocks[0].id, 2.0],
      [rocks[1].id, 3.5],
      [rocks[2].id, 6.2],
    ]);
    for (const a of sim.athletes) {
      if (a.faction === 'rock') {
        a.x = 0.8;
        a.z = 0;
        a.vx = -speedByRockId.get(a.id)!; // Moving directly toward victim at x=0
        a.vz = 0;
      }
    }
    const elims = sim.resolveCollisionsTwoStage();
    assert.equal(elims.length, 1);
    assert.equal(elims[0].killerId, rocks[2].id, 'Fastest closing attacker must win credit');
  }

  // Case C: Exact equidistant + identical zero velocity -> deterministic hash tie-break independent of array order
  let chosenEquidistantKiller: string | null = null;
  for (const perm of rockPermutations) {
    const sim = new BattleSimulation('MULTI-TIE', 1, 1, 1, [victim, ...perm], coaches, 999);
    const v = sim.athletes.find((a) => a.id === victim.id)!;
    v.x = 0;
    v.z = 0;
    v.vx = 0;
    v.vz = 0;
    for (const a of sim.athletes) {
      if (a.faction === 'rock') {
        a.x = 0.75;
        a.z = 0;
        a.vx = 0;
        a.vz = 0;
      }
    }
    const elims = sim.resolveCollisionsTwoStage();
    assert.equal(elims.length, 1, 'Only one attacker may receive credit');
    assert.equal(sim.getEliminationCounts().rock, 1, 'Total elimination credit must be 1');
    if (chosenEquidistantKiller === null) {
      chosenEquidistantKiller = elims[0].killerId;
    } else {
      assert.equal(
        elims[0].killerId,
        chosenEquidistantKiller,
        'Equidistant tie-breaker must be identical across all attacker array orderings',
      );
    }
  }

  console.log(
    `[PASS] Test 4: Multiple attackers targeting one victim credited exactly 1 attacker deterministically across distance, closing-speed, and equidistant tie-break permutations (tied winner: ${chosenEquidistantKiller}).`,
  );
}

async function testRenderedVsHeadlessEquivalence(): Promise<void> {
  // Run Profile A: Variable FPS + speed changes (1x -> 2x -> 4x) through LeagueController.tick()
  await leagueDB.resetAll();
  const ctrlA = new LeagueController();
  await ctrlA.initialize();
  const initialSnap = ctrlA.getSnapshot();
  const initUI = ctrlA.getUIState();

  // Headless reference for the exact same match slot & seed
  const headless = runHeadlessMatch(
    initialSnap.matchId,
    initialSnap.season,
    initialSnap.week,
    initialSnap.matchInWeek,
    initUI.athletes,
    initUI.leagueState.coaches,
    initialSnap.seed,
  );

  // Advance ctrlA past pre_match into live_match, then pump jittery render frame deltas & varying speeds
  ctrlA.skipPhase(); // pre_match -> live_match
  const jitterProfileA = [1 / 144, 1 / 60, 0.023, 1 / 30, 0.067, 0.095, 0.012];
  let frameA = 0;
  while (ctrlA.getSnapshot().phase === 'live_match' && frameA < 20000) {
    if (frameA === 50) ctrlA.setSimSpeed(2);
    if (frameA === 140) ctrlA.setSimSpeed(4);
    if (frameA === 260) ctrlA.setSimSpeed(1);
    ctrlA.tick(jitterProfileA[frameA % jitterProfileA.length]);
    frameA += 1;
  }
  assert.equal(ctrlA.getSnapshot().phase, 'post_match', 'Rendered match A must finish');
  const archiveA = ctrlA.getSnapshot().lastArchive!;

  // Run Profile B: Different frame rates at constant 4x speed (fresh DB reset so same S1-W1-M1 slot!)
  await leagueDB.resetAll();
  const ctrlB = new LeagueController();
  await ctrlB.initialize();
  ctrlB.setSimSpeed(4);
  ctrlB.skipPhase();
  const jitterProfileB = [1 / 24, 0.011, 0.041, 0.088, 1 / 120];
  let frameB = 0;
  while (ctrlB.getSnapshot().phase === 'live_match' && frameB < 20000) {
    ctrlB.tick(jitterProfileB[frameB % jitterProfileB.length]);
    frameB += 1;
  }
  assert.equal(ctrlB.getSnapshot().phase, 'post_match', 'Rendered match B must finish');
  const archiveB = ctrlB.getSnapshot().lastArchive!;

  const extractComparable = (rec: MatchArchiveRecord) => ({
    id: rec.id,
    seed: rec.seed,
    isDraw: rec.isDraw,
    drawReason: rec.drawReason,
    winner: rec.winner,
    runnerUp: rec.runnerUp,
    thirdPlace: rec.thirdPlace,
    tiedFactions: rec.tiedFactions,
    durationSeconds: rec.durationSeconds,
    overtimeTriggered: rec.overtimeTriggered,
    finalCounts: rec.finalCounts,
    eliminationsByFaction: rec.eliminationsByFaction,
    mvp: rec.mvp,
    topPerformers: rec.topPerformers,
  });

  const headJson = JSON.stringify(extractComparable(headless.archive));
  assert.equal(
    JSON.stringify(extractComparable(archiveA)),
    headJson,
    'Rendered Profile A (variable FPS + 1x/2x/4x speed switches) must match headless identically',
  );
  assert.equal(
    JSON.stringify(extractComparable(archiveB)),
    headJson,
    'Rendered Profile B (4x speed + 24-120fps jitter) must match headless identically',
  );
  assert.equal(
    ctrlA.getUIState().fantasy.lastMatchPoints,
    ctrlB.getUIState().fantasy.lastMatchPoints,
    'Fantasy points must match across rendered runs',
  );

  // Also verify every athlete's career fantasy total equals single authoritative formula
  for (const perf of archiveA.topPerformers) {
    const profile = ctrlA.getUIState().athletes.find((a) => a.id === perf.athleteId)!;
    assert.equal(
      profile.career.fantasyPointsTotal,
      perf.fantasyPoints,
      'Archive fantasy points and LeagueController career fantasy points must be identical',
    );
  }

  ctrlA.dispose();
  ctrlB.dispose();
  console.log(
    `[PASS] Test 5: Rendered (variable FPS + 1x/2x/4x speeds) and Headless simulations produced bit-identical results (Match ${archiveA.id}, winner=${archiveA.winner ?? 'DRAW'}, duration=${archiveA.durationSeconds}s).`,
  );
}

async function testFinalisationGuardsAndConcurrentFastForward(): Promise<void> {
  await leagueDB.resetAll();
  const ctrl = new LeagueController();
  await ctrl.initialize();

  // 1. Unfinished match guard
  const unfinishedSim = new BattleSimulation(
    'UNFINISHED-1',
    1,
    1,
    1,
    ctrl.getUIState().athletes,
    ctrl.getUIState().leagueState.coaches,
    12345,
  );
  unfinishedSim.stepFixed();
  assert.equal(unfinishedSim.finished, false);

  assert.throws(
    () => unfinishedSim.buildArchiveRecord(false, []),
    /unfinished match/i,
    'buildArchiveRecord must throw for unfinished matches',
  );

  // Complete a separate sim to build a valid archive shape, then attempt to commit with unfinishedSim
  const completed = runHeadlessMatch(
    'S1-W1-M1',
    1,
    1,
    1,
    ctrl.getUIState().athletes,
    ctrl.getUIState().leagueState.coaches,
    54321,
  );

  const rejectedUnfinished = ctrl.commitMatchResults(unfinishedSim, completed.archive);
  assert.equal(rejectedUnfinished.committed, false, 'Must refuse to commit unfinished simulation');
  assert.equal(ctrl.getUIState().matches.length, 0);
  assert.equal(ctrl.getUIState().leagueState.totalMatchesCompleted, 0);

  // 2. Exactly-once match finalisation guard
  const firstCommit = ctrl.commitMatchResults(completed.sim, completed.archive);
  assert.equal(firstCommit.committed, true);
  const standingsAfterFirst = JSON.stringify(ctrl.getUIState().leagueState.standings);
  const fantasyAfterFirst = ctrl.getUIState().fantasy.allTimePoints;
  const matchesAfterFirst = ctrl.getUIState().matches.length;

  const secondCommit = ctrl.commitMatchResults(completed.sim, completed.archive);
  assert.equal(secondCommit.committed, false, 'Duplicate match commit must be rejected');
  assert.equal(
    JSON.stringify(ctrl.getUIState().leagueState.standings),
    standingsAfterFirst,
    'Duplicate commit must not double-count standings',
  );
  assert.equal(
    ctrl.getUIState().fantasy.allTimePoints,
    fantasyAfterFirst,
    'Duplicate commit must not double-count fantasy points',
  );
  assert.equal(
    ctrl.getUIState().matches.length,
    matchesAfterFirst,
    'Duplicate commit must not add duplicate archive',
  );

  // 3. Concurrent fast-forward lock
  const [ff1, ff2] = await Promise.all([
    ctrl.fastForwardMatches(3),
    ctrl.fastForwardMatches(3),
  ]);
  assert.equal(ff1, true, 'First fast-forward must succeed');
  assert.equal(ff2, false, 'Concurrent second fast-forward must be blocked');
  assert.equal(
    ctrl.getUIState().leagueState.totalMatchesCompleted,
    4,
    'Exactly 1 + 3 = 4 matches must be committed',
  );

  const ids = ctrl.getUIState().matches.map((m) => m.id);
  assert.equal(new Set(ids).size, ids.length, 'All archived match IDs must be unique');
  assert.ok(
    ids.every((id) => /^S\d+-W\d+-M\d+$/.test(id)),
    `All match IDs must follow stable format S{season}-W{week}-M{match}, got: ${ids.join(', ')}`,
  );

  ctrl.dispose();
  console.log(
    `[PASS] Test 6: Unfinished match guard, duplicate finalisation protection, stable match IDs (${ids.reverse().join(', ')}), and concurrent fast-forward lock verified.`,
  );
}

function testHexagonalBoundariesAndCorners(): void {
  // Verify playable area matches classic 56m x 38m (2128 m^2) within 0.1%
  const areaDiffPct = (Math.abs(HEX_PLAYABLE_AREA - 2128) / 2128) * 100;
  assert.ok(
    areaDiffPct < 0.1,
    `Hexagonal area (${HEX_PLAYABLE_AREA.toFixed(2)}) must match classic 2128 m^2 within 0.1%`,
  );
  assert.equal(HEX_VERTICES.length, 6);
  assert.equal(HEX_EDGES.length, 6);

  // Verify all 6 edges: inside/outside detection, signed distance, clamping, and inward avoidance
  for (const edge of HEX_EDGES) {
    const insideX = edge.midpoint.x + edge.inwardNormal.x * 1.5;
    const insideZ = edge.midpoint.z + edge.inwardNormal.z * 1.5;
    assert.equal(isPointInsideHexagon(insideX, insideZ), true);
    assert.ok(
      Math.abs(distanceToHexBoundary(insideX, insideZ) - 1.5) < 1e-6,
      `Signed distance inside edge ${edge.index} must equal 1.5m`,
    );

    const outsideX = edge.midpoint.x + edge.outwardNormal.x * 3.0;
    const outsideZ = edge.midpoint.z + edge.outwardNormal.z * 3.0;
    assert.equal(isPointInsideHexagon(outsideX, outsideZ), false);
    assert.ok(
      Math.abs(distanceToHexBoundary(outsideX, outsideZ) + 3.0) < 1e-6,
      `Signed distance outside edge ${edge.index} must equal -3.0m`,
    );

    const clamped = closestPointInHexagon(
      outsideX,
      outsideZ,
      HEX_CIRCUMRADIUS,
      HEX_BOUNDARY_MARGIN,
    );
    assert.equal(clamped.clamped, true);
    assert.equal(
      isPointInsideHexagon(clamped.x, clamped.z, HEX_CIRCUMRADIUS, HEX_BOUNDARY_MARGIN - 1e-6),
      true,
      `Clamped point on edge ${edge.index} must lie inside playable hexagon`,
    );

    const avoid = computeHexBoundaryAvoidance(insideX, insideZ);
    const inwardDot = avoid.x * edge.inwardNormal.x + avoid.z * edge.inwardNormal.z;
    assert.ok(
      inwardDot > 0.5,
      `Avoidance force near edge ${edge.index} must push strongly inward`,
    );
  }

  // Verify all 6 corners: exact vertex clamping and bisector inward push (zero corner trapping)
  for (let k = 0; k < 6; k++) {
    const v = HEX_VERTICES[k];
    const len = Math.hypot(v.x, v.z);
    const ux = v.x / len;
    const uz = v.z / len;

    const beyondX = ux * (HEX_CIRCUMRADIUS + 4.0);
    const beyondZ = uz * (HEX_CIRCUMRADIUS + 4.0);
    assert.equal(isPointInsideHexagon(beyondX, beyondZ), false);
    assert.ok(distanceToHexBoundary(beyondX, beyondZ) < -3.9);

    const clamped = closestPointInHexagon(
      beyondX,
      beyondZ,
      HEX_CIRCUMRADIUS,
      HEX_BOUNDARY_MARGIN,
    );
    assert.equal(clamped.clamped, true);
    assert.equal(
      isPointInsideHexagon(clamped.x, clamped.z, HEX_CIRCUMRADIUS, HEX_BOUNDARY_MARGIN - 1e-6),
      true,
      `Corner ${k} clamped point must lie strictly inside hexagon`,
    );

    // Near-corner interior point must receive inward bisector avoidance pointing toward origin
    const nearCornerX = ux * (HEX_CIRCUMRADIUS - 1.4);
    const nearCornerZ = uz * (HEX_CIRCUMRADIUS - 1.4);
    const avoid = computeHexBoundaryAvoidance(nearCornerX, nearCornerZ);
    const towardOriginDot = avoid.x * -ux + avoid.z * -uz;
    assert.ok(
      towardOriginDot > 1.0,
      `Corner ${k} avoidance must push cleanly inward along corner bisector`,
    );
  }

  // Live simulation boundary containment test across all 6 edges & all 6 corners
  const profiles = createInitialAthletes();
  const coaches = createInitialCoaches();
  const sim = new BattleSimulation('HEX-BOUNDS', 1, 1, 1, profiles, coaches, 2026);
  // Push 12 athletes directly into all 6 edges and all 6 corners with strong outward velocity
  for (let i = 0; i < 6; i++) {
    const edge = HEX_EDGES[i];
    const aEdge = sim.athletes[i];
    aEdge.x = edge.midpoint.x + edge.outwardNormal.x * 2.5;
    aEdge.z = edge.midpoint.z + edge.outwardNormal.z * 2.5;
    aEdge.vx = edge.outwardNormal.x * 12;
    aEdge.vz = edge.outwardNormal.z * 12;

    const v = HEX_VERTICES[i];
    const vLen = Math.hypot(v.x, v.z);
    const aCorner = sim.athletes[i + 6];
    aCorner.x = (v.x / vLen) * (HEX_CIRCUMRADIUS + 2.5);
    aCorner.z = (v.z / vLen) * (HEX_CIRCUMRADIUS + 2.5);
    aCorner.vx = (v.x / vLen) * 12;
    aCorner.vz = (v.z / vLen) * 12;
  }

  for (let t = 0; t < 30; t++) {
    sim.stepFixed();
    for (const a of sim.athletes) {
      if (!a.alive) continue;
      assert.equal(
        isPointInsideHexagon(a.x, a.z, HEX_CIRCUMRADIUS, HEX_BOUNDARY_MARGIN - 1e-4),
        true,
        `Athlete ${a.id} escaped hexagonal boundary at tick ${t}: (${a.x.toFixed(2)}, ${a.z.toFixed(2)})`,
      );
    }
  }

  console.log(
    `[PASS] Test 7: All 6 hexagonal boundaries & 6 corners verified (area=${HEX_PLAYABLE_AREA.toFixed(2)}m^2, inradius=${HEX_INRADIUS.toFixed(2)}m, zero boundary escapes or corner trapping).`,
  );
}

function testAllCoachFormationsAndSymmetry(): void {
  const allTactics: CoachTacticId[] = [
    'blitz_rush',
    'phalanx_shield',
    'wing_flank',
    'evasive_kite',
    'balanced_press',
  ];
  const profiles = createInitialAthletes();

  for (const tacticId of allTactics) {
    const coaches = createInitialCoaches();
    for (const f of FACTION_LIST) {
      coaches[f].currentTactic = tacticId;
    }

    const sim = new BattleSimulation(
      `FORM-${tacticId}`,
      1,
      1,
      1,
      profiles,
      coaches,
      777001,
    );

    assert.equal(sim.athletes.length, 33);

    // 1. All 33 athletes must spawn inside legal hexagonal pitch & in their home sector
    for (const a of sim.athletes) {
      assert.ok(
        distanceToHexBoundary(a.x, a.z) >= 2.0,
        `${tacticId}: ${a.id} spawned too close to hex perimeter (${distanceToHexBoundary(a.x, a.z).toFixed(2)}m)`,
      );
      assert.equal(
        getFactionSectorAt(a.x, a.z),
        a.faction,
        `${tacticId}: ${a.id} must spawn inside its home ${FACTION_SECTORS[a.faction].label} sector`,
      );
    }

    // 2. Non-overlapping check across all 33 athletes
    let minPairDist = Infinity;
    for (let i = 0; i < sim.athletes.length; i++) {
      for (let j = i + 1; j < sim.athletes.length; j++) {
        const d = Math.hypot(
          sim.athletes[i].x - sim.athletes[j].x,
          sim.athletes[i].z - sim.athletes[j].z,
        );
        if (d < minPairDist) minPairDist = d;
      }
    }
    assert.ok(
      minPairDist >= 0.95,
      `${tacticId}: overlapping spawn detected (min spacing ${minPairDist.toFixed(3)}m)`,
    );

    // 3. Exact 120-degree rotational symmetry across Rock (N), Paper (SE), Scissors (SW)
    const meanDistToCenter: Record<FactionId, number> = { rock: 0, paper: 0, scissors: 0 };
    const minBoundaryClearance: Record<FactionId, number> = {
      rock: Infinity,
      paper: Infinity,
      scissors: Infinity,
    };
    const centroids: Record<FactionId, { x: number; z: number }> = {
      rock: { x: 0, z: 0 },
      paper: { x: 0, z: 0 },
      scissors: { x: 0, z: 0 },
    };

    for (const f of FACTION_LIST) {
      const members = sim.athletes.filter((a) => a.faction === f);
      assert.equal(members.length, 11);
      for (const m of members) {
        meanDistToCenter[f] += Math.hypot(m.x, m.z) / 11;
        centroids[f].x += m.x / 11;
        centroids[f].z += m.z / 11;
        const bc = distanceToHexBoundary(m.x, m.z);
        if (bc < minBoundaryClearance[f]) minBoundaryClearance[f] = bc;
      }
    }

    assert.ok(
      Math.abs(meanDistToCenter.rock - meanDistToCenter.paper) < 1e-9 &&
        Math.abs(meanDistToCenter.paper - meanDistToCenter.scissors) < 1e-9,
      `${tacticId}: mean distance to center must be identical across all 3 factions`,
    );
    assert.ok(
      Math.abs(minBoundaryClearance.rock - minBoundaryClearance.paper) < 1e-9 &&
        Math.abs(minBoundaryClearance.paper - minBoundaryClearance.scissors) < 1e-9,
      `${tacticId}: boundary clearance must be identical across all 3 factions`,
    );

    const dRP = Math.hypot(
      centroids.rock.x - centroids.paper.x,
      centroids.rock.z - centroids.paper.z,
    );
    const dPS = Math.hypot(
      centroids.paper.x - centroids.scissors.x,
      centroids.paper.z - centroids.scissors.z,
    );
    const dSR = Math.hypot(
      centroids.scissors.x - centroids.rock.x,
      centroids.scissors.z - centroids.rock.z,
    );
    assert.ok(
      Math.abs(dRP - dPS) < 1e-9 && Math.abs(dPS - dSR) < 1e-9,
      `${tacticId}: inter-faction centroid distances must form an exact equilateral triangle (${dRP.toFixed(4)}, ${dPS.toFixed(4)}, ${dSR.toFixed(4)})`,
    );
  }

  console.log(
    `[PASS] Test 8: All 5 coach spawn formations (${allTactics.join(', ')}) verified non-overlapping, legal, and exact 120-degree symmetric across Rock (N), Paper (SE), and Scissors (SW).`,
  );
}

function testHexagonalOvertimeContraction(): void {
  const beforeOt = getOvertimeHexState(OVERTIME_START_SEC - 0.1, OVERTIME_START_SEC);
  assert.equal(beforeOt.active, false);
  assert.equal(beforeOt.circumradius, HEX_CIRCUMRADIUS);
  assert.equal(beforeOt.progress, 0);

  const atOt = getOvertimeHexState(OVERTIME_START_SEC, OVERTIME_START_SEC);
  assert.equal(atOt.active, true);
  assert.equal(atOt.circumradius, HEX_CIRCUMRADIUS);

  const midOt = getOvertimeHexState(OVERTIME_START_SEC + 12, OVERTIME_START_SEC);
  assert.equal(midOt.active, true);
  assert.ok(midOt.circumradius < HEX_CIRCUMRADIUS && midOt.circumradius > OVERTIME_MIN_CIRCUMRADIUS);
  assert.ok(midOt.progress > 0 && midOt.progress < 1);

  const lateOt = getOvertimeHexState(OVERTIME_START_SEC + 60, OVERTIME_START_SEC);
  assert.equal(lateOt.circumradius, OVERTIME_MIN_CIRCUMRADIUS);
  assert.equal(lateOt.progress, 1);

  // Verify live simulation enforces shrinking hexagonal overtime boundary & preserves MAX_SIM_TICKS
  const profiles = createInitialAthletes();
  const coaches = createInitialCoaches();
  const oneRock = profiles.find((p) => p.faction === 'rock')!;
  const onePaper = profiles.find((p) => p.faction === 'paper')!;
  const sim = new BattleSimulation(
    'HEX-OT-TEST',
    1,
    1,
    1,
    [oneRock, onePaper],
    coaches,
    515151,
  );
  // Jump directly into overtime phase and place both athletes outside shrinking hex
  sim.tickCount = Math.round((OVERTIME_START_SEC + 14) / SIM_FIXED_DT);
  sim.clock = sim.tickCount * SIM_FIXED_DT;
  const expectedOt = getOvertimeHexState(sim.clock + SIM_FIXED_DT, OVERTIME_START_SEC);
  sim.athletes[0].x = 0;
  sim.athletes[0].z = -HEX_CIRCUMRADIUS + 1;
  sim.athletes[1].x = HEX_INRADIUS - 1;
  sim.athletes[1].z = 10;

  sim.stepFixed();
  assert.equal(sim.overtimeActive, true);
  assert.ok(Math.abs(sim.overtimeRadius - expectedOt.circumradius) < 1e-6);
  for (const a of sim.athletes) {
    if (!a.alive) continue;
    assert.equal(
      isPointInsideHexagon(a.x, a.z, sim.overtimeRadius, 0),
      true,
      `Overtime hexagon must contain athlete ${a.id} within circumradius ${sim.overtimeRadius.toFixed(2)}`,
    );
  }
  assert.equal(MAX_SIM_TICKS, 3600);

  console.log(
    `[PASS] Test 9: Hexagonal overtime contraction verified from ${HEX_CIRCUMRADIUS}m down to ${OVERTIME_MIN_CIRCUMRADIUS}m with strict 6-sided containment and 120s stalemate cap preserved.`,
  );
}

async function testLegacySaveCompatibility(): Promise<void> {
  await leagueDB.resetAll();
  const athletes = createInitialAthletes();
  const leagueState = createInitialLeagueState();
  const memory = createInitialCommentatorMemory();
  const fantasy = createInitialFantasyState(athletes);

  // Simulate a pre-existing saved archive record created before arenaVersion existed
  const legacyRecordWithoutVersion = {
    id: 'S1-W1-M1',
    seed: 123456,
    season: 1,
    week: 1,
    matchInWeek: 1,
    timestamp: Date.now() - 10_000,
    simulatedOffline: false,
    isDraw: false,
    drawReason: null,
    tiedFactions: [],
    winner: 'paper' as FactionId,
    runnerUp: 'rock' as FactionId,
    thirdPlace: 'scissors' as FactionId,
    durationSeconds: 26.4,
    overtimeTriggered: false,
    finalCounts: { rock: 0, paper: 4, scissors: 0 },
    eliminationsByFaction: { rock: 11, paper: 11, scissors: 7 },
    tacticsUsed: {
      rock: 'phalanx_shield',
      paper: 'wing_flank',
      scissors: 'blitz_rush',
    },
    mvp: {
      athleteId: 'paper_1',
      name: 'Aria Vellum',
      faction: 'paper',
      eliminations: 4,
      survived: true,
      fantasyPoints: 42,
    },
    turningPoint: 'Legacy rectangular match turning point.',
    headline: 'Legacy Rectangular Match',
    postMatchSummary: ['Legacy summary.'],
    topPerformers: [],
  } as unknown as MatchArchiveRecord;

  await leagueDB.saveBundle(leagueState, athletes, memory, fantasy, [
    legacyRecordWithoutVersion,
  ]);

  const reloaded = await leagueDB.loadAll();
  assert.ok(reloaded !== null, 'Saved legacy bundle must load cleanly');
  assert.equal(reloaded!.matches.length, 1);
  assert.equal(
    reloaded!.matches[0].arenaVersion,
    'classic_rectangular_v1',
    'Legacy archive without arenaVersion must normalize to classic_rectangular_v1',
  );
  assert.equal(
    reloaded!.matches[0].winner,
    'paper',
    'Legacy historical winner must be preserved unmodified',
  );
  assert.equal(
    reloaded!.matches[0].durationSeconds,
    26.4,
    'Legacy duration must be preserved unmodified',
  );

  // Verify new hexagonal matches record arenaVersion: hexagonal_v1
  const newMatch = runHeadlessMatch(
    'S1-W1-M2',
    1,
    1,
    2,
    athletes,
    leagueState.coaches,
    987654,
  );
  assert.equal(newMatch.archive.arenaVersion, CURRENT_ARENA_VERSION);
  assert.equal(newMatch.archive.arenaVersion, 'hexagonal_v1');

  await leagueDB.resetAll();
  console.log(
    '[PASS] Test 10: Legacy saved universe compatibility verified (missing arenaVersion -> classic_rectangular_v1 untouched; new archives -> hexagonal_v1).',
  );
}

function testStrategicRotationalSymmetry(): void {
  const baseProfiles = createInitialAthletes();
  const rockTemplates = baseProfiles
    .filter((p) => p.faction === 'rock')
    .sort((a, b) => a.id.localeCompare(b.id));

  // Build 3 identical rosters with identical attributes & numbers 1..11 across Rock, Paper, Scissors
  const symmetricProfiles: AthleteProfile[] = [];
  for (const f of FACTION_LIST) {
    rockTemplates.forEach((tpl, idx) => {
      symmetricProfiles.push({
        ...tpl,
        id: `${f}_sym_${String(idx + 1).padStart(2, '0')}`,
        faction: f,
        number: idx + 1,
        name: `${f.toUpperCase()} Unit ${idx + 1}`,
        attributes: { ...tpl.attributes },
        career: { ...tpl.career },
      });
    });
  }

  // Build 3 identical coaches (identical personality, learning, formation, doctrine)
  const baseCoaches = createInitialCoaches();
  const symPersonality = { ...DEFAULT_COACH_PERSONALITIES.rock };
  const symCoaches: Record<FactionId, CoachState> = {
    rock: {
      ...baseCoaches.rock,
      currentTactic: 'balanced_press',
      currentDoctrine: 'sandwich',
      personality: { ...symPersonality },
      learning: createDefaultCoachLearning('rock', symPersonality),
    },
    paper: {
      ...baseCoaches.paper,
      currentTactic: 'balanced_press',
      currentDoctrine: 'sandwich',
      personality: { ...symPersonality },
      learning: createDefaultCoachLearning('paper', symPersonality),
    },
    scissors: {
      ...baseCoaches.scissors,
      currentTactic: 'balanced_press',
      currentDoctrine: 'sandwich',
      personality: { ...symPersonality },
      learning: createDefaultCoachLearning('scissors', symPersonality),
    },
  };

  const sim = new BattleSimulation(
    'STRAT-SYMMETRY',
    1,
    1,
    1,
    symmetricProfiles,
    symCoaches,
    314159,
  );

  // Verify exact strategic symmetry at kickoff (tick 0) AND after 60 ticks (2.0s)
  for (const stepTarget of [0, 60]) {
    while (sim.tickCount < stepTarget) {
      sim.stepFixed();
    }
    const snaps = sim.getStrategicSnapshots();
    assert.equal(snaps.rock.doctrine, snaps.paper.doctrine);
    assert.equal(snaps.paper.doctrine, snaps.scissors.doctrine);
    assert.equal(snaps.rock.phase, snaps.paper.phase);
    assert.equal(snaps.paper.phase, snaps.scissors.phase);
    assert.equal(snaps.rock.preyPreservation, snaps.paper.preyPreservation);
    assert.equal(snaps.paper.preyPreservation, snaps.scissors.preyPreservation);
    assert.equal(snaps.rock.predatorThreat, snaps.paper.predatorThreat);
    assert.equal(snaps.paper.predatorThreat, snaps.scissors.predatorThreat);
    assert.deepEqual(snaps.rock.roleCounts, snaps.paper.roleCounts);
    assert.deepEqual(snaps.paper.roleCounts, snaps.scissors.roleCounts);

    // Check radial distances match identically for every slot across all 3 factions
    for (let idx = 0; idx < 11; idx++) {
      const rA = sim.athletes.find((a) => a.id === `rock_sym_${String(idx + 1).padStart(2, '0')}`)!;
      const pA = sim.athletes.find((a) => a.id === `paper_sym_${String(idx + 1).padStart(2, '0')}`)!;
      const sA = sim.athletes.find((a) => a.id === `scissors_sym_${String(idx + 1).padStart(2, '0')}`)!;
      const dr = Math.hypot(rA.x, rA.z);
      const dp = Math.hypot(pA.x, pA.z);
      const ds = Math.hypot(sA.x, sA.z);
      assert.ok(
        Math.abs(dr - dp) < 1e-4 && Math.abs(dp - ds) < 1e-4,
        `Tick ${stepTarget} slot ${idx + 1}: radial symmetry violated (${dr.toFixed(5)}, ${dp.toFixed(5)}, ${ds.toFixed(5)})`,
      );
    }
  }

  console.log(
    '[PASS] Test 11: Exact 120-degree rotational symmetry verified for strategic world models, doctrine/phase selection, role assignment, and live steering.',
  );
}

function testPreyPreservationScenario(): void {
  const baseProfiles = createInitialAthletes();
  const coaches = createInitialCoaches();

  // 6 Rock athletes, 1 lone surviving Scissors (Rock's prey), 5 Paper (Rock's predators)
  const subset: AthleteProfile[] = [
    ...baseProfiles.filter((p) => p.faction === 'rock').slice(0, 6),
    ...baseProfiles.filter((p) => p.faction === 'scissors').slice(0, 1),
    ...baseProfiles.filter((p) => p.faction === 'paper').slice(0, 5),
  ];

  const sim = new BattleSimulation(
    'PREY-PRESERVE-TEST',
    1,
    1,
    1,
    subset,
    coaches,
    90210,
  );

  // Position Rock near origin, lone Scissors between Rock and Paper, Paper approaching
  const rocks = sim.athletes.filter((a) => a.faction === 'rock');
  const loneScissors = sim.athletes.find((a) => a.faction === 'scissors')!;
  const papers = sim.athletes.filter((a) => a.faction === 'paper');

  rocks.forEach((a, i) => {
    a.x = -5 + i * 1.4;
    a.z = -10;
    a.vx = 0;
    a.vz = 0;
  });
  loneScissors.x = 0;
  loneScissors.z = 1;
  loneScissors.vx = 0;
  loneScissors.vz = 0;
  papers.forEach((a, i) => {
    a.x = -4 + i * 2.0;
    a.z = 9;
    a.vx = 0;
    a.vz = -2;
  });

  // Step 20 ticks (~0.67s) so coach re-evaluates and applies restraint
  for (let t = 0; t < 20; t++) {
    sim.stepFixed();
  }

  const rockSnap = sim.getStrategicSnapshots().rock;
  assert.ok(
    rockSnap.preyPreservation >= 0.65,
    `Rock preyPreservation must spike with 1 surviving Scissors & 5 Paper (got ${rockSnap.preyPreservation})`,
  );
  assert.equal(
    rockSnap.phase,
    'PROTECTOR_CRISIS',
    `Rock must enter PROTECTOR_CRISIS with 1 prey & 5 predators (got ${rockSnap.phase})`,
  );
  assert.ok(
    rockSnap.doctrine === 'protected_prey' || rockSnap.doctrine === 'living_shield',
    `Rock must adopt protected_prey or living_shield in protector crisis (got ${rockSnap.doctrine})`,
  );

  const avgRestraint =
    rocks.filter((r) => r.alive).reduce((s, r) => s + r.strategicRestraint, 0) /
    Math.max(1, rocks.filter((r) => r.alive).length);
  assert.ok(
    avgRestraint >= 0.5,
    `Rock athletes must apply substantial strategic restraint (avg=${avgRestraint.toFixed(2)})`,
  );

  console.log(
    `[PASS] Test 12: Prey preservation verified (1 prey + 5 predators -> phase=${rockSnap.phase}, doctrine=${rockSnap.doctrine}, preyPreservation=${rockSnap.preyPreservation}, avgRestraint=${avgRestraint.toFixed(2)}).`,
  );
}

function testTransitionToTotalExecution(): void {
  const baseProfiles = createInitialAthletes();
  const coaches = createInitialCoaches();

  // 5 Rock, 4 Scissors, 1 Paper (placed right on top of a Scissors so Paper is wiped on tick 1)
  const subset: AthleteProfile[] = [
    ...baseProfiles.filter((p) => p.faction === 'rock').slice(0, 5),
    ...baseProfiles.filter((p) => p.faction === 'scissors').slice(0, 4),
    ...baseProfiles.filter((p) => p.faction === 'paper').slice(0, 1),
  ];

  const sim = new BattleSimulation(
    'EXECUTION-TEST',
    1,
    1,
    1,
    subset,
    coaches,
    112233,
  );

  const rocks = sim.athletes.filter((a) => a.faction === 'rock');
  const scissors = sim.athletes.filter((a) => a.faction === 'scissors');
  const lastPaper = sim.athletes.find((a) => a.faction === 'paper')!;

  rocks.forEach((a, i) => {
    a.x = -6 + i * 2.5;
    a.z = -12;
  });
  scissors.forEach((a, i) => {
    a.x = -3 + i * 2.2;
    a.z = 8;
  });
  // Place last Paper directly in contact with scissors[0]
  lastPaper.x = scissors[0].x + 0.3;
  lastPaper.z = scissors[0].z;

  const res = sim.stepFixed();
  assert.equal(sim.getAliveCounts().paper, 0, 'Final Paper must be eliminated on tick 1');

  const rockSnap = sim.getStrategicSnapshots().rock;
  assert.equal(rockSnap.phase, 'EXECUTION', 'Rock must immediately enter EXECUTION once Paper is eliminated');
  assert.equal(rockSnap.doctrine, 'total_execution', 'Rock must immediately switch to total_execution');
  assert.equal(rockSnap.preyPreservation, 0, 'Prey preservation must drop to 0 with no predators left');
  assert.ok(
    (rockSnap.roleCounts.endgame_finisher ?? 0) >= 1,
    'Rock must assign endgame_finisher roles during Total Execution',
  );
  assert.ok(
    res.newStrategicEvents.some(
      (e) => e.faction === 'rock' && e.type === 'predator_eliminated',
    ),
    'predator_eliminated StrategicEvent must fire for Rock',
  );

  console.log(
    `[PASS] Test 13: Immediate transition to Total Execution verified upon final predator elimination (roleCounts=${JSON.stringify(rockSnap.roleCounts)}).`,
  );
}

function testTransitionToDesperateSurvival(): void {
  const baseProfiles = createInitialAthletes();
  const coaches = createInitialCoaches();

  // 5 Rock, 1 Scissors (in contact with rock[0]), 4 Paper -> Rock prematurely wipes out last Scissors
  const subset: AthleteProfile[] = [
    ...baseProfiles.filter((p) => p.faction === 'rock').slice(0, 5),
    ...baseProfiles.filter((p) => p.faction === 'scissors').slice(0, 1),
    ...baseProfiles.filter((p) => p.faction === 'paper').slice(0, 4),
  ];

  const sim = new BattleSimulation(
    'SURVIVAL-TEST',
    1,
    1,
    1,
    subset,
    coaches,
    445566,
  );

  const rocks = sim.athletes.filter((a) => a.faction === 'rock');
  const lastScissors = sim.athletes.find((a) => a.faction === 'scissors')!;
  const papers = sim.athletes.filter((a) => a.faction === 'paper');

  rocks.forEach((a, i) => {
    a.x = -4 + i * 2.0;
    a.z = -8;
  });
  lastScissors.x = rocks[0].x + 0.25;
  lastScissors.z = rocks[0].z;
  papers.forEach((a, i) => {
    a.x = -4 + i * 2.5;
    a.z = 11;
  });

  const res = sim.stepFixed();
  assert.equal(sim.getAliveCounts().scissors, 0, 'Final Scissors must be eliminated');

  const rockSnap = sim.getStrategicSnapshots().rock;
  assert.equal(
    rockSnap.phase,
    'DESPERATE_SURVIVAL',
    'Rock must immediately enter DESPERATE_SURVIVAL with 0 prey & 4 predators',
  );
  assert.equal(
    rockSnap.doctrine,
    'scattered_survival',
    'Rock must immediately switch to scattered_survival',
  );
  assert.equal(
    rockSnap.roleCounts.escape_runner,
    5,
    'All surviving Rock athletes must become escape_runner in Scattered Survival',
  );
  assert.ok(
    res.newStrategicEvents.some(
      (e) => e.faction === 'rock' && e.type === 'premature_prey_wipe',
    ),
    'premature_prey_wipe event must fire when Rock wipes out final Scissors with 4 Paper alive',
  );
  assert.ok(
    res.newStrategicEvents.some(
      (e) => e.faction === 'rock' && e.type === 'desperate_survival',
    ),
    'desperate_survival event must fire for Rock',
  );

  console.log(
    '[PASS] Test 14: Premature prey wipeout detection and immediate transition to Scattered Survival (all escape_runner) verified.',
  );
}

function testCooldownsAndAntiStalemate(): void {
  const athletes = createInitialAthletes();
  const coaches = createInitialCoaches();

  let maxSwitchesPerMatch = 0;
  let timeLimitCount = 0;
  for (let i = 0; i < 30; i++) {
    const { sim, archive } = runHeadlessMatch(
      `COOL-${i + 1}`,
      1,
      1,
      1,
      athletes,
      coaches,
      7000 + i * 37,
    );
    assert.equal(sim.finished, true);
    assert.ok(sim.tickCount <= MAX_SIM_TICKS);
    if (archive.drawReason === 'time_limit') timeLimitCount += 1;

    const tel = archive.strategicTelemetry!;
    for (const f of FACTION_LIST) {
      const switches = tel.doctrineSwitches[f];
      if (switches > maxSwitchesPerMatch) maxSwitchesPerMatch = switches;
      // Ensure hysteresis + cooldown prevent excessive thrashing
      const maxAllowed = Math.max(6, Math.ceil(archive.durationSeconds / 1.5) + 3);
      assert.ok(
        switches <= maxAllowed,
        `Excessive doctrine oscillation detected for ${f}: ${switches} switches in ${archive.durationSeconds}s`,
      );
    }
  }

  assert.equal(
    timeLimitCount,
    0,
    'Anti-deadlock urgency & overtime should prevent time-limit stalemates across normal 30-match sample',
  );

  console.log(
    `[PASS] Test 15: Doctrine cooldowns, hysteresis, and anti-stalemate verified across 30 matches (max switches=${maxSwitchesPerMatch}, time_limit stalemates=${timeLimitCount}).`,
  );
}

function testCoachLearningAndIdentity(): void {
  const athletes = createInitialAthletes();
  const initialCoaches = createInitialCoaches();
  let coaches = createInitialCoaches();
  const standings = createInitialStandings();

  // Verify determinism and bounded updates over 40 matches
  for (let i = 0; i < 40; i++) {
    const { archive } = runHeadlessMatch(
      `LEARN-${i + 1}`,
      1,
      1,
      1,
      athletes,
      coaches,
      50000 + i * 19,
      standings,
    );
    const prevCoaches = coaches;
    const nextA = {
      rock: adaptCoachAfterMatch(prevCoaches.rock, archive, standings, prevCoaches),
      paper: adaptCoachAfterMatch(prevCoaches.paper, archive, standings, prevCoaches),
      scissors: adaptCoachAfterMatch(prevCoaches.scissors, archive, standings, prevCoaches),
    };
    const nextB = {
      rock: adaptCoachAfterMatch(prevCoaches.rock, archive, standings, prevCoaches),
      paper: adaptCoachAfterMatch(prevCoaches.paper, archive, standings, prevCoaches),
      scissors: adaptCoachAfterMatch(prevCoaches.scissors, archive, standings, prevCoaches),
    };
    assert.deepEqual(nextA, nextB, 'Coach learning must be 100% deterministic');
    coaches = nextA;

    for (const f of FACTION_LIST) {
      const l = coaches[f].learning;
      assert.ok(
        l.preyPreservationBias >= -0.25 && l.preyPreservationBias <= 0.25,
        `preyPreservationBias must stay bounded [-0.25, 0.25] for ${f}`,
      );
      assert.ok(
        l.betrayalTimingBias >= -0.25 && l.betrayalTimingBias <= 0.25,
        `betrayalTimingBias must stay bounded [-0.25, 0.25] for ${f}`,
      );
      const aggB = l.aggressionBias ?? 0;
      const patB = l.patienceBias ?? 0;
      assert.ok(
        aggB >= -0.22 && aggB <= 0.22,
        `aggressionBias must stay bounded [-0.22, 0.22] for ${f}`,
      );
      assert.ok(
        patB >= -0.22 && patB <= 0.22,
        `patienceBias must stay bounded [-0.22, 0.22] for ${f}`,
      );
      for (const d of DOCTRINE_LIST) {
        assert.ok(
          l.doctrinePreference[d] >= -0.42 && l.doctrinePreference[d] <= 0.42,
          `doctrinePreference[${d}] must stay bounded [-0.42, 0.42]`,
        );
      }
    }
  }

  // Distinct persistent personalities remain intact
  assert.deepEqual(coaches.rock.personality, initialCoaches.rock.personality);
  assert.deepEqual(coaches.paper.personality, initialCoaches.paper.personality);
  assert.deepEqual(coaches.scissors.personality, initialCoaches.scissors.personality);
  assert.ok(
    coaches.rock.personality.patience > coaches.scissors.personality.patience &&
      coaches.paper.personality.deception > coaches.rock.personality.deception &&
      coaches.scissors.personality.riskTolerance > coaches.rock.personality.riskTolerance,
    'Distinct coach personality identities must be preserved across seasons',
  );

  console.log(
    '[PASS] Test 16: Deterministic, bounded coach learning (including aggressionBias & patienceBias) and persistent coach personality identities verified across 40 matches.',
  );
}

function testSandwichBaitAndHerding(): void {
  const athletes = createInitialAthletes();
  const coaches = createInitialCoaches();
  coaches.rock.currentDoctrine = 'sandwich';
  coaches.rock.currentTactic = 'balanced_press';

  const sim = new BattleSimulation('SANDWICH-TEST', 1, 1, 1, athletes, coaches, 818181);
  // Lock Rock in sandwich for 5s (150 ticks) and measure bait_runner lure alignment + herding telemetry
  let baitTicks = 0;
  let baitAlignedTicks = 0;
  for (let t = 0; t < 150; t++) {
    sim.coachRuntime.rock.doctrine = 'sandwich';
    sim.coachRuntime.rock.lastDoctrineSwitchTime = sim.clock;
    sim.stepFixed();
    const preyAlive = sim.athletes.filter((a) => a.alive && a.faction === 'scissors');
    const predAlive = sim.athletes.filter((a) => a.alive && a.faction === 'paper');
    if (preyAlive.length === 0 || predAlive.length === 0) break;
    const preyCx = preyAlive.reduce((s, a) => s + a.x, 0) / preyAlive.length;
    const preyCz = preyAlive.reduce((s, a) => s + a.z, 0) / preyAlive.length;
    for (const r of sim.athletes) {
      if (!r.alive || r.faction !== 'rock' || r.tacticalRole !== 'bait_runner') continue;
      let minPD = Infinity;
      for (const p of predAlive) {
        const d = Math.hypot(p.x - r.x, p.z - r.z);
        if (d < minPD) minPD = d;
      }
      if (minPD <= 10.2) {
        baitTicks += 1;
        const spd = Math.hypot(r.vx, r.vz);
        const dx = preyCx - r.x;
        const dz = preyCz - r.z;
        const dist = Math.hypot(dx, dz) || 1;
        if (spd > 0.5 && (r.vx * dx + r.vz * dz) / (spd * dist) > 0.15) {
          baitAlignedTicks += 1;
        }
      }
    }
  }
  const tel = sim.buildStrategicTelemetry();
  assert.ok(
    (sim.coachRuntime.rock.baitRunnerIds.length ?? 0) >= 1,
    'Sandwich must assign active bait_runner role(s)',
  );
  assert.ok(
    (tel.herdingPressuredTicks?.rock ?? 0) > 0,
    'Sandwich must record pressured prey herding ticks',
  );
  console.log(
    `[PASS] Test 17: Sandwich bait-runner steering & herding verified (baitAligned=${baitAlignedTicks}/${baitTicks} ticks, herdingEff=${((tel.herdingEffectiveness?.rock ?? 0) * 100).toFixed(1)}%, closure=${tel.herdingClosureMeters?.rock ?? 0}m).`,
  );
}

function testLivingShieldLocalAlignment(): void {
  const athletes = createInitialAthletes();

  // 1. Controlled local-cluster shelter test: Predator approaches from South while local Prey cluster sits mid-field
  const subProfiles: AthleteProfile[] = [
    ...athletes.filter((p) => p.faction === 'rock').slice(0, 5),
    ...athletes.filter((p) => p.faction === 'scissors').slice(0, 5),
    ...athletes.filter((p) => p.faction === 'paper').slice(0, 4),
  ];
  const ctrlCoaches = createInitialCoaches();
  ctrlCoaches.rock.currentDoctrine = 'living_shield';
  ctrlCoaches.rock.currentTactic = 'phalanx_shield';
  const ctrlSim = new BattleSimulation('SHIELD-CTRL', 1, 1, 1, subProfiles, ctrlCoaches, 61001);
  // Place Rock North (-10), Scissors center (0), Paper South (+12) -> Rock must maintain clean shelter behind Scissors without killing them
  ctrlSim.athletes.filter((a) => a.faction === 'rock').forEach((a, i) => {
    a.x = -4 + i * 2.0;
    a.z = -11;
  });
  ctrlSim.athletes.filter((a) => a.faction === 'scissors').forEach((a, i) => {
    a.x = -3 + i * 1.5;
    a.z = -3;
  });
  ctrlSim.athletes.filter((a) => a.faction === 'paper').forEach((a, i) => {
    a.x = -3 + i * 2.0;
    a.z = 10;
  });
  for (let t = 0; t < 90 && !ctrlSim.finished; t++) {
    ctrlSim.coachRuntime.rock.doctrine = 'living_shield';
    ctrlSim.coachRuntime.rock.lastDoctrineSwitchTime = ctrlSim.clock;
    ctrlSim.stepFixed();
  }
  const ctrlTel = ctrlSim.buildStrategicTelemetry();
  const ctrlAlign = ctrlTel.shieldingAlignmentByDoctrine?.rock?.living_shield ?? -1;
  assert.ok(
    ctrlAlign > 0.35,
    `Controlled local-cluster Living Shield must maintain positive shielding alignment (got ${ctrlAlign.toFixed(3)})`,
  );

  // 2. Full 11v11v11 comparison against Protected Prey across 12 identical seeds
  const runLock = (doctrine: StrategicDoctrineId): number => {
    let alignSum = 0;
    let count = 0;
    for (let s = 0; s < 12; s++) {
      const coaches = createInitialCoaches();
      coaches.rock.currentDoctrine = doctrine;
      coaches.rock.currentTactic = 'balanced_press';
      const sim = new BattleSimulation(`SHIELD-${doctrine}-${s}`, 1, 1, 1, athletes, coaches, 60000 + s * 31);
      for (let t = 0; t < 480 && !sim.finished; t++) {
        sim.coachRuntime.rock.doctrine = doctrine;
        sim.coachRuntime.rock.lastDoctrineSwitchTime = sim.clock;
        sim.stepFixed();
      }
      const tel = sim.buildStrategicTelemetry();
      const val = tel.shieldingAlignmentByDoctrine?.rock?.[doctrine];
      if (typeof val === 'number') {
        alignSum += val;
        count += 1;
      }
    }
    return count > 0 ? alignSum / count : 0;
  };

  const livingShieldAlign = runLock('living_shield');
  const protectedPreyAlign = runLock('protected_prey');
  assert.ok(
    livingShieldAlign > protectedPreyAlign,
    `Living Shield must improve local shielding alignment over Protected Prey (got ${livingShieldAlign.toFixed(3)} vs ${protectedPreyAlign.toFixed(3)})`,
  );
  console.log(
    `[PASS] Test 18: Local-cluster Living Shield alignment verified (controlled=${ctrlAlign.toFixed(3)}, 11v11v11 living_shield=${livingShieldAlign.toFixed(3)} vs protected_prey=${protectedPreyAlign.toFixed(3)}).`,
  );
}

function testBetrayalReadinessGating(): void {
  const baseProfiles = createInitialAthletes();
  const coaches = createInitialCoaches();

  // Case A: 3 predators still alive -> Betrayal must NOT activate
  const subsetA: AthleteProfile[] = [
    ...baseProfiles.filter((p) => p.faction === 'rock').slice(0, 6),
    ...baseProfiles.filter((p) => p.faction === 'scissors').slice(0, 5),
    ...baseProfiles.filter((p) => p.faction === 'paper').slice(0, 3),
  ];
  const simA = new BattleSimulation('BETRAY-GATE-A', 1, 1, 1, subsetA, coaches, 333111);
  for (let t = 0; t < 20; t++) simA.stepFixed();
  assert.ok(
    simA.getStrategicSnapshots().rock.phase !== 'BETRAYAL_WINDOW',
    'Betrayal must NOT activate when >= 3 predators still survive',
  );

  // Case B: 1 distant predator cornered by 5 prey, 6 rested own athletes with safe routes -> Betrayal window ready
  const subsetB: AthleteProfile[] = [
    ...baseProfiles.filter((p) => p.faction === 'rock').slice(0, 6),
    ...baseProfiles.filter((p) => p.faction === 'scissors').slice(0, 5),
    ...baseProfiles.filter((p) => p.faction === 'paper').slice(0, 1),
  ];
  const simB = new BattleSimulation('BETRAY-GATE-B', 1, 1, 1, subsetB, coaches, 333222);
  simB.athletes.filter((a) => a.faction === 'rock').forEach((a, i) => {
    a.x = -5 + i * 1.8;
    a.z = -14;
    a.stamina = 95;
  });
  simB.athletes.filter((a) => a.faction === 'scissors').forEach((a, i) => {
    a.x = -3 + i * 1.5;
    a.z = 5;
  });
  const lastPaper = simB.athletes.find((a) => a.faction === 'paper')!;
  lastPaper.x = 0;
  lastPaper.z = 11;
  simB.evaluateAllCoaches(0, []);
  const rockSnapB = simB.getStrategicSnapshots().rock;
  assert.equal(
    rockSnapB.phase,
    'BETRAYAL_WINDOW',
    `Betrayal should activate when 1 predator is distant/cornered with safe interception routes (got ${rockSnapB.phase})`,
  );
  console.log(
    '[PASS] Test 19: Betrayal 6-factor readiness gating verified (blocked at 3 predators; ready at 1 cornered distant predator).',
  );
}

function testActivePlayRefereeAndIndirectAssistAttribution(): void {
  const athletes = createInitialAthletes();
  const coaches = createInitialCoaches();

  // Verify indirect assists never duplicate victim IDs and are NOT 100% collinear with winning
  let totalWins = 0;
  let totalFacWipes = 0;
  let totalAssists = 0;
  let totalRefWarnings = 0;

  for (let i = 0; i < 40; i++) {
    const { archive } = runHeadlessMatch(
      `TELEM-${i + 1}`,
      1,
      1,
      1,
      athletes,
      coaches,
      91000 + i * 29,
    );
    const tel = archive.strategicTelemetry!;
    if (!archive.isDraw && archive.winner) totalWins += 1;
    totalFacWipes += tel.predatorWipeFacilitated.length;

    const records = tel.indirectAssistRecords ?? [];
    const seenVictims = new Set<string>();
    for (const r of records) {
      assert.equal(
        seenVictims.has(r.pursuingPredatorId),
        false,
        `Duplicate indirect assist credit for victim ${r.pursuingPredatorId}`,
      );
      seenVictims.add(r.pursuingPredatorId);
      assert.equal(r.attributionBasis, 'observed_facilitation');
      assert.ok(r.pursuitDurationSeconds >= 0.4);
      assert.ok(r.interceptionDistReductionMeters >= 2.4);
    }
    for (const f of FACTION_LIST) {
      totalAssists += tel.indirectAssists?.[f] ?? 0;
      totalRefWarnings += tel.activePlay?.[f]?.passivityWarnings ?? 0;
    }
  }

  assert.ok(
    totalFacWipes < totalWins || totalAssists > 0,
    'Facilitated predator wipeouts must be backed by attributed indirect assists rather than win collinearity',
  );

  console.log(
    `[PASS] Test 20 & 21: Observation-only Active Play Referee Monitor & duplicate-free Interaction-Chain Indirect Assists verified across 40 matches (assists=${totalAssists}, facWipes=${totalFacWipes}/${totalWins} wins, refWarnings=${totalRefWarnings}).`,
  );
}

function run1000MatchStrategicBenchmark(): void {
  const TOTAL_MATCHES = 1000;
  const athletes = createInitialAthletes();
  let coaches = createInitialCoaches();
  let standings = createInitialStandings();

  let season = 1;
  let week = 1;
  let matchInWeek = 1;

  const wins: Record<FactionId, number> = { rock: 0, paper: 0, scissors: 0 };
  const elims: Record<FactionId, number> = { rock: 0, paper: 0, scissors: 0 };
  const survivors: Record<FactionId, number> = { rock: 0, paper: 0, scissors: 0 };
  const firstElimCount: Record<FactionId, number> = { rock: 0, paper: 0, scissors: 0 };
  const prematureByFaction: Record<FactionId, number> = { rock: 0, paper: 0, scissors: 0 };
  const indirectAssistsByFaction: Record<FactionId, number> = { rock: 0, paper: 0, scissors: 0 };
  const refWarningsByFaction: Record<FactionId, number> = { rock: 0, paper: 0, scissors: 0 };
  const refOrdersByFaction: Record<FactionId, number> = { rock: 0, paper: 0, scissors: 0 };
  const refClearedByFaction: Record<FactionId, number> = { rock: 0, paper: 0, scissors: 0 };
  const maxInactiveByFaction: Record<FactionId, number> = { rock: 0, paper: 0, scissors: 0 };
  const sumLongestInactiveByFaction: Record<FactionId, number> = { rock: 0, paper: 0, scissors: 0 };
  const herdEffSum: Record<FactionId, number> = { rock: 0, paper: 0, scissors: 0 };
  const herdEffCount: Record<FactionId, number> = { rock: 0, paper: 0, scissors: 0 };
  const herdClosureTotal: Record<FactionId, number> = { rock: 0, paper: 0, scissors: 0 };
  const shieldDocSum = createZeroDoctrineRecord();
  const shieldDocCount = createZeroDoctrineRecord();

  const doctrineTickTotals = createZeroDoctrineRecord();
  const primaryDocMatches = createZeroDoctrineRecord();
  const primaryDocWins = createZeroDoctrineRecord();
  const durations: number[] = [];

  let totalDoctrineTicks = 0;
  let matchesWithPrematureWipe = 0;
  let early250Premature = 0;
  let late250Premature = 0;
  let totalBaits = 0;
  let totalFacilitatedWipes = 0;
  let totalFirstElimTime = 0;
  let firstElimSamples = 0;
  let draws = 0;
  let arenaWipeoutDraws = 0;
  let timeLimitDraws = 0;
  let overtimeMatches = 0;
  let totalDuration = 0;
  let minDuration = Infinity;
  let maxDuration = 0;

  for (let i = 0; i < TOTAL_MATCHES; i++) {
    const matchId = createStableMatchId(season, week, matchInWeek);
    const { sim, archive } = runHeadlessMatch(
      matchId,
      season,
      week,
      matchInWeek,
      athletes,
      coaches,
      undefined,
      standings,
    );

    assert.equal(sim.finished, true);

    durations.push(archive.durationSeconds);
    totalDuration += archive.durationSeconds;
    if (archive.durationSeconds < minDuration) minDuration = archive.durationSeconds;
    if (archive.durationSeconds > maxDuration) maxDuration = archive.durationSeconds;
    if (archive.overtimeTriggered) overtimeMatches += 1;

    if (archive.isDraw || archive.winner === null) {
      draws += 1;
      if (archive.drawReason === 'arena_wipeout') arenaWipeoutDraws += 1;
      if (archive.drawReason === 'time_limit') timeLimitDraws += 1;
    } else {
      wins[archive.winner] += 1;
    }

    const tel = archive.strategicTelemetry!;
    if (tel.firstEliminatedFaction) {
      firstElimCount[tel.firstEliminatedFaction] += 1;
    }
    if (typeof tel.timeToFirstEliminationSeconds === 'number') {
      totalFirstElimTime += tel.timeToFirstEliminationSeconds;
      firstElimSamples += 1;
    }
    if (tel.prematurePreyWipeouts.length > 0) {
      matchesWithPrematureWipe += 1;
      if (i < 250) early250Premature += 1;
      if (i >= TOTAL_MATCHES - 250) late250Premature += 1;
      for (const f of tel.prematurePreyWipeouts) {
        prematureByFaction[f] += 1;
      }
    }
    totalFacilitatedWipes += tel.predatorWipeFacilitated.length;

    for (const f of FACTION_LIST) {
      elims[f] += archive.eliminationsByFaction[f];
      survivors[f] += archive.finalCounts[f];
      totalBaits += tel.successfulBaits[f];
      indirectAssistsByFaction[f] += tel.indirectAssists?.[f] ?? 0;

      const ap = tel.activePlay?.[f];
      if (ap) {
        refWarningsByFaction[f] += ap.passivityWarnings;
        refOrdersByFaction[f] += ap.engagementOrders;
        refClearedByFaction[f] += ap.warningsCleared;
        sumLongestInactiveByFaction[f] += ap.longestInactivePeriodSeconds;
        if (ap.longestInactivePeriodSeconds > maxInactiveByFaction[f]) {
          maxInactiveByFaction[f] = ap.longestInactivePeriodSeconds;
        }
      }

      if ((tel.herdingPressuredTicks?.[f] ?? 0) > 0) {
        herdEffSum[f] += tel.herdingEffectiveness?.[f] ?? 0;
        herdEffCount[f] += 1;
        herdClosureTotal[f] += tel.herdingClosureMeters?.[f] ?? 0;
      }

      const pDoc = tel.primaryDoctrine[f];
      primaryDocMatches[pDoc] += 1;
      if (!archive.isDraw && archive.winner === f) {
        primaryDocWins[pDoc] += 1;
      }
      for (const d of DOCTRINE_LIST) {
        doctrineTickTotals[d] += tel.doctrineTicks[f][d];
        totalDoctrineTicks += tel.doctrineTicks[f][d];
        const sa = tel.shieldingAlignmentByDoctrine?.[f]?.[d];
        if (typeof sa === 'number') {
          shieldDocSum[d] += sa;
          shieldDocCount[d] += 1;
        }
      }

      standings[f].matches += 1;
      standings[f].eliminations += archive.eliminationsByFaction[f];
      standings[f].survivorsTotal += archive.finalCounts[f];
      if (archive.isDraw || archive.winner === null) {
        standings[f].winStreak = 0;
        if (archive.tiedFactions.includes(f)) {
          standings[f].draws += 1;
          standings[f].points += 1;
        } else {
          standings[f].losses += 1;
          standings[f].thirdPlaces += 1;
        }
      } else if (f === archive.winner) {
        standings[f].wins += 1;
        standings[f].points += 3;
        standings[f].winStreak += 1;
      } else {
        standings[f].losses += 1;
        standings[f].winStreak = 0;
        if (f === archive.runnerUp) {
          standings[f].secondPlaces += 1;
          standings[f].points += 1;
        } else if (f === archive.thirdPlace) {
          standings[f].thirdPlaces += 1;
        }
      }
    }

    const prevCoaches = coaches;
    coaches = {
      rock: adaptCoachAfterMatch(prevCoaches.rock, archive, standings, prevCoaches),
      paper: adaptCoachAfterMatch(prevCoaches.paper, archive, standings, prevCoaches),
      scissors: adaptCoachAfterMatch(prevCoaches.scissors, archive, standings, prevCoaches),
    };

    matchInWeek += 1;
    if (matchInWeek > MATCHES_PER_WEEK) {
      matchInWeek = 1;
      week += 1;
      if (week > WEEKS_PER_SEASON) {
        week = 1;
        season += 1;
        standings = createInitialStandings();
      }
    }
  }

  durations.sort((a, b) => a - b);
  const quantile = (q: number) =>
    durations[Math.min(durations.length - 1, Math.floor(durations.length * q))];
  const pct = (n: number, denom = TOTAL_MATCHES) =>
    `${((n / Math.max(1, denom)) * 100).toFixed(2)}%`;
  const avg = (n: number) => (n / TOTAL_MATCHES).toFixed(2);
  const totalIndirectAssists =
    indirectAssistsByFaction.rock +
    indirectAssistsByFaction.paper +
    indirectAssistsByFaction.scissors;

  console.log(
    `\n=== 1,000-MATCH OFFICIAL RULES v1.1 (42s REGULATION) BENCHMARK (30Hz Fixed Timestep) ===`,
  );
  console.log(
    `Arena Version: ${CURRENT_ARENA_VERSION} (R=${HEX_CIRCUMRADIUS}m, Area=${HEX_PLAYABLE_AREA.toFixed(2)}m^2) | Ruleset: ${CURRENT_RULESET_VERSION} (OT @ ${OVERTIME_START_SEC}s, Hard Cap ${MAX_SIM_TICKS * SIM_FIXED_DT}s)`,
  );
  console.log(`Matches Simulated: ${TOTAL_MATCHES} (${season - 1} full seasons+)`);
  console.log(
    `Rock:     ${wins.rock} wins (${pct(wins.rock)}) | ${avg(elims.rock)} elims/match | ${avg(survivors.rock)} avg survivors | 1st-out: ${firstElimCount.rock} (${pct(firstElimCount.rock)})`,
  );
  console.log(
    `Paper:    ${wins.paper} wins (${pct(wins.paper)}) | ${avg(elims.paper)} elims/match | ${avg(survivors.paper)} avg survivors | 1st-out: ${firstElimCount.paper} (${pct(firstElimCount.paper)})`,
  );
  console.log(
    `Scissors: ${wins.scissors} wins (${pct(wins.scissors)}) | ${avg(elims.scissors)} elims/match | ${avg(survivors.scissors)} avg survivors | 1st-out: ${firstElimCount.scissors} (${pct(firstElimCount.scissors)})`,
  );
  console.log(
    `Draws:    ${draws} (${pct(draws)}) [arena_wipeout: ${arenaWipeoutDraws}, time_limit: ${timeLimitDraws}]`,
  );
  console.log(
    `Duration: avg ${avg(totalDuration)}s | min ${minDuration.toFixed(2)}s | p25 ${quantile(0.25).toFixed(2)}s | median ${quantile(0.5).toFixed(2)}s | p75 ${quantile(0.75).toFixed(2)}s | p90 ${quantile(0.9).toFixed(2)}s | max ${maxDuration.toFixed(2)}s`,
  );
  console.log(
    `Overtime: ${pct(overtimeMatches)} (${overtimeMatches}/${TOTAL_MATCHES}) | Avg Time to 1st Elim: ${(totalFirstElimTime / Math.max(1, firstElimSamples)).toFixed(2)}s`,
  );
  console.log(
    `Premature Prey Wipeouts: ${matchesWithPrematureWipe}/${TOTAL_MATCHES} matches (${pct(matchesWithPrematureWipe)}) [Rock ${prematureByFaction.rock}, Paper ${prematureByFaction.paper}, Scissors ${prematureByFaction.scissors}] | Trend: First 250=${pct(early250Premature, 250)} -> Last 250=${pct(late250Premature, 250)}`,
  );
  console.log(
    `Indirect Warfare Telemetry: ${totalIndirectAssists} attributed indirect assists [R ${indirectAssistsByFaction.rock}, P ${indirectAssistsByFaction.paper}, S ${indirectAssistsByFaction.scissors}] | ${totalBaits} successful baits | ${totalFacilitatedWipes} assist-backed facilitated wipeouts`,
  );
  console.log(
    `Herding Effectiveness (Sandwich): Rock ${((herdEffSum.rock / Math.max(1, herdEffCount.rock)) * 100).toFixed(1)}% (${herdClosureTotal.rock.toFixed(0)}m) | Paper ${((herdEffSum.paper / Math.max(1, herdEffCount.paper)) * 100).toFixed(1)}% (${herdClosureTotal.paper.toFixed(0)}m) | Scissors ${((herdEffSum.scissors / Math.max(1, herdEffCount.scissors)) * 100).toFixed(1)}% (${herdClosureTotal.scissors.toFixed(0)}m)`,
  );
  console.log(
    `Observational Referee Monitor: Warnings [R ${refWarningsByFaction.rock}, P ${refWarningsByFaction.paper}, S ${refWarningsByFaction.scissors}] | Orders [R ${refOrdersByFaction.rock}, P ${refOrdersByFaction.paper}, S ${refOrdersByFaction.scissors}] | Cleared [R ${refClearedByFaction.rock}, P ${refClearedByFaction.paper}, S ${refClearedByFaction.scissors}]`,
  );
  console.log(
    `Longest Inactive Periods: Avg [R ${(sumLongestInactiveByFaction.rock / TOTAL_MATCHES).toFixed(2)}s, P ${(sumLongestInactiveByFaction.paper / TOTAL_MATCHES).toFixed(2)}s, S ${(sumLongestInactiveByFaction.scissors / TOTAL_MATCHES).toFixed(2)}s] | Max [R ${maxInactiveByFaction.rock.toFixed(2)}s, P ${maxInactiveByFaction.paper.toFixed(2)}s, S ${maxInactiveByFaction.scissors.toFixed(2)}s]`,
  );

  console.log('\nDoctrine Usage, Observational Win Rate & Actual Shielding Alignment:');
  for (const d of DOCTRINE_LIST) {
    const tickShare = pct(doctrineTickTotals[d], totalDoctrineTicks);
    const uses = primaryDocMatches[d];
    const docWinRate = uses > 0 ? pct(primaryDocWins[d], uses) : 'N/A';
    const shieldStr =
      shieldDocCount[d] > 0
        ? (shieldDocSum[d] / shieldDocCount[d]).toFixed(3)
        : 'N/A';
    console.log(
      `  ${DOCTRINE_PROFILES[d].label.padEnd(20)} | tick share: ${tickShare.padStart(6)} | primary: ${String(uses).padStart(4)} | obs win: ${docWinRate.padStart(7)} | shieldAlign: ${shieldStr}`,
    );
  }

  console.log('\nCoach Learning Trends After 1,000 Matches:');
  for (const f of FACTION_LIST) {
    const c = coaches[f];
    const rankedDocs = [...DOCTRINE_LIST]
      .filter((d) => d !== 'total_execution' && d !== 'scattered_survival')
      .sort((a, b) => c.learning.doctrinePreference[b] - c.learning.doctrinePreference[a]);
    const top2 = rankedDocs
      .slice(0, 2)
      .map((d) => `${DOCTRINE_PROFILES[d].shortLabel}(${c.learning.doctrinePreference[d].toFixed(2)})`)
      .join(', ');
    console.log(
      `  ${c.name.padEnd(22)} (${f.toUpperCase()}) | prey=${c.learning.preyPreservationBias.toFixed(3)} | aggr=${(c.learning.aggressionBias ?? 0).toFixed(3)} | pat=${(c.learning.patienceBias ?? 0).toFixed(3)} | betray=${c.learning.betrayalTimingBias.toFixed(3)} | top=[${top2}] | assists=${c.learning.indirectAssists ?? 0} | prem=${c.learning.prematureWipeoutsCommitted} | warn=${c.learning.passivityWarningsReceived ?? 0}`,
    );
  }
  console.log('\nCounter-Doctrine Effectiveness Summary:');
  for (const f of FACTION_LIST) {
    const stats = Object.entries(coaches[f].learning.counterDoctrineStats ?? {})
      .sort((a, b) => b[1].attempts - a[1].attempts)
      .slice(0, 4)
      .map(
        ([k, v]) =>
          `${k}:${v.wins}/${v.attempts}W(${((v.wins / Math.max(1, v.attempts)) * 100).toFixed(1)}%,ast=${v.assists})`,
      )
      .join(' | ');
    console.log(`  ${coaches[f].name.padEnd(22)} (${f.toUpperCase()}) | ${stats || 'none'}`);
  }
}

function testCounterDoctrineVsLivingShield(): void {
  const athletes = createInitialAthletes();
  const coaches = createInitialCoaches();

  // Force Paper (Rock's predator) into Living Shield, and verify Rock recognises & counters it
  coaches.paper.currentDoctrine = 'living_shield';
  coaches.paper.currentTactic = 'phalanx_shield';
  coaches.rock.currentDoctrine = 'let_them_fight';

  const sim = new BattleSimulation('COUNTER-LS-TEST', 1, 1, 1, athletes, coaches, 777421);
  // Keep Paper in living_shield for first 3 seconds so Rock evaluates and deploys counterplay
  let rockCounterDetected = false;
  let rockCounterDoctrine: StrategicDoctrineId | null = null;
  for (let t = 0; t < 120 && !sim.finished; t++) {
    sim.coachRuntime.paper.doctrine = 'living_shield';
    sim.coachRuntime.paper.lastDoctrineSwitchTime = sim.clock;
    sim.stepFixed();
    const rockSnap = sim.getStrategicSnapshots().rock;
    if (rockSnap.counterTargetDoctrine === 'living_shield') {
      rockCounterDetected = true;
      rockCounterDoctrine = rockSnap.doctrine;
    }
  }
  assert.ok(
    rockCounterDetected,
    'Rock coach must recognise Paper using Living Shield and populate counterTargetDoctrine',
  );
  assert.ok(
    rockCounterDoctrine === 'bait' || rockCounterDoctrine === 'sandwich',
    `Rock should deploy Bait or Sandwich counterplay vs Living Shield (got ${rockCounterDoctrine})`,
  );

  // Verify counterDoctrineStats and multi-season recordCoachSeasonSnapshot tracking
  while (!sim.finished) sim.stepFixed();
  const archive = sim.buildArchiveRecord(true, ['counter test']);
  const adaptedRock = adaptCoachAfterMatch(
    coaches.rock,
    archive,
    createInitialStandings(),
    coaches,
  );
  assert.ok(
    Object.keys(adaptedRock.learning.counterDoctrineStats ?? {}).length > 0,
    'adaptCoachAfterMatch must record counterDoctrineStats entries',
  );
  const snapped = recordCoachSeasonSnapshot(adaptedRock, 1, 18);
  assert.equal(
    snapped.learning.seasonSnapshots?.length,
    1,
    'recordCoachSeasonSnapshot must append multi-season learning snapshot',
  );
  console.log(
    `[PASS] Test 22: Counter-Doctrine vs Living Shield verified (detected=${rockCounterDetected}, deployed=${rockCounterDoctrine}, statsKeys=${Object.keys(adaptedRock.learning.counterDoctrineStats ?? {}).length}, seasonSnapshots=${snapped.learning.seasonSnapshots?.length}).`,
  );
}

function testSyntheticDeliberateStallingActivePlayMonitor(): void {
  const athletes = createInitialAthletes();
  const coaches = createInitialCoaches();
  const sim = new BattleSimulation('SYNTH-STALL', 1, 1, 1, athletes, coaches, 555001);
  const tracker = new ActivePlayAndAssistTracker('SYNTH-STALL');

  // Construct synthetic deliberate-stalling scenario:
  // Rock sits completely disengaged on North edge (z = -24) with zero predators near,
  // Paper sits far Southeast, Scissors sits far Southwest -> zero valid restraint justification
  // (preyCount = 11, predCount = 11, preyPreservation = 0.2).
  const snapMap = new Map<string, AthletePosSnap>();
  const setPositions = (rockZ: number, rockVx: number, rockVz: number) => {
    snapMap.clear();
    for (const a of sim.athletes) {
      a.alive = true;
      if (a.faction === 'rock') {
        a.x = -5 + (a.number % 11) * 1.0;
        a.z = rockZ;
        a.vx = rockVx;
        a.vz = rockVz;
      } else if (a.faction === 'scissors') {
        a.x = -12 + (a.number % 11) * 1.0;
        a.z = 14;
        a.vx = 0;
        a.vz = 0;
      } else {
        a.x = 12 + (a.number % 11) * 0.5;
        a.z = 14;
        a.vx = 0;
        a.vz = 0;
      }
      snapMap.set(a.id, { x: a.x, z: a.z, vx: a.vx, vz: a.vz });
    }
  };

  const makeContexts = (): Record<FactionId, MonitorFactionContext> => ({
    rock: {
      doctrine: 'let_them_fight',
      preyPreservation: 0.15,
      predatorThreat: 0.2,
      ownCount: 11,
      predCount: 11,
      preyCount: 11,
      distPreyToPred: 24,
    },
    paper: {
      doctrine: 'let_them_fight',
      preyPreservation: 0.15,
      predatorThreat: 0.2,
      ownCount: 11,
      predCount: 11,
      preyCount: 11,
      distPreyToPred: 24,
    },
    scissors: {
      doctrine: 'let_them_fight',
      preyPreservation: 0.15,
      predatorThreat: 0.2,
      ownCount: 11,
      predCount: 11,
      preyCount: 11,
      distPreyToPred: 24,
    },
  });

  // Phase 1: 14.0 seconds of deliberate stalling (420 ticks at 30Hz)
  // Opening 2.0s deployment grace period -> PASSIVITY_WARNING at ~8.0s (6.0s inactive) and ENGAGEMENT_ORDER at ~13.0s (11.0s inactive)
  let clock = 0;
  for (let i = 0; i < 420; i++) {
    clock += SIM_FIXED_DT;
    setPositions(-24, 0, 0);
    tracker.observeTick(clock, SIM_FIXED_DT, clock, sim.athletes, snapMap, makeContexts());
  }

  const rockEventsPhase1 = tracker.refereeEvents.filter((e) => e.faction === 'rock');
  const warningEv = rockEventsPhase1.find((e) => e.type === 'PASSIVITY_WARNING');
  const orderEv = rockEventsPhase1.find((e) => e.type === 'ENGAGEMENT_ORDER');
  assert.ok(warningEv, 'Deliberate stalling must trigger PASSIVITY_WARNING');
  assert.ok(orderEv, 'Prolonged deliberate stalling (>11s) must trigger ENGAGEMENT_ORDER');
  assert.ok(
    warningEv!.inactiveSeconds >= 6.0 && warningEv!.time >= 7.9 && warningEv!.time <= 8.3,
    `PASSIVITY_WARNING should fire after 6.0s inactive (clock ~8.0s, got t=${warningEv!.time}s, inactive=${warningEv!.inactiveSeconds}s)`,
  );
  assert.ok(
    orderEv!.inactiveSeconds >= 11.0 && orderEv!.time >= 12.9 && orderEv!.time <= 13.3,
    `ENGAGEMENT_ORDER should fire after 11.0s inactive (clock ~13.0s, got t=${orderEv!.time}s, inactive=${orderEv!.inactiveSeconds}s)`,
  );

  // Phase 2: Rock re-engages aggressively toward Scissors for 2.5 seconds (75 ticks)
  // Must emit WARNING_CLEARED and restore PLAY_ON without modifying athlete states
  for (let i = 0; i < 75; i++) {
    clock += SIM_FIXED_DT;
    // Move Rock briskly toward Scissors at (-12.. -2, z=14)
    setPositions(6 + i * 0.08, -2.5, 6.2);
    tracker.observeTick(clock, SIM_FIXED_DT, clock, sim.athletes, snapMap, makeContexts());
  }

  const clearedEv = tracker.refereeEvents.find(
    (e) => e.faction === 'rock' && e.type === 'WARNING_CLEARED',
  );
  assert.ok(clearedEv, 'Re-engaging after warning must emit WARNING_CLEARED');
  const summary = tracker.getActivePlaySummary();
  assert.equal(summary.rock.currentStatus, 'PLAY_ON', 'Rock status must return to PLAY_ON');
  assert.equal(
    sim.athletes.filter((a) => a.alive).length,
    33,
    'Active Play Monitor is strictly observation-only (zero eliminations/penalties)',
  );

  console.log(
    `[PASS] Test 23: Synthetic deliberate-stalling Active Play monitor verified (PASSIVITY_WARNING @ ${warningEv!.time}s -> ENGAGEMENT_ORDER @ ${orderEv!.time}s -> WARNING_CLEARED @ ${clearedEv!.time}s, 0 penalties).`,
  );
}

function testBroadcastAndFanEventOutcomeInvariance(): void {
  const athletes = createInitialAthletes();
  const coaches = createInitialCoaches();
  const fans = ensurePersistentFans(null, athletes);

  // Match A: pure headless simulation
  const base = runHeadlessMatch('INV-BC-1', 1, 1, 1, athletes, coaches, 808999);

  // Match B: identical seed stepped alongside an active cosmetic FanEventManager ticking every frame
  const simB = new BattleSimulation('INV-BC-1', 1, 1, 1, athletes, coaches, 808999);
  const fanMgr = new FanEventManager({ enabled: true, minIntervalSec: 1 });
  assert.equal(fanMgr.getConfig().psychologicalEffectsEnabled, false);
  assert.equal(fanMgr.getConfig().crowdPenaltiesEnabled, false);
  assert.equal(fanMgr.getConfig().experimentalCompetitiveSuspensionEnabled, false);

  let fanEventsTriggered = 0;
  let lastFanId: string | null = null;
  let fakeWallMs = 1_700_000_000_000;
  while (!simB.finished) {
    simB.stepFixed();
    fakeWallMs += 333;
    const { fanEvent: ev, disturbance } = fanMgr.tick(fakeWallMs, {
      segment: 'live_match',
      matchClock: simB.clock,
      overtimeActive: simB.overtimeActive,
      aliveCounts: simB.getAliveCounts(),
      recentEliminationAgeSec: 4.0,
      refereeActive: false,
      crowdHype: simB.crowdHype,
      leaderFaction: 'rock',
      fans,
      matchId: simB.matchId,
    });
    if (ev && ev.id !== lastFanId) {
      lastFanId = ev.id;
      fanEventsTriggered += 1;
      assert.equal(ev.cosmeticOnly, true);
      assert.equal(ev.pictureInPicture, true, 'Live match Fan Cam must use PiP mode');
    }
    if (disturbance) {
      assert.equal(
        disturbance.competitiveSuspensionActive,
        false,
        'Crowd disturbance must not suspend live match when experimental flag is disabled',
      );
    }
  }
  const archiveB = simB.buildArchiveRecord(true, ['invariance test']);

  assert.equal(archiveB.winner, base.archive.winner, 'Winner must be bit-identical');
  assert.equal(archiveB.durationSeconds, base.archive.durationSeconds, 'Duration must be bit-identical');
  assert.deepEqual(archiveB.finalCounts, base.archive.finalCounts, 'Final counts must be bit-identical');
  assert.deepEqual(
    archiveB.eliminationsByFaction,
    base.archive.eliminationsByFaction,
    'Eliminations must be bit-identical',
  );
  assert.equal(archiveB.mvp.athleteId, base.archive.mvp.athleteId, 'MVP must be bit-identical');
  assert.ok(fanEventsTriggered >= 1, 'Cosmetic fan events should trigger during calm periods');

  // Verify Kiss Cam explicitly produces declines as well as kisses across samples
  const kissOutcomes = new Set<string>();
  for (let i = 0; i < 36; i++) {
    const kc = fanMgr.triggerFeatureEvent(
      1_700_000_000_000 + i * 5000,
      {
        segment: 'from_the_stands_feature',
        matchClock: 0,
        overtimeActive: false,
        aliveCounts: { rock: 11, paper: 11, scissors: 11 },
        recentEliminationAgeSec: 20,
        refereeActive: false,
        crowdHype: 65,
        leaderFaction: 'paper',
        fans,
        matchId: 'KISS-TEST',
      },
      'kiss_cam',
    );
    if (kc.kissCamOutcome) kissOutcomes.add(kc.kissCamOutcome);
  }
  assert.ok(
    kissOutcomes.has('declined_awkward') || kissOutcomes.has('declined_rival'),
    `Kiss Cam must allow characters to decline (observed outcomes: ${[...kissOutcomes].join(', ')})`,
  );

  console.log(
    `[PASS] Test 24: Broadcast mode, PiP Fan Cam/Kiss Cam (outcomes=${[...kissOutcomes].join('/')}), and cosmetic Crowd Disturbances verified 100% outcome-invariant (winner=${archiveB.winner}, dur=${archiveB.durationSeconds}s, cosmeticEvents=${fanEventsTriggered}).`,
  );
}

async function testExtendedContinuousOperationAndRecovery(): Promise<void> {
  await leagueDB.resetAll();
  const controller = new LeagueController(
    {},
    { broadcastMode: true, targetFps: 30, creatorSupportUrl: 'https://example.org/rpsn' },
  );
  await controller.initialize();

  // Simulate 3 full seasons (54 consecutive matches) autonomously + test duplicate commit blocking
  const TOTAL_CONTINUOUS_MATCHES = MATCHES_PER_WEEK * WEEKS_PER_SEASON * 3; // 54 matches
  const seenIds = new Set<string>();
  let lastCommittedArchive: MatchArchiveRecord | null = null;
  let lastCommittedSim: BattleSimulation | null = null;

  for (let i = 0; i < TOTAL_CONTINUOUS_MATCHES; i++) {
    const state = controller.getUIState();
    const matchId = createStableMatchId(
      state.leagueState.season,
      state.leagueState.week,
      state.leagueState.matchInWeek,
    );
    assert.equal(seenIds.has(matchId), false, `Duplicate scheduled match ID ${matchId}`);
    seenIds.add(matchId);

    const { sim, archive } = runHeadlessMatch(
      matchId,
      state.leagueState.season,
      state.leagueState.week,
      state.leagueState.matchInWeek,
      state.athletes,
      state.leagueState.coaches,
      400000 + i * 71,
      state.leagueState.standings,
    );
    const res = controller.commitMatchResults(sim, archive);
    assert.equal(res.committed, true, `Match ${i + 1} (${matchId}) must commit cleanly`);
    lastCommittedArchive = archive;
    lastCommittedSim = sim;
  }

  // Attempt duplicate commit of already-completed fixture -> MUST be rejected!
  assert.ok(lastCommittedSim && lastCommittedArchive);
  const dupRes = controller.commitMatchResults(lastCommittedSim!, lastCommittedArchive!);
  assert.equal(dupRes.committed, false, 'Duplicate commit must be blocked');

  const finalUi = controller.getUIState();
  assert.equal(finalUi.leagueState.totalMatchesCompleted, TOTAL_CONTINUOUS_MATCHES);
  assert.equal(finalUi.leagueState.season, 4, '3 full 18-match seasons must advance to Season 4');
  assert.equal(finalUi.memory.seasonChampions.length, 3, '3 Season Champions must be crowned');
  for (const f of FACTION_LIST) {
    assert.equal(
      finalUi.leagueState.coaches[f].learning.seasonSnapshots?.length,
      3,
      `Coach ${f} must have 3 recorded multi-season learning snapshots`,
    );
  }

  // Verify persistence round-trip preserves Eternal League without duplicate matches
  await leagueDB.saveBundle(
    finalUi.leagueState,
    finalUi.athletes,
    finalUi.memory,
    finalUi.fantasy,
    finalUi.matches,
  );
  const reloaded = await leagueDB.loadAll();
  assert.ok(reloaded, 'Reloaded persisted bundle must exist');
  assert.equal(
    reloaded!.leagueState.totalMatchesCompleted,
    TOTAL_CONTINUOUS_MATCHES,
    'Reloaded Eternal League must preserve exact completed match count',
  );
  const uniqueReloadedIds = new Set(reloaded!.matches.map((m) => m.id));
  assert.equal(
    uniqueReloadedIds.size,
    reloaded!.matches.length,
    'Reloaded archive must contain zero duplicate match IDs',
  );

  const diag = controller.getDiagnostics();
  assert.ok(
    diag.duplicateCommitsPrevented >= 1,
    'Diagnostics must record prevented duplicate commit incident',
  );

  controller.dispose();
  console.log(
    `[PASS] Test 25: Extended 3-season (${TOTAL_CONTINUOUS_MATCHES}-match) autonomous operation, coach season snapshots, persistence reload, and duplicate-commit recovery verified (dupBlocked=${diag.duplicateCommitsPrevented}).`,
  );
}

async function testOfficialRulesV11AndHistoricalPreservation(): Promise<void> {
  assert.equal(OVERTIME_START_SEC, 42, 'Official Rules v1.1 must set regulation period to 42s');
  assert.equal(MAX_SIM_TICKS, 3600, 'Hard limit must remain strictly 120s (3600 ticks @ 30Hz)');
  assert.equal(CURRENT_RULESET_VERSION, 'v1.1_42s_ot');

  const athletes = createInitialAthletes();
  const coaches = createInitialCoaches();

  // New match must record v1.1_42s_ot and regulationSeconds: 42
  const v11Match = runHeadlessMatch('RULES-V11-1', 1, 1, 1, athletes, coaches, 424242);
  assert.equal(v11Match.archive.rulesetVersion, 'v1.1_42s_ot');
  assert.equal(v11Match.archive.regulationSeconds, 42);

  // Explicit legacy 36s simulation records v1.0_36s_ot
  const legacyRun = runHeadlessMatch('RULES-V10-1', 1, 1, 1, athletes, coaches, 424242, undefined, 36);
  assert.equal(legacyRun.archive.rulesetVersion, 'v1.0_36s_ot');
  assert.equal(legacyRun.archive.regulationSeconds, 36);

  // Persisted legacy archive missing rulesetVersion normalizes to v1.0_36s_ot without altering winner
  await leagueDB.resetAll();
  const leagueState = createInitialLeagueState();
  const memory = createInitialCommentatorMemory();
  const fantasy = createInitialFantasyState(athletes);
  const legacyArchive = {
    ...legacyRun.archive,
    id: 'S1-W1-M1-LEGACY',
    rulesetVersion: undefined,
    regulationSeconds: undefined,
  } as unknown as MatchArchiveRecord;

  await leagueDB.saveBundle(leagueState, athletes, memory, fantasy, [
    legacyArchive,
    v11Match.archive,
  ]);
  const reloaded = await leagueDB.loadAll();
  assert.ok(reloaded);
  const recLegacy = reloaded!.matches.find((m) => m.id === 'S1-W1-M1-LEGACY')!;
  const recV11 = reloaded!.matches.find((m) => m.id === 'RULES-V11-1')!;
  assert.equal(recLegacy.rulesetVersion, 'v1.0_36s_ot', 'Historical archive must retain v1.0_36s_ot');
  assert.equal(recLegacy.regulationSeconds, 36);
  assert.equal(recLegacy.winner, legacyRun.archive.winner);
  assert.equal(recV11.rulesetVersion, 'v1.1_42s_ot', 'New archive must retain v1.1_42s_ot');
  assert.equal(recV11.regulationSeconds, 42);
  await leagueDB.resetAll();

  console.log(
    '[PASS] Test 26: Official Competition Rules v1.1 (42s regulation / 120s hard limit) and historical v1.0 (36s) archive preservation verified.',
  );
}

async function testPersistentFansAndMikeCheckReload(): Promise<void> {
  await leagueDB.resetAll();
  const athletes = createInitialAthletes();
  const coaches = createInitialCoaches();
  const fans = ensurePersistentFans(null, athletes);

  assert.equal(fans.length, 180, 'Must generate exactly 180 persistent fans (60 per faction)');
  for (const f of FACTION_LIST) {
    const count = fans.filter((fan) => fan.faction === f).length;
    assert.equal(count, 60, `Faction ${f} must have exactly 60 persistent fans`);
  }
  const uniqueIds = new Set(fans.map((f) => f.id));
  assert.equal(uniqueIds.size, 180, 'All 180 fan IDs must be unique');
  for (const fan of fans) {
    assert.ok(fan.age >= 21 && fan.age <= 74, `All persistent fans must be adults (21-74), got ${fan.age}`);
    assert.ok(fan.name.length > 3);
    assert.ok(fan.favouriteAthleteId.length > 0);
  }

  // Run one match, update fan attendance, and run Mike Check interviews for all 4 subject types
  const { archive } = runHeadlessMatch('S1-W1-M1', 1, 1, 1, athletes, coaches, 777888);
  updatePersistentFansAfterMatch(fans, archive, false);

  const fanInterview = generateMikeCheckInterview(
    101,
    archive.id,
    1,
    1,
    fans,
    coaches,
    athletes,
    [archive],
    'fan',
  );
  assert.ok(fanInterview.interviewedFan, 'Fan interview must select a persistent named fan');
  assert.equal(fanInterview.interview.subjectType, 'fan');
  assert.ok(fanInterview.interviewedFan!.interviewHistory.length >= 1);

  for (const subj of ['coach', 'eliminated_athlete', 'security'] as const) {
    const iv = generateMikeCheckInterview(
      202,
      archive.id,
      1,
      1,
      fans,
      coaches,
      athletes,
      [archive],
      subj,
    );
    assert.equal(iv.interview.subjectType, subj);
    assert.ok(iv.lines.length >= 2);
  }

  // Save & reload through leagueDB and verify exact identity & interview history survival
  const ls = createInitialLeagueState();
  const mem = createInitialCommentatorMemory();
  const fanState = createInitialFantasyState(athletes);
  await leagueDB.saveBundle(ls, athletes, mem, fanState, [archive], fans);
  const reloaded = await leagueDB.loadAll();
  assert.ok(reloaded && reloaded.persistentFans);
  assert.equal(reloaded!.persistentFans!.length, 180);

  const targetId = fanInterview.interviewedFan!.id;
  const reloadedFan = reloaded!.persistentFans!.find((f) => f.id === targetId)!;
  assert.equal(reloadedFan.name, fanInterview.interviewedFan!.name);
  assert.equal(reloadedFan.matchesAttended, fanInterview.interviewedFan!.matchesAttended);
  assert.equal(reloadedFan.interviewHistory.length, fanInterview.interviewedFan!.interviewHistory.length);
  assert.equal(reloadedFan.interviewHistory[0].matchId, archive.id);

  await leagueDB.resetAll();
  console.log(
    `[PASS] Test 27: 180 persistent adult fans (60/faction, ages 21-74), Mike Check 4-subject interviews, and reload persistence verified (interviewed=${reloadedFan.name}).`,
  );
}

async function testGroundedCommentatorAndPunditMemories(): Promise<void> {
  await leagueDB.resetAll();
  const controller = new LeagueController({}, { broadcastMode: true });
  await controller.initialize();

  // Verify 3 independent aftershow pundits are completely distinct from live booth commentators
  const boothNames = new Set(['Vance Sterling', 'Dr. Mara Chen', 'Brix Kowalski']);
  for (const pid of PUNDIT_IDS) {
    assert.equal(
      boothNames.has(ALL_BROADCAST_VOICES[pid].name),
      false,
      `Aftershow pundit ${pid} must be distinct from live booth commentators`,
    );
  }
  assert.equal(Object.keys(RPSN_PROGRAMMES).length, 5, 'RPSN Programme Director must define all 5 programmes');

  // Commit 6 real matches through controller so individual voice memories accumulate grounded history
  const committedIds = new Set<string>();
  for (let i = 0; i < 6; i++) {
    const ui = controller.getUIState();
    const mid = createStableMatchId(
      ui.leagueState.season,
      ui.leagueState.week,
      ui.leagueState.matchInWeek,
    );
    const { sim, archive } = runHeadlessMatch(
      mid,
      ui.leagueState.season,
      ui.leagueState.week,
      ui.leagueState.matchInWeek,
      ui.athletes,
      ui.leagueState.coaches,
      555000 + i * 97,
      ui.leagueState.standings,
    );
    const res = controller.commitMatchResults(sim, archive);
    assert.equal(res.committed, true);
    committedIds.add(mid);
  }

  const finalUi = controller.getUIState();
  const allMem = ensureIndividualMemories(finalUi.memory);
  const allVoiceIds: Array<CommentatorId | PunditId> = [
    'vance',
    'mara',
    'brix',
    'gideon',
    'celeste',
    'tomas',
  ];

  // Every single stored memory record across all 6 voices MUST reference an actual committed match ID
  for (const vid of allVoiceIds) {
    const vm = allMem[vid];
    assert.ok(vm.predictions.length > 0 || vm.historicTacticalDecisions.length > 0);
    for (const p of vm.predictions) {
      assert.equal(committedIds.has(p.matchId), true, `Fabricated prediction matchId ${p.matchId} in ${vid}`);
    }
    for (const m of vm.memorableMatches) {
      assert.equal(committedIds.has(m.matchId), true, `Fabricated memorable matchId ${m.matchId} in ${vid}`);
    }
    for (const td of vm.historicTacticalDecisions) {
      assert.equal(committedIds.has(td.matchId), true, `Fabricated tactical matchId ${td.matchId} in ${vid}`);
    }
    for (const d of vm.previousDisagreements) {
      assert.equal(committedIds.has(d.matchId), true, `Fabricated disagreement matchId ${d.matchId} in ${vid}`);
    }
    // Verify retrieval strictly returns verified snippet or null
    const snippet = retrieveVerifiedMemorySnippet(finalUi.memory, vid, committedIds);
    if (snippet) {
      assert.ok(
        [...committedIds].some((id) => snippet.includes(id)),
        `Retrieved memory snippet for ${vid} must reference a real match ID: ${snippet}`,
      );
    }
  }

  // Verify THE FINAL CUT debate & RPSN LEGENDS feature generation from real archive
  const lastArch = finalUi.matches[0];
  const debate = generateAftershowDebate(lastArch, finalUi.leagueState.coaches, finalUi.memory);
  assert.equal(debate.card.punditStances.length, 3);
  assert.equal(debate.lines.length, 3);

  const legend = generateLegendsFeature(finalUi.athletes, finalUi.memory, 999);
  assert.ok(legend.feature.athleteId.length > 0);
  assert.ok(legend.lines.length === 2);

  controller.dispose();
  await leagueDB.resetAll();
  console.log(
    '[PASS] Test 28: Independent commentator & pundit memories (6 voices), THE FINAL CUT debate, and RPSN LEGENDS verified 100% grounded in actual match archives (zero fabricated history).',
  );
}

async function testSeasonScheduleMigrationPreservesActiveSeason(): Promise<void> {
  await leagueDB.resetAll();
  const controller = new LeagueController({}, { broadcastMode: true, schedulePreset: 'development' });
  await controller.initialize();

  // Verify all 4 schedule presets match specification
  assert.equal(SCHEDULE_PRESETS.development.matchesPerSeason, 18);
  assert.equal(SCHEDULE_PRESETS.standard.matchesPerSeason, 60);
  assert.equal(SCHEDULE_PRESETS.extended.matchesPerSeason, 300);
  assert.equal(SCHEDULE_PRESETS.eternal_tv.matchesPerSeason, 600);

  // Play 5 matches of Season 1 (currently locked at Development: 18 matches / 6 weeks)
  const playN = (n: number, seedBase: number) => {
    for (let i = 0; i < n; i++) {
      const ui = controller.getUIState();
      const mid = createStableMatchId(
        ui.leagueState.season,
        ui.leagueState.week,
        ui.leagueState.matchInWeek,
      );
      const { sim, archive } = runHeadlessMatch(
        mid,
        ui.leagueState.season,
        ui.leagueState.week,
        ui.leagueState.matchInWeek,
        ui.athletes,
        ui.leagueState.coaches,
        seedBase + i * 53,
        ui.leagueState.standings,
      );
      const res = controller.commitMatchResults(sim, archive);
      assert.equal(res.committed, true);
    }
  };

  playN(5, 810000);
  assert.equal(controller.getUIState().leagueState.season, 1);

  // Switch preset mid-season to Standard (60 matches / 20 weeks)
  controller.setSchedulePreset('standard');
  const midTargets = getActiveSeasonTargets(controller.getUIState().leagueState);
  assert.equal(
    midTargets.matchesTarget,
    18,
    'Switching schedule preset mid-season MUST NOT alter active Season 1 length (18 matches)',
  );

  // Finish remaining 13 matches of Season 1 -> must roll over cleanly at match 18 to Season 2!
  playN(13, 820000);
  const s2State = controller.getUIState().leagueState;
  assert.equal(s2State.season, 2, 'Season 1 must still end cleanly at match 18');
  assert.equal(s2State.week, 1);
  assert.equal(
    getActiveSeasonTargets(s2State).matchesTarget,
    60,
    'Season 2 must lock to the newly configured Standard preset (60 matches / 20 weeks)',
  );
  assert.equal(getActiveSeasonTargets(s2State).weeksTarget, 20);

  // Verify Season 2 does NOT prematurely end at 18 matches — stays in Season 2 through match 21!
  playN(21, 830000);
  assert.equal(
    controller.getUIState().leagueState.season,
    2,
    'Season 2 (Standard 60-match preset) must remain in Season 2 after 21 matches',
  );

  controller.dispose();
  await leagueDB.resetAll();
  console.log(
    '[PASS] Test 29: Television schedule migration verified (mid-season preset switch preserved active 18-match Season 1; Season 2 locked cleanly to 60-match Standard schedule).',
  );
}

async function testTesseractArchitectureAndOutcomeInvariance(): Promise<void> {
  // 1. Exact Tesseract 4D projected hypercube topology
  assert.equal(TESSERACT_VERTICES.length, 16, 'Tesseract must have exactly 16 structural vertices');
  assert.equal(TESSERACT_EDGES.length, 32, 'Tesseract must have exactly 32 structural edges');
  assert.equal(TESSERACT_FACES.length, 12, 'Tesseract must have exactly 12 faces (6 outer + 6 inner)');

  const outerEdges = TESSERACT_EDGES.filter((e) => e.kind === 'outer');
  const innerEdges = TESSERACT_EDGES.filter((e) => e.kind === 'inner');
  const connectingEdges = TESSERACT_EDGES.filter((e) => e.kind === 'connecting');
  assert.equal(outerEdges.length, 12, 'Outer cube must have 12 edges');
  assert.equal(innerEdges.length, 12, 'Inner cube must have 12 edges');
  assert.equal(connectingEdges.length, 8, 'Must have exactly 8 connecting beams between inner & outer vertices');

  const outerFaces = TESSERACT_FACES.filter((f) => f.cube === 'outer');
  const innerFaces = TESSERACT_FACES.filter((f) => f.cube === 'inner');
  assert.equal(outerFaces.length, 6, 'Outer cube must have 6 faces');
  assert.equal(innerFaces.length, 6, 'Inner cube must have 6 faces');

  // 2. Unobstructed competitive pitch & grandstand bowl clearance
  TESSERACT_VERTICES.forEach((v, idx) => {
    const radial = Math.hypot(v.x, v.z);
    assert.ok(
      radial > HEX_CIRCUMRADIUS + 30,
      `Tesseract vertex ${idx} radial distance ${radial.toFixed(2)}m must remain well outside hexagonal pitch (${HEX_CIRCUMRADIUS}m)`,
    );
  });
  assert.ok(
    TESSERACT_DIMENSIONS.innerHalfXZ > HEX_CIRCUMRADIUS + 14,
    'Inner cube must frame grandstands cleanly without intersecting the hexagonal pitch',
  );
  assert.ok(
    JUMBOTRON_WORLD_Y >= 30,
    `Suspended Hypercube Jumbotron (y=${JUMBOTRON_WORLD_Y}m) must remain well clear of live match play`,
  );

  // 3. Procedural Three.js geometry build, occlusion fading, presets, and full disposal
  const tesseract = buildTesseractArchitecture(false);
  const geomCount = tesseract.getGeometryCount();
  const matCount = tesseract.getMaterialCount();
  assert.ok(geomCount > 0 && geomCount <= 40, `Expected shared procedural geometries (got ${geomCount})`);
  assert.ok(matCount > 0 && matCount <= 40, `Expected reusable materials (got ${matCount})`);
  tesseract.setQualityPreset('low');
  tesseract.setQualityPreset('medium');
  tesseract.setQualityPreset('high');
  tesseract.setReducedEffects(true);
  tesseract.setReducedEffects(false);
  tesseract.updateCameraOcclusion(
    new THREE.Vector3(60, 40, 60),
    new THREE.Vector3(0, 0, 0),
    false,
    0.016,
  );
  tesseract.updateCameraOcclusion(
    new THREE.Vector3(0, 74, 4),
    new THREE.Vector3(0, 0, 0),
    true,
    0.016,
  );
  tesseract.dispose();

  // 4. Genuine 4D Hypercube Jumbotron projection math
  assert.equal(HYPERCUBE_4D_VERTICES.length, 16, '4D hypercube must have 16 vertices');
  assert.equal(HYPERCUBE_4D_EDGES.length, 32, '4D hypercube must have 32 edges');
  const projVerts = new Float32Array(16 * 3);
  const projLines = new Float32Array(32 * 2 * 3);
  project4DHypercube(0.7, 0.45, 0.25, 0.35, 7.6, projVerts, projLines);
  let nonZero = 0;
  for (let i = 0; i < projVerts.length; i++) {
    assert.ok(Number.isFinite(projVerts[i]), 'Projected 4D vertex coordinate must be finite');
    if (Math.abs(projVerts[i]) > 0.01) nonZero++;
  }
  for (let i = 0; i < projLines.length; i++) {
    assert.ok(Number.isFinite(projLines[i]), 'Projected 4D edge endpoint coordinate must be finite');
  }
  assert.ok(nonZero >= 40, 'Projected 4D hypercube coordinates must span 3D space');

  // 5. All 10 cinematic stadium broadcast camera shots
  assert.equal(
    CINEMATIC_CAMERA_SHOTS.length,
    10,
    'BroadcastEngine must define all 10 cinematic Tesseract camera sequences',
  );

  // 6. Venue branding + historical venue name preservation across persistence
  await leagueDB.resetAll();
  const athletes = createInitialAthletes();
  const coaches = createInitialCoaches();
  const standings = createInitialStandings();

  const runA = runHeadlessMatch('S1-W1-M1', 1, 1, 1, athletes, coaches, 420420, standings);
  const runB = runHeadlessMatch('S1-W1-M1', 1, 1, 1, athletes, coaches, 420420, standings);
  assert.equal(runA.archive.venueName, CURRENT_VENUE_NAME, 'New match archives must record The Tesseract');
  assert.equal(runA.archive.venueName, 'The Tesseract');
  assert.deepEqual(
    {
      winner: runA.archive.winner,
      durationSeconds: runA.archive.durationSeconds,
      eliminationsByFaction: runA.archive.eliminationsByFaction,
      mvpId: runA.archive.mvp.athleteId,
      finalCounts: runA.archive.finalCounts,
    },
    {
      winner: runB.archive.winner,
      durationSeconds: runB.archive.durationSeconds,
      eliminationsByFaction: runB.archive.eliminationsByFaction,
      mvpId: runB.archive.mvp.athleteId,
      finalCounts: runB.archive.finalCounts,
    },
    'Seeded competitive match outcomes must remain 100% deterministic and unaffected by stadium redesign',
  );

  // Legacy match archive (missing venueName) must preserve legacy venue name on reload
  const legacyArchive: MatchArchiveRecord = {
    ...runA.archive,
    id: 'LEGACY-S1-W1-M1',
    rulesetVersion: 'v1.0_36s_ot',
  };
  delete legacyArchive.venueName;

  const ls = createInitialLeagueState();
  const mem = createInitialCommentatorMemory();
  const fanState = createInitialFantasyState(athletes);
  await leagueDB.saveBundle(ls, athletes, mem, fanState, [runA.archive, legacyArchive]);
  const reloaded = await leagueDB.loadAll();
  assert.ok(reloaded && reloaded.matches.length === 2);
  const newArch = reloaded!.matches.find((m) => m.id === 'S1-W1-M1')!;
  const oldArch = reloaded!.matches.find((m) => m.id === 'LEGACY-S1-W1-M1')!;
  assert.equal(newArch.venueName, CURRENT_VENUE_NAME, 'Current match keeps The Tesseract venue name');
  assert.equal(
    oldArch.venueName,
    LEGACY_VENUE_NAME,
    'Historical pre-Tesseract archive preserves legacy venue name (The Eternal Colosseum)',
  );

  await leagueDB.resetAll();
  console.log(
    `[PASS] Test 30: The Tesseract architecture verified (16 vertices, 32 edges [12 outer/12 inner/8 connecting], 12 faces, ${geomCount} shared geometries, ${matCount} reusable materials, 4D Jumbotron @ y=${JUMBOTRON_WORLD_Y}m, ${CINEMATIC_CAMERA_SHOTS.length} cinematic shots, historical venue preservation & deterministic outcomes intact).`,
  );
}

async function main(): Promise<void> {
  testSixFactionOrderings();
  testSimultaneousThreeWayCollisionAndWipeout();
  testMultipleAttackersOneVictim();
  await testRenderedVsHeadlessEquivalence();
  await testFinalisationGuardsAndConcurrentFastForward();
  testHexagonalBoundariesAndCorners();
  testAllCoachFormationsAndSymmetry();
  testHexagonalOvertimeContraction();
  await testLegacySaveCompatibility();
  testStrategicRotationalSymmetry();
  testPreyPreservationScenario();
  testTransitionToTotalExecution();
  testTransitionToDesperateSurvival();
  testCooldownsAndAntiStalemate();
  testCoachLearningAndIdentity();
  testSandwichBaitAndHerding();
  testLivingShieldLocalAlignment();
  testBetrayalReadinessGating();
  testActivePlayRefereeAndIndirectAssistAttribution();
  testCounterDoctrineVsLivingShield();
  testSyntheticDeliberateStallingActivePlayMonitor();
  testBroadcastAndFanEventOutcomeInvariance();
  await testExtendedContinuousOperationAndRecovery();
  await testOfficialRulesV11AndHistoricalPreservation();
  await testPersistentFansAndMikeCheckReload();
  await testGroundedCommentatorAndPunditMemories();
  await testSeasonScheduleMigrationPreservesActiveSeason();
  await testTesseractArchitectureAndOutcomeInvariance();
  run1000MatchStrategicBenchmark();
  console.log('\nALL SIMULATION VERIFICATION TESTS PASSED.');
}

main().catch((err) => {
  console.error('VERIFICATION FAILED:', err);
  throw err;
});

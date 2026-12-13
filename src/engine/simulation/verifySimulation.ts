import { AthleteProfile, FactionId, MatchArchiveRecord } from '../../types/league';
import { LeagueController } from '../LeagueController';
import { leagueDB } from '../persistence/db';
import {
  BattleSimulation,
  ELIM_RADIUS,
  runHeadlessMatch,
} from './battleSim';
import { adaptCoachAfterMatch } from './coachAI';
import { calculateAthleteMatchFantasyPoints } from './fantasyScoring';
import {
  createInitialAthletes,
  createInitialCoaches,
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

function run300MatchBenchmark(): void {
  const TOTAL_MATCHES = 300;
  const athletes = createInitialAthletes();
  let coaches = createInitialCoaches();
  let standings = createInitialStandings();

  let season = 1;
  let week = 1;
  let matchInWeek = 1;

  const wins: Record<FactionId, number> = { rock: 0, paper: 0, scissors: 0 };
  const elims: Record<FactionId, number> = { rock: 0, paper: 0, scissors: 0 };
  const survivors: Record<FactionId, number> = { rock: 0, paper: 0, scissors: 0 };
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
    );

    assert.equal(sim.finished, true);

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

    for (const f of FACTION_LIST) {
      elims[f] += archive.eliminationsByFaction[f];
      survivors[f] += archive.finalCounts[f];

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

    // Adapt coaches identically to live league play
    coaches = {
      rock: adaptCoachAfterMatch(coaches.rock, archive, standings),
      paper: adaptCoachAfterMatch(coaches.paper, archive, standings),
      scissors: adaptCoachAfterMatch(coaches.scissors, archive, standings),
    };

    // Advance infinite season schedule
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

  const pct = (n: number) => `${((n / TOTAL_MATCHES) * 100).toFixed(2)}%`;
  const avg = (n: number) => (n / TOTAL_MATCHES).toFixed(2);

  console.log('\n=== 300-MATCH HEADLESS BENCHMARK (30Hz Fixed Timestep, Adaptive Coaches) ===');
  console.log(`Matches Simulated: ${TOTAL_MATCHES}`);
  console.log(
    `Rock:     ${wins.rock} wins (${pct(wins.rock)}) | ${elims.rock} total elims (${avg(elims.rock)}/match) | ${avg(survivors.rock)} avg survivors`,
  );
  console.log(
    `Paper:    ${wins.paper} wins (${pct(wins.paper)}) | ${elims.paper} total elims (${avg(elims.paper)}/match) | ${avg(survivors.paper)} avg survivors`,
  );
  console.log(
    `Scissors: ${wins.scissors} wins (${pct(wins.scissors)}) | ${elims.scissors} total elims (${avg(elims.scissors)}/match) | ${avg(survivors.scissors)} avg survivors`,
  );
  console.log(
    `Draws:    ${draws} (${pct(draws)}) [arena_wipeout: ${arenaWipeoutDraws}, time_limit: ${timeLimitDraws}]`,
  );
  console.log(
    `Duration: avg ${avg(totalDuration)}s | min ${minDuration.toFixed(2)}s | max ${maxDuration.toFixed(2)}s | overtime rate: ${pct(overtimeMatches)} (${overtimeMatches}/${TOTAL_MATCHES})`,
  );
}

async function main(): Promise<void> {
  testSixFactionOrderings();
  testSimultaneousThreeWayCollisionAndWipeout();
  testMultipleAttackersOneVictim();
  await testRenderedVsHeadlessEquivalence();
  await testFinalisationGuardsAndConcurrentFastForward();
  run300MatchBenchmark();
  console.log('\nALL SIMULATION VERIFICATION TESTS PASSED.');
}

main().catch((err) => {
  console.error('VERIFICATION FAILED:', err);
  throw err;
});

import {
  CoachState,
  CoachTacticId,
  FactionId,
  FactionStanding,
  MatchArchiveRecord,
} from '../../types/league';
import { FACTIONS } from './leagueData';

export interface TacticModifiers {
  id: CoachTacticId;
  label: string;
  huntWeight: number;
  evadeWeight: number;
  flankWeight: number;
  cohesionWeight: number;
  sprintThreshold: number;
  earlyAggression: number;
  formationStyle: 'wedge' | 'phalanx' | 'wings' | 'dispersed' | 'chevron';
}

export const TACTIC_PROFILES: Record<CoachTacticId, TacticModifiers> = {
  blitz_rush: {
    id: 'blitz_rush',
    label: 'Blitz Rush',
    huntWeight: 1.42,
    evadeWeight: 0.78,
    flankWeight: 0.9,
    cohesionWeight: 0.7,
    sprintThreshold: 22,
    earlyAggression: 1.35,
    formationStyle: 'wedge',
  },
  phalanx_shield: {
    id: 'phalanx_shield',
    label: 'Phalanx Shield',
    huntWeight: 0.96,
    evadeWeight: 1.18,
    flankWeight: 0.8,
    cohesionWeight: 1.48,
    sprintThreshold: 40,
    earlyAggression: 0.85,
    formationStyle: 'phalanx',
  },
  wing_flank: {
    id: 'wing_flank',
    label: 'Wing Envelopment',
    huntWeight: 1.18,
    evadeWeight: 1.05,
    flankWeight: 1.52,
    cohesionWeight: 0.85,
    sprintThreshold: 30,
    earlyAggression: 1.08,
    formationStyle: 'wings',
  },
  evasive_kite: {
    id: 'evasive_kite',
    label: 'Evasive Kite',
    huntWeight: 0.82,
    evadeWeight: 1.48,
    flankWeight: 1.15,
    cohesionWeight: 0.65,
    sprintThreshold: 25,
    earlyAggression: 0.72,
    formationStyle: 'dispersed',
  },
  balanced_press: {
    id: 'balanced_press',
    label: 'Balanced Press',
    huntWeight: 1.12,
    evadeWeight: 1.1,
    flankWeight: 1.1,
    cohesionWeight: 1.05,
    sprintThreshold: 32,
    earlyAggression: 1.0,
    formationStyle: 'chevron',
  },
};

/**
 * Evaluates a faction's recent match telemetry and adapts the AI coach's
 * tactical doctrine for the next fixture. Supports both decisive matches and draws.
 */
export function adaptCoachAfterMatch(
  coach: CoachState,
  archive: MatchArchiveRecord,
  standings: Record<FactionId, FactionStanding>,
): CoachState {
  const faction = coach.faction;
  const prey = FACTIONS[faction].prey;
  const predator = FACTIONS[faction].predator;

  const won = !archive.isDraw && archive.winner === faction;
  const drew = archive.isDraw && archive.tiedFactions.includes(faction);
  const eliminations = archive.eliminationsByFaction[faction];
  const survivors = archive.finalCounts[faction];

  const updatedHistory = [
    {
      matchId: archive.id,
      won,
      drew,
      eliminations,
      survivors,
      duration: archive.durationSeconds,
    },
    ...coach.recentResults,
  ].slice(0, 6);

  const recentCount = updatedHistory.length;
  const recentWins = updatedHistory.filter((r) => r.won).length;
  const avgElims =
    updatedHistory.reduce((acc, r) => acc + r.eliminations, 0) / recentCount;
  const predatorWon = !archive.isDraw && archive.winner === predator;
  const preyWon = !archive.isDraw && archive.winner === prey;
  const myStanding = standings[faction];
  const predatorStanding = standings[predator];

  let chosen: CoachTacticId = coach.currentTactic;
  let rationale = coach.rationale;
  let adapted = false;

  if (drew) {
    // Explicit draw: shift spacing to break deadlock next match
    chosen =
      coach.currentTactic === 'wing_flank' ? 'phalanx_shield' : 'wing_flank';
    rationale = `Following a deadlock draw (${Math.round(archive.durationSeconds)}s), pivoting to ${TACTIC_PROFILES[chosen].label} to force a decisive endgame separation.`;
    adapted = chosen !== coach.currentTactic;
  } else if (won && myStanding.winStreak >= 2) {
    if (avgElims >= 9 && coach.currentTactic !== 'wing_flank') {
      chosen = 'wing_flank';
      rationale = `Building on a ${myStanding.winStreak}-match win streak by widening lanes into Wing Envelopment to counter anticipated traps.`;
      adapted = true;
    } else {
      chosen = coach.currentTactic;
      rationale = `Retaining ${TACTIC_PROFILES[chosen].label} after ${myStanding.winStreak} consecutive victories (${avgElims.toFixed(1)} avg eliminations).`;
    }
  } else if (predatorWon && archive.durationSeconds < 34) {
    chosen = 'evasive_kite';
    rationale = `${FACTIONS[predator].name} closed too quickly last match (${Math.round(archive.durationSeconds)}s). Switching to Evasive Kite to stretch ${FACTIONS[predator].name}'s pursuit lines.`;
    adapted = true;
  } else if (predatorWon && predatorStanding.points > myStanding.points) {
    chosen =
      coach.currentTactic === 'evasive_kite' ? 'phalanx_shield' : 'evasive_kite';
    rationale = `Countering ${FACTIONS[predator].teamName}'s table surge with ${TACTIC_PROFILES[chosen].label} to preserve late-match survivors.`;
    adapted = true;
  } else if (preyWon) {
    chosen = avgElims < 7 ? 'blitz_rush' : 'wing_flank';
    rationale = `${FACTIONS[prey].name} slipped past our lines to win. Deploying ${TACTIC_PROFILES[chosen].label} to hunt ${FACTIONS[prey].name} immediately off the whistle.`;
    adapted = true;
  } else if (recentWins === 0 && recentCount >= 2) {
    const options: CoachTacticId[] = (
      [
        'wing_flank',
        'blitz_rush',
        'evasive_kite',
        'phalanx_shield',
        'balanced_press',
      ] as CoachTacticId[]
    ).filter((t) => t !== coach.currentTactic);
    const idx =
      (archive.season + archive.week + Math.round(archive.durationSeconds)) %
      options.length;
    chosen = options[idx];
    rationale = `Snapping a ${recentCount}-match dry spell by overhauling spacing into ${TACTIC_PROFILES[chosen].label}.`;
    adapted = true;
  } else if (avgElims < 6.5) {
    chosen = 'blitz_rush';
    rationale = `Elimination output dipped to ${avgElims.toFixed(1)}/match. Increasing tempo with Blitz Rush to punish ${FACTIONS[prey].name}.`;
    adapted = true;
  } else {
    chosen = 'balanced_press';
    rationale = `Maintaining structured midfield discipline with Balanced Press (${recentWins}/${recentCount} recent wins).`;
    adapted = chosen !== coach.currentTactic;
  }

  return {
    ...coach,
    currentTactic: chosen,
    tacticLabel: TACTIC_PROFILES[chosen].label,
    rationale,
    adaptationCount: coach.adaptationCount + (adapted ? 1 : 0),
    recentResults: updatedHistory,
  };
}

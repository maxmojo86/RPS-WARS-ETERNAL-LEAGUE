import { FactionId } from '../../types/league';

/**
 * Authoritative Fantasy Scoring Rules for RPS Wars: The Eternal League.
 *
 * Used identically by both BattleSimulation.buildArchiveRecord() and
 * LeagueController.commitMatchResults() to guarantee a single source of truth.
 *
 * Scoring breakdown per athlete per match:
 * - Elimination:      +6 pts per elimination
 * - Clutch bonus:     +4 pts per clutch elimination (outnumbered <= 3 or overtime)
 * - Match Win bonus:  +8 pts if athlete's faction wins outright
 * - Survival bonus:   +10 pts if alive at match end, otherwise min(9, floor(eliminatedAt / 8))
 *                     (eliminated athletes can never equal or exceed full-match survivors)
 * - Captain bonus:    2x total match points for the drafted Fantasy Captain
 *
 * Draw Scoring Rules:
 * - In an explicit draw (complete arena wipeout or overtime stalemate cap),
 *   NO faction wins outright, so the Match Win bonus (+8) is 0 for all athletes.
 * - Eliminations (+6), clutch bonuses (+4), and survival points (+10 if alive,
 *   or min(9, floor(eliminatedAt / 8)) if eliminated) are still awarded normally.
 */
export const FANTASY_SCORING_RULES = {
  ELIMINATION_POINTS: 6,
  CLUTCH_BONUS: 4,
  WIN_BONUS: 8,
  DRAW_WIN_BONUS: 0,
  SURVIVAL_FULL_BONUS: 10,
  SURVIVAL_ELIMINATED_MAX: 9,
  SURVIVAL_SECONDS_PER_POINT: 8,
  CAPTAIN_MULTIPLIER: 2,
} as const;

export interface AthleteFantasyScoreInput {
  faction: FactionId;
  matchElims: number;
  clutchElims: number;
  alive: boolean;
  eliminatedAt: number | null;
  winner: FactionId | null;
  isDraw: boolean;
}

export interface AthleteFantasyScoreBreakdown {
  elimPoints: number;
  clutchPoints: number;
  winBonus: number;
  survivalBonus: number;
  totalPoints: number;
}

/**
 * Computes an individual athlete's base fantasy points for a completed match.
 */
export function calculateAthleteMatchFantasyPoints(
  input: AthleteFantasyScoreInput,
): AthleteFantasyScoreBreakdown {
  const elimPoints = input.matchElims * FANTASY_SCORING_RULES.ELIMINATION_POINTS;
  const clutchPoints = input.clutchElims * FANTASY_SCORING_RULES.CLUTCH_BONUS;
  const winBonus =
    !input.isDraw && input.winner !== null && input.faction === input.winner
      ? FANTASY_SCORING_RULES.WIN_BONUS
      : FANTASY_SCORING_RULES.DRAW_WIN_BONUS;
  const survivalBonus = input.alive
    ? FANTASY_SCORING_RULES.SURVIVAL_FULL_BONUS
    : Math.min(
        FANTASY_SCORING_RULES.SURVIVAL_ELIMINATED_MAX,
        Math.floor(
          Math.max(0, input.eliminatedAt ?? 0) /
            FANTASY_SCORING_RULES.SURVIVAL_SECONDS_PER_POINT,
        ),
      );

  const totalPoints = elimPoints + clutchPoints + winBonus + survivalBonus;

  return {
    elimPoints,
    clutchPoints,
    winBonus,
    survivalBonus,
    totalPoints,
  };
}

/**
 * Applies Fantasy Captain multiplier (2x) and formats concise breakdown tags.
 */
export function calculateRosterAthleteFantasyAward(
  base: AthleteFantasyScoreBreakdown,
  opts: {
    matchElims: number;
    alive: boolean;
    isCaptain: boolean;
    isMvp: boolean;
    isDraw: boolean;
  },
): { points: number; reason: string } {
  const points = opts.isCaptain
    ? base.totalPoints * FANTASY_SCORING_RULES.CAPTAIN_MULTIPLIER
    : base.totalPoints;

  const reasonParts: string[] = [];
  if (opts.matchElims > 0) reasonParts.push(`${opts.matchElims} elim`);
  if (opts.alive) reasonParts.push('survived');
  if (base.winBonus > 0) reasonParts.push('win bonus');
  else if (opts.isDraw) reasonParts.push('draw');
  if (opts.isMvp) reasonParts.push('MVP');

  return {
    points,
    reason: reasonParts.join(' · ') || 'participation',
  };
}

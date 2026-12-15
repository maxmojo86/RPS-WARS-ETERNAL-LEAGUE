import {
  BroadcastSegment,
  LeaguePersistentState,
  RpsnProgrammeId,
  RpsnProgrammeMeta,
  SchedulePresetId,
} from '../../types/league';
import { MATCHES_PER_WEEK, WEEKS_PER_SEASON } from '../simulation/leagueData';

export interface SchedulePresetDefinition {
  id: SchedulePresetId;
  label: string;
  matchesPerSeason: number;
  weeksPerSeason: number;
  matchesPerWeek: number;
  description: string;
}

/**
 * Configurable TV Schedule Presets.
 * Clearly separates match-count season targets from real-world broadcast time;
 * never promises an exact 24-hour season unless explicitly timed by an external clock.
 */
export const SCHEDULE_PRESETS: Record<SchedulePresetId, SchedulePresetDefinition> = {
  development: {
    id: 'development',
    label: 'Development (18 matches / season)',
    matchesPerSeason: WEEKS_PER_SEASON * MATCHES_PER_WEEK, // 18 matches (6 weeks x 3)
    weeksPerSeason: WEEKS_PER_SEASON,
    matchesPerWeek: MATCHES_PER_WEEK,
    description: 'Accelerated 6-week season for rapid testing and quick championship turnover.',
  },
  standard: {
    id: 'standard',
    label: 'Standard TV (60 matches / season)',
    matchesPerSeason: 60,
    weeksPerSeason: 20,
    matchesPerWeek: MATCHES_PER_WEEK,
    description: '20-week regular television season (60 matches) for multi-hour broadcasts.',
  },
  extended: {
    id: 'extended',
    label: 'Extended League (300 matches / season)',
    matchesPerSeason: 300,
    weeksPerSeason: 100,
    matchesPerWeek: MATCHES_PER_WEEK,
    description: '100-week marathon season (300 matches) for multi-day autonomous broadcasts.',
  },
  eternal_tv: {
    id: 'eternal_tv',
    label: 'Eternal TV (600 matches / season)',
    matchesPerSeason: 600,
    weeksPerSeason: 200,
    matchesPerWeek: MATCHES_PER_WEEK,
    description: '200-week flagship network season (600 matches); runtime depends on live presentation pacing.',
  },
};

export const SCHEDULE_PRESET_LIST: SchedulePresetId[] = [
  'development',
  'standard',
  'extended',
  'eternal_tv',
];

export function resolveSeasonTargetsForNewSeason(preset: SchedulePresetId): {
  matchesTarget: number;
  weeksTarget: number;
} {
  const def = SCHEDULE_PRESETS[preset] ?? SCHEDULE_PRESETS.development;
  return {
    matchesTarget: def.matchesPerSeason,
    weeksTarget: def.weeksPerSeason,
  };
}

/**
 * Resolves the active season's locked length.
 * Preserves the exact length of a season already in progress even when the
 * operator selects a different schedule preset for future seasons.
 */
export function getActiveSeasonTargets(leagueState: LeaguePersistentState): {
  matchesTarget: number;
  weeksTarget: number;
} {
  if (
    typeof leagueState.currentSeasonMatchesTarget === 'number' &&
    leagueState.currentSeasonMatchesTarget >= MATCHES_PER_WEEK &&
    typeof leagueState.currentSeasonWeeksTarget === 'number' &&
    leagueState.currentSeasonWeeksTarget >= 1
  ) {
    return {
      matchesTarget: leagueState.currentSeasonMatchesTarget,
      weeksTarget: leagueState.currentSeasonWeeksTarget,
    };
  }
  // Legacy / default seasons retain the original 6-week (18-match) structure
  return {
    matchesTarget: WEEKS_PER_SEASON * MATCHES_PER_WEEK,
    weeksTarget: WEEKS_PER_SEASON,
  };
}

/**
 * Distinct fictional television network programmes curated by the RPSN Programme Director.
 */
export const RPSN_PROGRAMMES: Record<RpsnProgrammeId, RpsnProgrammeMeta> = {
  sportscenter: {
    id: 'sportscenter',
    title: 'RPSN SPORTSCENTER',
    tagline: 'Breaking League News · Standings · Upcoming Fixtures',
    accentHex: '#0EA5E9',
    badgeText: 'SPORTSCENTER',
  },
  matchday: {
    id: 'matchday',
    title: 'RPSN MATCHDAY',
    tagline: 'Live from The Tesseract · Official Rules v1.1 (42s)',
    accentHex: '#22C55E',
    badgeText: 'MATCHDAY LIVE',
  },
  from_the_stands: {
    id: 'from_the_stands',
    title: 'FROM THE STANDS',
    tagline: 'Mike Check Pitchside · Fan Cam · Kiss Cam · Stadium Stories',
    accentHex: '#EC4899',
    badgeText: 'FROM THE STANDS',
  },
  the_final_cut: {
    id: 'the_final_cut',
    title: 'THE FINAL CUT',
    tagline: 'Independent Pundit Debate · Slate · Moreau · Lindqvist',
    accentHex: '#F59E0B',
    badgeText: 'THE FINAL CUT',
  },
  legends: {
    id: 'legends',
    title: 'RPSN LEGENDS',
    tagline: 'Athlete Profiles · All-Time Records · Championship Documentaries',
    accentHex: '#A855F7',
    badgeText: 'RPSN LEGENDS',
  },
};

/**
 * Maps every broadcast segment cleanly to its governing RPSN television programme.
 */
export function getProgrammeForSegment(segment: BroadcastSegment): RpsnProgrammeId {
  switch (segment) {
    case 'sportscenter_desk':
    case 'league_standings':
    case 'next_fixture_preview':
    case 'intermission_slate':
    case 'maintenance_slate':
      return 'sportscenter';
    case 'pre_match_analysis':
    case 'team_introductions':
    case 'live_match':
    case 'referee_review':
    case 'match_highlights':
    case 'post_match_discussion':
      return 'matchday';
    case 'from_the_stands_feature':
      return 'from_the_stands';
    case 'the_final_cut_debate':
      return 'the_final_cut';
    case 'rpsn_legends_feature':
    case 'historical_statistics':
      return 'legends';
  }
}

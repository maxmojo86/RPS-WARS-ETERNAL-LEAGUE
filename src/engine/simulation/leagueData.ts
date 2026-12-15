import {
  AthleteProfile,
  CoachState,
  CommentatorMemory,
  FactionId,
  FactionStanding,
  FantasyRosterState,
  LeaguePersistentState,
  ScheduledMatch,
} from '../../types/league';

export interface FactionMeta {
  id: FactionId;
  name: string;
  teamName: string;
  shortCode: string;
  prey: FactionId;
  predator: FactionId;
  primaryHex: string;
  secondaryHex: string;
  accentHex: string;
  colorInt: number;
  emissiveInt: number;
  motto: string;
}

export const FACTIONS: Record<FactionId, FactionMeta> = {
  rock: {
    id: 'rock',
    name: 'Rock',
    teamName: 'Granite Vanguard',
    shortCode: 'RCK',
    prey: 'scissors',
    predator: 'paper',
    primaryHex: '#F59E0B',
    secondaryHex: '#92400E',
    accentHex: '#FDE68A',
    colorInt: 0xd97706,
    emissiveInt: 0xf59e0b,
    motto: 'Unbroken Force',
  },
  paper: {
    id: 'paper',
    name: 'Paper',
    teamName: 'Parchment Syndicate',
    shortCode: 'PAP',
    prey: 'rock',
    predator: 'scissors',
    primaryHex: '#38BDF8',
    secondaryHex: '#1D4ED8',
    accentHex: '#BAE6FD',
    colorInt: 0x2563eb,
    emissiveInt: 0x38bdf8,
    motto: 'Total Envelopment',
  },
  scissors: {
    id: 'scissors',
    name: 'Scissors',
    teamName: 'Crimson Shear',
    shortCode: 'SCI',
    prey: 'paper',
    predator: 'rock',
    primaryHex: '#F43F5E',
    secondaryHex: '#9F1239',
    accentHex: '#FECDD3',
    colorInt: 0xe11d48,
    emissiveInt: 0xfb7185,
    motto: 'Precision Severance',
  },
};

export const FACTION_LIST: FactionId[] = ['rock', 'paper', 'scissors'];

export function beats(attacker: FactionId, defender: FactionId): boolean {
  return FACTIONS[attacker].prey === defender;
}

interface RawAthleteSeed {
  name: string;
  nickname: string;
  number: number;
  archetype: AthleteProfile['archetype'];
  speed: number;
  agility: number;
  aggression: number;
  tactics: number;
  stamina: number;
  clutch: number;
}

const ROCK_SEEDS: RawAthleteSeed[] = [
  { name: 'Marcus Boone', nickname: 'Quarry', number: 1, archetype: 'Enforcer', speed: 78, agility: 74, aggression: 94, tactics: 81, stamina: 92, clutch: 88 },
  { name: 'Daria Kowal', nickname: 'Basalt', number: 4, archetype: 'Anchor', speed: 75, agility: 77, aggression: 84, tactics: 89, stamina: 95, clutch: 90 },
  { name: 'Titus Hale', nickname: 'Sledge', number: 7, archetype: 'Sprinter', speed: 89, agility: 82, aggression: 91, tactics: 73, stamina: 84, clutch: 82 },
  { name: 'Soren Lind', nickname: 'Monolith', number: 11, archetype: 'Tactician', speed: 79, agility: 81, aggression: 79, tactics: 93, stamina: 86, clutch: 85 },
  { name: 'Elena Morales', nickname: 'Crag', number: 14, archetype: 'Sweeper', speed: 85, agility: 86, aggression: 85, tactics: 84, stamina: 83, clutch: 80 },
  { name: 'Kofi Mensah', nickname: 'Anvil', number: 19, archetype: 'Enforcer', speed: 80, agility: 76, aggression: 96, tactics: 75, stamina: 91, clutch: 86 },
  { name: 'Hana Sato', nickname: 'Obsidian', number: 22, archetype: 'Sweeper', speed: 88, agility: 89, aggression: 82, tactics: 83, stamina: 80, clutch: 84 },
  { name: 'Victor Drago', nickname: 'Bedrock', number: 27, archetype: 'Anchor', speed: 73, agility: 75, aggression: 88, tactics: 87, stamina: 96, clutch: 91 },
  { name: 'Nadia Okafor', nickname: 'Flint', number: 31, archetype: 'Sprinter', speed: 92, agility: 87, aggression: 86, tactics: 76, stamina: 79, clutch: 79 },
  { name: 'Gideon Shaw', nickname: 'Boulder', number: 44, archetype: 'Enforcer', speed: 76, agility: 73, aggression: 92, tactics: 78, stamina: 93, clutch: 83 },
  { name: 'Rory Callahan', nickname: 'Shale', number: 58, archetype: 'Tactician', speed: 82, agility: 84, aggression: 77, tactics: 91, stamina: 85, clutch: 87 },
];

const PAPER_SEEDS: RawAthleteSeed[] = [
  { name: 'Lina Vance', nickname: 'Origami', number: 2, archetype: 'Tactician', speed: 84, agility: 93, aggression: 78, tactics: 95, stamina: 86, clutch: 90 },
  { name: 'Julian Mercer', nickname: 'Folio', number: 5, archetype: 'Sweeper', speed: 88, agility: 91, aggression: 81, tactics: 89, stamina: 85, clutch: 86 },
  { name: 'Amina Diallo', nickname: 'Gale', number: 8, archetype: 'Sprinter', speed: 94, agility: 92, aggression: 84, tactics: 80, stamina: 82, clutch: 83 },
  { name: 'Theo Park', nickname: 'Vellum', number: 12, archetype: 'Anchor', speed: 79, agility: 86, aggression: 76, tactics: 92, stamina: 93, clutch: 89 },
  { name: 'Clara Rossi', nickname: 'Shroud', number: 16, archetype: 'Enforcer', speed: 83, agility: 85, aggression: 90, tactics: 84, stamina: 88, clutch: 85 },
  { name: 'Devon Brooks', nickname: 'Draft', number: 20, archetype: 'Sprinter', speed: 93, agility: 89, aggression: 85, tactics: 77, stamina: 81, clutch: 81 },
  { name: 'Mei-Ling Zhou', nickname: 'Cipher', number: 24, archetype: 'Tactician', speed: 82, agility: 90, aggression: 74, tactics: 96, stamina: 87, clutch: 92 },
  { name: 'Lucas Weber', nickname: 'Parchment', number: 29, archetype: 'Anchor', speed: 77, agility: 83, aggression: 80, tactics: 88, stamina: 94, clutch: 87 },
  { name: 'Zara Al-Mansoor', nickname: 'Zephyr', number: 33, archetype: 'Sweeper', speed: 90, agility: 94, aggression: 83, tactics: 85, stamina: 84, clutch: 84 },
  { name: 'Owen Gallagher', nickname: 'Quire', number: 47, archetype: 'Enforcer', speed: 81, agility: 82, aggression: 89, tactics: 82, stamina: 89, clutch: 80 },
  { name: 'Freya Lindqvist', nickname: 'Crest', number: 61, archetype: 'Sweeper', speed: 87, agility: 88, aggression: 82, tactics: 87, stamina: 86, clutch: 88 },
];

const SCISSORS_SEEDS: RawAthleteSeed[] = [
  { name: 'Kai Takahashi', nickname: 'Razor', number: 3, archetype: 'Sprinter', speed: 96, agility: 93, aggression: 92, tactics: 81, stamina: 82, clutch: 89 },
  { name: 'Sienna Cross', nickname: 'Clipper', number: 6, archetype: 'Sweeper', speed: 91, agility: 92, aggression: 88, tactics: 86, stamina: 83, clutch: 87 },
  { name: 'Mateo Silva', nickname: 'Shear', number: 9, archetype: 'Enforcer', speed: 86, agility: 85, aggression: 95, tactics: 79, stamina: 86, clutch: 85 },
  { name: 'Iris Novak', nickname: 'Lancet', number: 13, archetype: 'Tactician', speed: 85, agility: 90, aggression: 82, tactics: 94, stamina: 84, clutch: 91 },
  { name: 'Roman Petrov', nickname: 'Pivot', number: 17, archetype: 'Anchor', speed: 80, agility: 84, aggression: 86, tactics: 88, stamina: 92, clutch: 88 },
  { name: 'Tessa Osei', nickname: 'Snip', number: 21, archetype: 'Sprinter', speed: 95, agility: 91, aggression: 89, tactics: 76, stamina: 80, clutch: 82 },
  { name: 'Caleb Vance', nickname: 'Edge', number: 25, archetype: 'Enforcer', speed: 84, agility: 82, aggression: 94, tactics: 78, stamina: 88, clutch: 86 },
  { name: 'Yuki Nakamura', nickname: 'Twinblade', number: 30, archetype: 'Sweeper', speed: 92, agility: 94, aggression: 87, tactics: 85, stamina: 81, clutch: 84 },
  { name: 'Damian Cruz', nickname: 'Scalpel', number: 36, archetype: 'Tactician', speed: 86, agility: 88, aggression: 83, tactics: 91, stamina: 85, clutch: 86 },
  { name: 'Anya Volkov', nickname: 'Fulcrum', number: 52, archetype: 'Anchor', speed: 81, agility: 85, aggression: 84, tactics: 89, stamina: 91, clutch: 90 },
  { name: 'Jude Sterling', nickname: 'Guillotine', number: 77, archetype: 'Enforcer', speed: 87, agility: 83, aggression: 93, tactics: 77, stamina: 87, clutch: 83 },
];

function buildAthlete(faction: FactionId, seed: RawAthleteSeed, idx: number): AthleteProfile {
  const avg =
    (seed.speed +
      seed.agility +
      seed.aggression +
      seed.tactics +
      seed.stamina +
      seed.clutch) /
    6;
  const salary = Math.max(11, Math.min(26, Math.round((avg - 72) * 1.15 + 12)));

  return {
    id: `${faction}_${idx + 1}`,
    name: seed.name,
    nickname: seed.nickname,
    number: seed.number,
    faction,
    archetype: seed.archetype,
    salary,
    attributes: {
      speed: seed.speed,
      agility: seed.agility,
      aggression: seed.aggression,
      tactics: seed.tactics,
      stamina: seed.stamina,
      clutch: seed.clutch,
    },
    career: {
      matchesPlayed: 0,
      matchesWon: 0,
      eliminations: 0,
      eliminatedCount: 0,
      survivalSeconds: 0,
      mvps: 0,
      bestMatchElims: 0,
      clutchElims: 0,
      currentKillStreak: 0,
      fantasyPointsTotal: 0,
    },
  };
}

export function createInitialAthletes(): AthleteProfile[] {
  return [
    ...ROCK_SEEDS.map((s, i) => buildAthlete('rock', s, i)),
    ...PAPER_SEEDS.map((s, i) => buildAthlete('paper', s, i)),
    ...SCISSORS_SEEDS.map((s, i) => buildAthlete('scissors', s, i)),
  ];
}

export function createInitialStandings(): Record<FactionId, FactionStanding> {
  return {
    rock: {
      faction: 'rock',
      teamName: FACTIONS.rock.teamName,
      shortCode: FACTIONS.rock.shortCode,
      matches: 0,
      wins: 0,
      draws: 0,
      secondPlaces: 0,
      thirdPlaces: 0,
      points: 0,
      eliminations: 0,
      losses: 0,
      survivorsTotal: 0,
      winStreak: 0,
      bestStreak: 0,
    },
    paper: {
      faction: 'paper',
      teamName: FACTIONS.paper.teamName,
      shortCode: FACTIONS.paper.shortCode,
      matches: 0,
      wins: 0,
      draws: 0,
      secondPlaces: 0,
      thirdPlaces: 0,
      points: 0,
      eliminations: 0,
      losses: 0,
      survivorsTotal: 0,
      winStreak: 0,
      bestStreak: 0,
    },
    scissors: {
      faction: 'scissors',
      teamName: FACTIONS.scissors.teamName,
      shortCode: FACTIONS.scissors.shortCode,
      matches: 0,
      wins: 0,
      draws: 0,
      secondPlaces: 0,
      thirdPlaces: 0,
      points: 0,
      eliminations: 0,
      losses: 0,
      survivorsTotal: 0,
      winStreak: 0,
      bestStreak: 0,
    },
  };
}

export function createInitialCoaches(): Record<FactionId, CoachState> {
  return {
    rock: {
      faction: 'rock',
      name: 'Coach Hector Korr',
      title: 'Granite Vanguard Strategist',
      currentTactic: 'phalanx_shield',
      tacticLabel: 'Phalanx Shield',
      currentDoctrine: 'living_shield',
      doctrineLabel: 'Living Shield',
      personality: {
        strategicIntelligence: 85,
        patience: 89,
        riskTolerance: 56,
        adaptability: 76,
        foresight: 86,
        discipline: 91,
        deception: 66,
        emotionalControl: 87,
        learningAbility: 81,
      },
      learning: {
        doctrinePreference: {
          sandwich: 0.02,
          living_shield: 0.08,
          bait: -0.05,
          protected_prey: 0.07,
          let_them_fight: 0.05,
          betrayal: -0.01,
          scattered_survival: 0,
          total_execution: 0,
        },
        formationPreference: {
          blitz_rush: 0,
          phalanx_shield: 0,
          wing_flank: 0,
          evasive_kite: 0,
          balanced_press: 0,
        },
        preyPreservationBias: 0,
        betrayalTimingBias: 0,
        aggressionBias: 0,
        patienceBias: 0,
        doctrineUsageCount: {
          sandwich: 0,
          living_shield: 0,
          bait: 0,
          protected_prey: 0,
          let_them_fight: 0,
          betrayal: 0,
          scattered_survival: 0,
          total_execution: 0,
        },
        doctrineWinCount: {
          sandwich: 0,
          living_shield: 0,
          bait: 0,
          protected_prey: 0,
          let_them_fight: 0,
          betrayal: 0,
          scattered_survival: 0,
          total_execution: 0,
        },
        prematureWipeoutsCommitted: 0,
        predatorWipesFacilitated: 0,
        indirectAssists: 0,
        passivityWarningsReceived: 0,
        successfulBaits: 0,
        successfulEscapes: 0,
        failedFormationChanges: 0,
        vsOpponentDoctrineBias: {},
      },
      rationale: 'Opening Season plan: Phalanx Shield + Living Shield — keep Scissors positioned between Granite Vanguard and Paper until Paper weakens.',
      adaptationCount: 0,
      recentResults: [],
    },
    paper: {
      faction: 'paper',
      name: 'Coach Evelyn Thorne',
      title: 'Parchment Syndicate Director',
      currentTactic: 'wing_flank',
      tacticLabel: 'Wing Flank',
      currentDoctrine: 'sandwich',
      doctrineLabel: 'Sandwich',
      personality: {
        strategicIntelligence: 91,
        patience: 82,
        riskTolerance: 67,
        adaptability: 86,
        foresight: 90,
        discipline: 82,
        deception: 92,
        emotionalControl: 82,
        learningAbility: 87,
      },
      learning: {
        doctrinePreference: {
          sandwich: 0.09,
          living_shield: 0.04,
          bait: 0.03,
          protected_prey: 0.06,
          let_them_fight: 0.03,
          betrayal: 0.03,
          scattered_survival: 0,
          total_execution: 0,
        },
        formationPreference: {
          blitz_rush: 0,
          phalanx_shield: 0,
          wing_flank: 0,
          evasive_kite: 0,
          balanced_press: 0,
        },
        preyPreservationBias: 0,
        betrayalTimingBias: 0,
        aggressionBias: 0,
        patienceBias: 0,
        doctrineUsageCount: {
          sandwich: 0,
          living_shield: 0,
          bait: 0,
          protected_prey: 0,
          let_them_fight: 0,
          betrayal: 0,
          scattered_survival: 0,
          total_execution: 0,
        },
        doctrineWinCount: {
          sandwich: 0,
          living_shield: 0,
          bait: 0,
          protected_prey: 0,
          let_them_fight: 0,
          betrayal: 0,
          scattered_survival: 0,
          total_execution: 0,
        },
        prematureWipeoutsCommitted: 0,
        predatorWipesFacilitated: 0,
        indirectAssists: 0,
        passivityWarningsReceived: 0,
        successfulBaits: 0,
        successfulEscapes: 0,
        failedFormationChanges: 0,
        vsOpponentDoctrineBias: {},
      },
      rationale: 'Opening Season plan: Wing Flank + Sandwich — pressure Rock towards Scissors rather than eliminating our own Scissors counter early.',
      adaptationCount: 0,
      recentResults: [],
    },
    scissors: {
      faction: 'scissors',
      name: 'Coach Renji Kuroda',
      title: 'Crimson Shear Tactician',
      currentTactic: 'blitz_rush',
      tacticLabel: 'Blitz Rush',
      currentDoctrine: 'bait',
      doctrineLabel: 'Bait',
      personality: {
        strategicIntelligence: 86,
        patience: 68,
        riskTolerance: 83,
        adaptability: 89,
        foresight: 84,
        discipline: 75,
        deception: 82,
        emotionalControl: 74,
        learningAbility: 84,
      },
      learning: {
        doctrinePreference: {
          sandwich: 0.05,
          living_shield: -0.01,
          bait: 0.05,
          protected_prey: 0.02,
          let_them_fight: -0.02,
          betrayal: 0.05,
          scattered_survival: 0,
          total_execution: 0,
        },
        formationPreference: {
          blitz_rush: 0,
          phalanx_shield: 0,
          wing_flank: 0,
          evasive_kite: 0,
          balanced_press: 0,
        },
        preyPreservationBias: 0,
        betrayalTimingBias: 0,
        aggressionBias: 0,
        patienceBias: 0,
        doctrineUsageCount: {
          sandwich: 0,
          living_shield: 0,
          bait: 0,
          protected_prey: 0,
          let_them_fight: 0,
          betrayal: 0,
          scattered_survival: 0,
          total_execution: 0,
        },
        doctrineWinCount: {
          sandwich: 0,
          living_shield: 0,
          bait: 0,
          protected_prey: 0,
          let_them_fight: 0,
          betrayal: 0,
          scattered_survival: 0,
          total_execution: 0,
        },
        prematureWipeoutsCommitted: 0,
        predatorWipesFacilitated: 0,
        indirectAssists: 0,
        passivityWarningsReceived: 0,
        successfulBaits: 0,
        successfulEscapes: 0,
        failedFormationChanges: 0,
        vsOpponentDoctrineBias: {},
      },
      rationale: 'Opening Season plan: Blitz Rush + Bait — draw Rock into Paper lanes and time the Betrayal window.',
      adaptationCount: 0,
      recentResults: [],
    },
  };
}

export function createInitialLeagueState(): LeaguePersistentState {
  return {
    season: 1,
    week: 1,
    matchInWeek: 1,
    totalMatchesCompleted: 0,
    schedulePreset: 'development',
    currentSeasonMatchesTarget: WEEKS_PER_SEASON * MATCHES_PER_WEEK,
    currentSeasonWeeksTarget: WEEKS_PER_SEASON,
    standings: createInitialStandings(),
    coaches: createInitialCoaches(),
    lastSavedAt: Date.now(),
  };
}

export function createInitialCommentatorMemory(): CommentatorMemory {
  return {
    totalMatchesCalled: 0,
    allTimeDraws: 0,
    factionAllTimeWins: { rock: 0, paper: 0, scissors: 0 },
    seasonChampions: [],
    longestWinStreak: null,
    highestSingleMatchElims: null,
    rivalries: {},
    milestones: [],
    recentTopicsUsed: [],
  };
}

export function createStableMatchId(
  season: number,
  week: number,
  matchInWeek: number,
): string {
  return `S${season}-W${week}-M${matchInWeek}`;
}

export function createInitialFantasyState(athletes: AthleteProfile[]): FantasyRosterState {
  // Balanced starter 6-athlete roster (2 from each faction) within 120 salary cap
  const defaults = ['rock_1', 'rock_5', 'paper_1', 'paper_3', 'scissors_1', 'scissors_4'];
  const valid = defaults.filter((id) => athletes.some((a) => a.id === id));
  return {
    rosterIds: valid,
    captainId: valid[0] ?? null,
    salaryCap: 125,
    seasonPoints: 0,
    allTimePoints: 0,
    lastMatchPoints: 0,
    lastMatchBreakdown: [],
    history: [],
  };
}

export const WEEKS_PER_SEASON = 6;
export const MATCHES_PER_WEEK = 3;

export function buildUpcomingSchedule(
  season: number,
  week: number,
  matchInWeek: number,
  count = 5,
  weeksPerSeason = WEEKS_PER_SEASON,
): ScheduledMatch[] {
  const safeWeeks = Math.max(1, weeksPerSeason);
  const out: ScheduledMatch[] = [];
  let s = season;
  let w = week;
  let m = matchInWeek;

  for (let i = 0; i < count; i++) {
    let stakes = 'Regular League Fixture';
    if (w === safeWeeks && m === MATCHES_PER_WEEK) {
      stakes = `Season ${s} Championship Finale`;
    } else if (w === safeWeeks) {
      stakes = 'Championship Week Contender Clash';
    } else if (m === MATCHES_PER_WEEK) {
      stakes = `Week ${w} Prime-Time Main Event`;
    } else if (w === 1 && m === 1) {
      stakes = `Season ${s} Opening Kickoff`;
    }

    out.push({
      season: s,
      week: w,
      matchInWeek: m,
      label: `S${s} · W${w} · Match ${m}`,
      stakes,
    });

    m += 1;
    if (m > MATCHES_PER_WEEK) {
      m = 1;
      w += 1;
      if (w > safeWeeks) {
        w = 1;
        s += 1;
      }
    }
  }
  return out;
}

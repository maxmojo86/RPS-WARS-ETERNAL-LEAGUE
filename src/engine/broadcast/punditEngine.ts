import {
  AftershowDebateCard,
  AthleteProfile,
  BroadcastSpeakerId,
  CoachState,
  CommentaryLine,
  CommentatorId,
  CommentatorMemory,
  FactionId,
  FactionStanding,
  IndividualVoiceMemory,
  LegendsProfileFeature,
  MatchArchiveRecord,
  MikeCheckInterviewState,
  MikeCheckSubjectType,
  PersistentFan,
  PunditId,
  RpsnProgrammeId,
} from '../../types/league';
import { DOCTRINE_PROFILES, TACTIC_PROFILES } from '../simulation/coachAI';
import { FACTION_LIST, FACTIONS } from '../simulation/leagueData';
import { hashSeed } from '../simulation/prng';
import {
  generateGroundedFanQuote,
  pickContextualFan,
} from './persistentFans';

export interface BroadcastVoiceMeta {
  id: BroadcastSpeakerId;
  name: string;
  shortName: string;
  role: string;
  factionAffinity: FactionId | 'neutral';
  philosophy: string;
  accentHex: string;
  voicePitch: number;
  voiceRate: number;
  /** Maps onto one of the 3 booth animator slots when speaking in live booth */
  boothProxy: CommentatorId;
}

export const PUNDIT_IDS: PunditId[] = ['gideon', 'celeste', 'tomas'];

export const ALL_BROADCAST_VOICES: Record<BroadcastSpeakerId, BroadcastVoiceMeta> = {
  // Existing live commentary booth (preserved strictly)
  vance: {
    id: 'vance',
    name: 'Vance Sterling',
    shortName: 'Vance',
    role: 'Play-by-Play',
    factionAffinity: 'neutral',
    philosophy: 'Dramatic live storytelling and official broadcast authority.',
    accentHex: '#38BDF8',
    voicePitch: 1.02,
    voiceRate: 1.09,
    boothProxy: 'vance',
  },
  mara: {
    id: 'mara',
    name: 'Dr. Mara Chen',
    shortName: 'Dr. Chen',
    role: 'Tactical Analyst',
    factionAffinity: 'neutral',
    philosophy: 'Data-driven geometry, prey preservation, and doctrine counterplay.',
    accentHex: '#A78BFA',
    voicePitch: 1.18,
    voiceRate: 1.03,
    boothProxy: 'mara',
  },
  brix: {
    id: 'brix',
    name: 'Brix Kowalski',
    shortName: 'Brix',
    role: 'Color Analyst',
    factionAffinity: 'neutral',
    philosophy: 'Former athlete instincts, clutch bravery, and stadium atmosphere.',
    accentHex: '#F59E0B',
    voicePitch: 0.84,
    voiceRate: 1.06,
    boothProxy: 'brix',
  },
  // Stadium Correspondent
  mike: {
    id: 'mike',
    name: 'Mike Check',
    shortName: 'Mike Check',
    role: 'Stadium Correspondent',
    factionAffinity: 'neutral',
    philosophy: 'Punchy, warm pitchside reporting from the stands and touchline.',
    accentHex: '#2563EB',
    voicePitch: 1.1,
    voiceRate: 1.08,
    boothProxy: 'vance',
  },
  // Independent Permanent Aftershow Pundits ("THE FINAL CUT") — one per faction, distinct from booth
  gideon: {
    id: 'gideon',
    name: 'Gideon Slate',
    shortName: 'Gideon',
    role: 'Rock Pundit · The Final Cut',
    factionAffinity: 'rock',
    philosophy: 'Old-school granite discipline, territorial dominance, and earned grit.',
    accentHex: '#F97316',
    voicePitch: 0.78,
    voiceRate: 0.98,
    boothProxy: 'brix',
  },
  celeste: {
    id: 'celeste',
    name: 'Celeste Moreau',
    shortName: 'Celeste',
    role: 'Paper Pundit · The Final Cut',
    factionAffinity: 'paper',
    philosophy: 'Three-body game theory, indirect assists, and surgical restraint.',
    accentHex: '#38BDF8',
    voicePitch: 1.24,
    voiceRate: 1.02,
    boothProxy: 'mara',
  },
  tomas: {
    id: 'tomas',
    name: 'Tomas Lindqvist',
    shortName: 'Tomas',
    role: 'Scissors Pundit · The Final Cut',
    factionAffinity: 'scissors',
    philosophy: 'High-tempo chaos, fearless flanking, and ruthless betrayal timing.',
    accentHex: '#EF4444',
    voicePitch: 0.94,
    voiceRate: 1.12,
    boothProxy: 'vance',
  },
};

const ALL_MEMORY_SPEAKERS: Array<CommentatorId | PunditId> = [
  'vance',
  'mara',
  'brix',
  'gideon',
  'celeste',
  'tomas',
];

let phase2LineSeq = 0;

export function makeBroadcastLine(
  voiceId: BroadcastSpeakerId,
  text: string,
  priority: CommentaryLine['priority'],
  programme: RpsnProgrammeId,
  matchId?: string,
  historicalTag?: string,
): CommentaryLine {
  phase2LineSeq += 1;
  const meta = ALL_BROADCAST_VOICES[voiceId];
  return {
    id: `rpsn_${programme}_${Date.now()}_${phase2LineSeq}`,
    matchId,
    speaker: meta.boothProxy,
    voiceId,
    speakerName: meta.name,
    speakerRole: meta.role,
    programme,
    text,
    priority,
    historicalTag,
    timestamp: Date.now(),
  };
}

function createEmptyVoiceMemory(
  speakerId: CommentatorId | PunditId,
): IndividualVoiceMemory {
  return {
    speakerId,
    predictions: [],
    wrongPredictions: [],
    favouriteAthletes: {},
    coachOpinions: {
      rock: { sentiment: speakerId === 'gideon' ? 25 : 0, lastMatchId: null, note: 'Awaiting live evidence.' },
      paper: { sentiment: speakerId === 'celeste' ? 25 : 0, lastMatchId: null, note: 'Awaiting live evidence.' },
      scissors: { sentiment: speakerId === 'tomas' ? 25 : 0, lastMatchId: null, note: 'Awaiting live evidence.' },
    },
    memorableMatches: [],
    historicTacticalDecisions: [],
    recurringFanIncidents: [],
    previousDisagreements: [],
  };
}

/**
 * Ensures all 6 persistent voices (3 live commentators + 3 independent pundits)
 * have initialized independent memories without disturbing legacy shared records.
 */
export function ensureIndividualMemories(
  memory: CommentatorMemory,
): Record<CommentatorId | PunditId, IndividualVoiceMemory> {
  if (!memory.individualMemories) {
    memory.individualMemories = {} as Record<CommentatorId | PunditId, IndividualVoiceMemory>;
  }
  for (const id of ALL_MEMORY_SPEAKERS) {
    if (!memory.individualMemories[id]) {
      memory.individualMemories[id] = createEmptyVoiceMemory(id);
    }
  }
  return memory.individualMemories;
}

/**
 * Computes deterministic, personality-driven pre-match winner predictions for
 * each commentator and pundit before kickoff so right/wrong calls are tracked honestly.
 */
export function generatePreMatchPredictions(
  standings: Record<FactionId, FactionStanding>,
  coaches: Record<FactionId, CoachState>,
  seed: number,
): Record<CommentatorId | PunditId, FactionId> {
  const byPoints = [...FACTION_LIST].sort((a, b) => {
    if (standings[b].points !== standings[a].points) {
      return standings[b].points - standings[a].points;
    }
    return hashSeed(seed, 'pred_tie', a) - hashSeed(seed, 'pred_tie', b);
  });

  const bestIndirect = [...FACTION_LIST].sort((a, b) => {
    const aAst = coaches[a].learning.indirectAssists ?? 0;
    const bAst = coaches[b].learning.indirectAssists ?? 0;
    if (bAst !== aAst) return bAst - aAst;
    return hashSeed(seed, 'pred_ast', a) - hashSeed(seed, 'pred_ast', b);
  })[0];

  const underdog = byPoints[2];

  return {
    vance: byPoints[0],
    mara: bestIndirect,
    brix: hashSeed(seed, 'brix_bold') % 100 < 55 ? underdog : byPoints[1],
    gideon: hashSeed(seed, 'gid_pick') % 100 < 70 ? 'rock' : byPoints[0],
    celeste: hashSeed(seed, 'cel_pick') % 100 < 70 ? 'paper' : bestIndirect,
    tomas: hashSeed(seed, 'tom_pick') % 100 < 70 ? 'scissors' : underdog,
  };
}

/**
 * Updates each commentator's & pundit's independent persistent memory strictly
 * from an actual completed MatchArchiveRecord. Never fabricates events.
 */
export function recordCompletedMatchInVoiceMemories(
  memory: CommentatorMemory,
  archive: MatchArchiveRecord,
  predictions: Record<CommentatorId | PunditId, FactionId> | null,
): void {
  const allMem = ensureIndividualMemories(memory);
  const now = archive.timestamp || Date.now();
  const st = archive.strategicTelemetry;

  for (const id of ALL_MEMORY_SPEAKERS) {
    const vm = allMem[id];

    // 1. Prediction tracking (including proven-wrong ledger)
    if (predictions && predictions[id]) {
      const pred = predictions[id];
      const correct = !archive.isDraw && archive.winner === pred;
      const rec = {
        matchId: archive.id,
        season: archive.season,
        week: archive.week,
        predictedWinner: pred,
        actualWinner: archive.winner,
        wasDraw: archive.isDraw,
        correct,
        timestamp: now,
      };
      vm.predictions.unshift(rec);
      if (vm.predictions.length > 24) vm.predictions.length = 24;
      if (!correct) {
        vm.wrongPredictions.unshift(rec);
        if (vm.wrongPredictions.length > 12) vm.wrongPredictions.length = 12;
      }
    }

    // 2. Favourite athlete admiration from real MVP / high-elim performances
    const mvp = archive.mvp;
    const meta = ALL_BROADCAST_VOICES[id];
    const likesMvp =
      meta.factionAffinity === 'neutral' ||
      meta.factionAffinity === mvp.faction ||
      mvp.eliminations >= 4;
    if (likesMvp) {
      const existing = vm.favouriteAthletes[mvp.athleteId];
      vm.favouriteAthletes[mvp.athleteId] = {
        name: mvp.name,
        faction: mvp.faction,
        affinity: Math.min(100, (existing?.affinity ?? 10) + 12 + mvp.eliminations * 2),
        lastReason: `MVP in ${archive.id} (${mvp.eliminations} elims, ${mvp.fantasyPoints} FP)`,
      };
      // Cap favourite dictionary size for long-duration reliability
      const keys = Object.keys(vm.favouriteAthletes);
      if (keys.length > 14) {
        keys.sort((a, b) => vm.favouriteAthletes[a].affinity - vm.favouriteAthletes[b].affinity);
        delete vm.favouriteAthletes[keys[0]];
      }
    }

    // 3. Coach opinion shifts grounded in actual outcomes & doctrines
    for (const f of FACTION_LIST) {
      const op = vm.coachOpinions[f];
      const doc = archive.doctrinesUsed?.[f];
      const docLabel = doc ? DOCTRINE_PROFILES[doc].label : 'Balanced';
      const prem = st?.prematurePreyWipeouts.includes(f) ?? false;
      let delta = 0;
      if (archive.winner === f) delta += 8;
      else if (archive.thirdPlace === f) delta -= 6;
      if (prem) delta -= id === 'mara' || id === 'celeste' ? 12 : 7;
      if (id === 'gideon' && doc === 'living_shield') delta += 3;
      if (id === 'celeste' && (st?.indirectAssists?.[f] ?? 0) >= 2) delta += 6;
      if (id === 'tomas' && (doc === 'betrayal' || doc === 'sandwich')) delta += 4;

      op.sentiment = Math.max(-100, Math.min(100, op.sentiment + delta));
      op.lastMatchId = archive.id;
      op.note = prem
        ? `Premature prey wipeout in ${archive.id} (${docLabel})`
        : archive.winner === f
          ? `Delivered victory in ${archive.id} with ${docLabel}`
          : `${docLabel} fell short in ${archive.id}`;
    }

    // 4. Memorable matches (draws, overtime thrillers, 5+ elim performances)
    const isMemorable =
      archive.isDraw ||
      archive.overtimeTriggered ||
      archive.mvp.eliminations >= 5 ||
      (st?.prematurePreyWipeouts.length ?? 0) > 0;
    if (isMemorable) {
      const reason = archive.isDraw
        ? `Rare ${archive.drawReason ?? 'official'} draw at ${archive.durationSeconds.toFixed(1)}s`
        : archive.overtimeTriggered
          ? `Overtime finish (${archive.durationSeconds.toFixed(1)}s) won by ${FACTIONS[archive.winner!].name}`
          : `${archive.mvp.name}'s ${archive.mvp.eliminations}-elimination showcase`;
      vm.memorableMatches.unshift({
        matchId: archive.id,
        season: archive.season,
        week: archive.week,
        reason,
        timestamp: now,
      });
      if (vm.memorableMatches.length > 16) vm.memorableMatches.length = 16;
    }

    // 5. Historic tactical decisions
    if (archive.winner && archive.doctrinesUsed?.[archive.winner]) {
      const winDoc = archive.doctrinesUsed[archive.winner];
      vm.historicTacticalDecisions.unshift({
        matchId: archive.id,
        season: archive.season,
        faction: archive.winner,
        doctrine: winDoc,
        won: true,
        summary: `${FACTIONS[archive.winner].name} won ${archive.id} running ${DOCTRINE_PROFILES[winDoc].label}`,
      });
      if (vm.historicTacticalDecisions.length > 16) {
        vm.historicTacticalDecisions.length = 16;
      }
    }
  }

  // 6. Record authentic pundit disagreement when predictions diverged
  if (predictions) {
    if (predictions.gideon !== predictions.celeste) {
      const topic = `${archive.id} tactical winner call`;
      allMem.gideon.previousDisagreements.unshift({
        matchId: archive.id,
        withSpeaker: 'celeste',
        topic,
        stance: `Backed ${FACTIONS[predictions.gideon].name} over Celeste's ${FACTIONS[predictions.celeste].name} call`,
        timestamp: now,
      });
      allMem.celeste.previousDisagreements.unshift({
        matchId: archive.id,
        withSpeaker: 'gideon',
        topic,
        stance: `Backed ${FACTIONS[predictions.celeste].name} against Gideon's ${FACTIONS[predictions.gideon].name} take`,
        timestamp: now,
      });
      if (allMem.gideon.previousDisagreements.length > 12) {
        allMem.gideon.previousDisagreements.length = 12;
      }
      if (allMem.celeste.previousDisagreements.length > 12) {
        allMem.celeste.previousDisagreements.length = 12;
      }
    }
    if (predictions.mara !== predictions.brix) {
      allMem.mara.previousDisagreements.unshift({
        matchId: archive.id,
        withSpeaker: 'brix',
        topic: `${archive.id} pre-match projection`,
        stance: `Projected ${FACTIONS[predictions.mara].name} while Brix rode ${FACTIONS[predictions.brix].name}`,
        timestamp: now,
      });
      if (allMem.mara.previousDisagreements.length > 12) {
        allMem.mara.previousDisagreements.length = 12;
      }
    }
  }
}

/**
 * Records a verified fan cam / disturbance incident into commentator memories
 * so recurring fans and stadium stories are remembered across broadcasts.
 */
export function recordFanIncidentInVoiceMemories(
  memory: CommentatorMemory,
  matchId: string,
  fanId: string,
  fanName: string,
  eventType: string,
  summary: string,
): void {
  const allMem = ensureIndividualMemories(memory);
  const now = Date.now();
  for (const id of ALL_MEMORY_SPEAKERS) {
    const vm = allMem[id];
    vm.recurringFanIncidents.unshift({
      fanId,
      fanName,
      matchId,
      eventType,
      summary,
      timestamp: now,
    });
    if (vm.recurringFanIncidents.length > 12) {
      vm.recurringFanIncidents.length = 12;
    }
  }
}

/**
 * Retrieves a real, verified memory callback for a speaker (or returns null if none exists).
 * Strictly NEVER fabricates historical events.
 */
export function retrieveVerifiedMemorySnippet(
  memory: CommentatorMemory,
  speakerId: CommentatorId | PunditId,
  archivedMatchIds?: Set<string>,
): string | null {
  const vm = memory.individualMemories?.[speakerId];
  if (!vm) return null;

  const isReal = (matchId: string) =>
    !archivedMatchIds || archivedMatchIds.size === 0 || archivedMatchIds.has(matchId);

  const wrong = vm.wrongPredictions.find((p) => isReal(p.matchId));
  if (wrong) {
    return `I'll own my bad call on ${wrong.matchId} when I picked ${FACTIONS[wrong.predictedWinner].name}`;
  }
  const memorable = vm.memorableMatches.find((m) => isReal(m.matchId));
  if (memorable) {
    return `reminds me of ${memorable.matchId} (${memorable.reason})`;
  }
  const fanInc = vm.recurringFanIncidents[0];
  if (fanInc) {
    return `still thinking about ${fanInc.fanName} from ${fanInc.matchId} (${fanInc.summary})`;
  }
  return null;
}

/**
 * Generates THE FINAL CUT independent aftershow debate featuring Gideon Slate,
 * Celeste Moreau, and Tomas Lindqvist — grounded strictly in real match data
 * and each pundit's persistent memory.
 */
export function generateAftershowDebate(
  archive: MatchArchiveRecord,
  coaches: Record<FactionId, CoachState>,
  memory: CommentatorMemory,
): { card: AftershowDebateCard; lines: CommentaryLine[] } {
  const allMem = ensureIndividualMemories(memory);
  const st = archive.strategicTelemetry;
  const winFaction = archive.winner;
  const winLabel = winFaction ? FACTIONS[winFaction].teamName : 'Nobody (Official Draw)';
  const topic = archive.isDraw
    ? `Aftermath of the ${archive.id} Official Draw`
    : st?.prematurePreyWipeouts.length
      ? `Did ${FACTIONS[st.prematurePreyWipeouts[0]].name} Throw ${archive.id} Away?`
      : `How ${winLabel} Cracked ${archive.id} in ${archive.durationSeconds.toFixed(1)}s`;

  const gidWrong = allMem.gideon.wrongPredictions[0];
  const celDisagree = allMem.celeste.previousDisagreements[0];
  const tomFavs = Object.values(allMem.tomas.favouriteAthletes).sort(
    (a, b) => b.affinity - a.affinity,
  )[0];

  const rockDoc = archive.doctrinesUsed?.rock
    ? DOCTRINE_PROFILES[archive.doctrinesUsed.rock].label
    : coaches.rock.doctrineLabel;
  const paperDoc = archive.doctrinesUsed?.paper
    ? DOCTRINE_PROFILES[archive.doctrinesUsed.paper].label
    : coaches.paper.doctrineLabel;
  const scisDoc = archive.doctrinesUsed?.scissors
    ? DOCTRINE_PROFILES[archive.doctrinesUsed.scissors].label
    : coaches.scissors.doctrineLabel;

  const gideonTake =
    winFaction === 'rock'
      ? `Tell Celeste to put the protractor away! ${coaches.rock.name}'s ${rockDoc} crushed ${archive.id}, and ${archive.mvp.name} sealed it with ${archive.mvp.eliminations} eliminations.`
      : gidWrong && gidWrong.matchId === archive.id
        ? `Fine, laugh it up — my ${FACTIONS[gidWrong.predictedWinner].name} pick in ${archive.id} aged like wet sandstone. ${winLabel} earned that ${archive.durationSeconds.toFixed(1)}-second win.`
        : `Rock ran ${rockDoc} and got out-positioned in ${archive.id}. You cannot surrender the northern hex sectors and expect overtime miracles.`;

  const celesteTake =
    winFaction === 'paper'
      ? `Pure three-body elegance in ${archive.id}. ${coaches.paper.name} deployed ${paperDoc}, logged ${st?.indirectAssists?.paper ?? 0} indirect assist(s), and let Rock and Scissors solve our problem for us.`
      : celDisagree
        ? `Gideon still hasn't learned since our ${celDisagree.matchId} argument. ${archive.id} proved again that ${st?.prematurePreyWipeouts.length ? 'wiping your own prey is tactical self-sabotage' : `positioning with ${winFaction ? DOCTRINE_PROFILES[archive.doctrinesUsed?.[winFaction] ?? 'sandwich'].label : 'patience'} beats brute sprints`}.`
        : `Look at the numbers in ${archive.id}: ${archive.mvp.name} posted ${archive.mvp.fantasyPoints} fantasy points, while ${coaches.paper.name}'s ${paperDoc} left too much daylight on the flanks.`;

  const tomasTake =
    winFaction === 'scissors'
      ? `Chaos stays undefeated! ${coaches.scissors.name}'s ${scisDoc} sliced right through ${archive.id} — Celeste wants chess, we brought Twin-Blade speed!`
      : tomFavs
        ? `Stop blaming aggression, Celeste! ${scisDoc} created ${archive.eliminationsByFaction.scissors} eliminations in ${archive.id}. Give ${tomFavs.name} one cleaner flank and Scissors owns the next fixture.`
        : `Both of you are too cautious — ${archive.id} went ${archive.overtimeTriggered ? 'past 42 seconds into overtime' : `${archive.durationSeconds.toFixed(1)} seconds`} because nobody pulled the Betrayal trigger early enough!`;

  const card: AftershowDebateCard = {
    matchId: archive.id,
    topic,
    punditStances: [
      {
        punditId: 'gideon',
        name: ALL_BROADCAST_VOICES.gideon.name,
        faction: 'rock',
        philosophy: ALL_BROADCAST_VOICES.gideon.philosophy,
        take: gideonTake,
        memoryReference: gidWrong ? `Owned wrong pick (${gidWrong.matchId})` : undefined,
      },
      {
        punditId: 'celeste',
        name: ALL_BROADCAST_VOICES.celeste.name,
        faction: 'paper',
        philosophy: ALL_BROADCAST_VOICES.celeste.philosophy,
        take: celesteTake,
        memoryReference: celDisagree ? `Cited debate vs Gideon (${celDisagree.matchId})` : undefined,
      },
      {
        punditId: 'tomas',
        name: ALL_BROADCAST_VOICES.tomas.name,
        faction: 'scissors',
        philosophy: ALL_BROADCAST_VOICES.tomas.philosophy,
        take: tomasTake,
        memoryReference: tomFavs ? `Tracking ${tomFavs.name}` : undefined,
      },
    ],
  };

  const lines: CommentaryLine[] = [
    makeBroadcastLine('gideon', gideonTake, 'high', 'the_final_cut', archive.id, 'The Final Cut'),
    makeBroadcastLine('celeste', celesteTake, 'high', 'the_final_cut', archive.id, 'The Final Cut'),
    makeBroadcastLine('tomas', tomasTake, 'high', 'the_final_cut', archive.id, 'The Final Cut'),
  ];

  return { card, lines };
}

/**
 * Generates RPSN SPORTSCENTER desk headlines & upcoming fixture preview lines.
 */
export function generateSportsCenterLines(
  season: number,
  week: number,
  matchInWeek: number,
  standings: Record<FactionId, FactionStanding>,
  memory: CommentatorMemory,
  recentArchives: MatchArchiveRecord[],
): CommentaryLine[] {
  const sorted = [...FACTION_LIST].sort(
    (a, b) => standings[b].points - standings[a].points,
  );
  const leader = sorted[0];
  const last = recentArchives[0];
  const vanceMem = retrieveVerifiedMemorySnippet(memory, 'vance');
  const maraMem = retrieveVerifiedMemorySnippet(memory, 'mara');

  const leadStory = last
    ? `Welcome to RPSN SportsCenter! Coming off ${last.id}, ${FACTIONS[leader].teamName} pace Season ${season} with ${standings[leader].points} points heading into Week ${week}, Match ${matchInWeek}.`
    : `Welcome to RPSN SportsCenter! Season ${season}, Week ${week}, Match ${matchInWeek} is up next under Official Rules v1.1 with the 42-second regulation clock.`;

  const secondLine = maraMem
    ? `On the analytics board, ${memory.totalMatchesCalled} Eternal League matches are in the books — and ${maraMem}.`
    : `All-time ledger check: Rock ${memory.factionAllTimeWins.rock}, Paper ${memory.factionAllTimeWins.paper}, Scissors ${memory.factionAllTimeWins.scissors} across ${memory.totalMatchesCalled} called fixtures${vanceMem ? ` — ${vanceMem}` : ''}.`;

  return [
    makeBroadcastLine('vance', leadStory, 'high', 'sportscenter', undefined, 'RPSN SportsCenter'),
    makeBroadcastLine('mara', secondLine, 'normal', 'sportscenter', undefined, 'League Wire'),
  ];
}

/**
 * Generates an RPSN LEGENDS historical athlete profile & championship documentary
 * strictly from real persisted AthleteCareerStats and CommentatorMemory.
 */
export function generateLegendsFeature(
  athletes: AthleteProfile[],
  memory: CommentatorMemory,
  seed: number,
): { feature: LegendsProfileFeature; lines: CommentaryLine[] } {
  const ranked = [...athletes].sort((a, b) => {
    const scoreA = a.career.mvps * 12 + a.career.eliminations * 2 + a.career.matchesWon;
    const scoreB = b.career.mvps * 12 + b.career.eliminations * 2 + b.career.matchesWon;
    if (scoreB !== scoreA) return scoreB - scoreA;
    return hashSeed(seed, 'legend_tie', a.id) - hashSeed(seed, 'legend_tie', b.id);
  });

  const pickIdx = hashSeed(seed, 'legend_rotate') % Math.min(6, ranked.length);
  const ath = ranked[pickIdx];
  const titles = memory.seasonChampions.filter((c) => c.winner === ath.faction);
  const champNote =
    titles.length > 0
      ? `${FACTIONS[ath.faction].teamName} have captured ${titles.length} Eternal League championship(s), most recently Season ${titles[titles.length - 1].season}.`
      : `Chasing ${FACTIONS[ath.faction].teamName}'s breakthrough Eternal League season title.`;

  const headline = `${ath.name.toUpperCase()} "${ath.nickname.toUpperCase()}" · ${FACTIONS[ath.faction].name.toUpperCase()} ${ath.archetype.toUpperCase()}`;
  const narrative =
    ath.career.matchesPlayed > 0
      ? `Across ${ath.career.matchesPlayed} career appearances, #${ath.number} ${ath.name} has logged ${ath.career.eliminations} eliminations, ${ath.career.mvps} MVP honors, and a single-match best of ${ath.career.bestMatchElims} takedowns.`
      : `#${ath.number} ${ath.name} enters The Tesseract rated ${ath.attributes.speed} Speed and ${ath.attributes.tactics} Tactics as a cornerstone ${ath.archetype} for ${FACTIONS[ath.faction].teamName}.`;

  const feature: LegendsProfileFeature = {
    athleteId: ath.id,
    name: ath.name,
    nickname: ath.nickname,
    faction: ath.faction,
    archetype: ath.archetype,
    headline,
    narrative,
    careerElims: ath.career.eliminations,
    careerMvps: ath.career.mvps,
    careerWins: ath.career.matchesWon,
    bestMatchElims: ath.career.bestMatchElims,
    championshipNote: champNote,
  };

  const lines: CommentaryLine[] = [
    makeBroadcastLine(
      'vance',
      `RPSN Legends spotlights #${ath.number} ${ath.name}, "${ath.nickname}". ${narrative}`,
      'high',
      'legends',
      undefined,
      'RPSN Legends',
    ),
    makeBroadcastLine(
      'brix',
      `${champNote} Whenever ${ath.name} hits stride in overtime, everybody in the arena sits up.`,
      'normal',
      'legends',
      undefined,
      'Hall of Hex',
    ),
  ];

  return { feature, lines };
}

/**
 * Generates a short contextual stadium interview conducted by Mike Check
 * (anthropomorphic microphone reporter in a blue blazer) with a named fan,
 * coach, eliminated athlete, or stadium security personnel.
 */
export function generateMikeCheckInterview(
  seed: number,
  matchId: string,
  season: number,
  week: number,
  fans: PersistentFan[],
  coaches: Record<FactionId, CoachState>,
  athletes: AthleteProfile[],
  recentArchives: MatchArchiveRecord[],
  forcedSubject?: MikeCheckSubjectType,
): {
  interview: MikeCheckInterviewState;
  lines: CommentaryLine[];
  interviewedFan: PersistentFan | null;
} {
  const subjectTypes: MikeCheckSubjectType[] = [
    'fan',
    'fan',
    'coach',
    'eliminated_athlete',
    'security',
  ];
  const subjectType =
    forcedSubject ?? subjectTypes[hashSeed(seed, 'mike_subj') % subjectTypes.length];
  const last = recentArchives[0] ?? null;

  if (subjectType === 'fan') {
    const preferredFaction = last?.winner ?? FACTION_LIST[hashSeed(seed, 'mike_fac') % 3];
    const fan = pickContextualFan(fans, seed + 17, preferredFaction);
    const { topic, quote } = generateGroundedFanQuote(fan, coaches, athletes, recentArchives);

    fan.broadcastAppearances += 1;
    fan.interviewHistory.unshift({
      matchId,
      season,
      week,
      topic,
      quote,
      timestamp: Date.now(),
    });
    if (fan.interviewHistory.length > 8) fan.interviewHistory.length = 8;

    const roleSuffix = fan.isAdoptedSupporter
      ? ' · Adopted Virtual Supporter (Fictionalized Profile)'
      : ` (${fan.matchesAttended} matches)`;
    const question = `Mike Check here in ${fan.section} with ${fan.name}! Give us the real pulse from the stands!`;
    const interview: MikeCheckInterviewState = {
      active: true,
      animation: 'interviewing',
      subjectType: 'fan',
      subjectId: fan.id,
      subjectName: fan.name,
      subjectRole: `${FACTIONS[fan.faction].name} Fan · ${fan.section}${roleSuffix}`,
      subjectFaction: fan.faction,
      question,
      answer: quote,
      stage: 'question',
      startedAt: Date.now(),
      durationSec: 11,
    };

    const lines = [
      makeBroadcastLine('mike', question, 'high', 'from_the_stands', matchId, 'From The Stands'),
      makeBroadcastLine(
        fan.faction === 'rock' ? 'gideon' : fan.faction === 'paper' ? 'celeste' : 'tomas',
        `${fan.name}${fan.isAdoptedSupporter ? ' (Virtual Supporter Profile)' : ''}: "${quote}"`,
        'normal',
        'from_the_stands',
        matchId,
        fan.isAdoptedSupporter ? 'Fictionalized Supporter Cam' : fan.section,
      ),
    ];
    return { interview, lines, interviewedFan: fan };
  }

  if (subjectType === 'coach') {
    const f = last?.winner ?? FACTION_LIST[hashSeed(seed, 'mike_coach') % 3];
    const coach = coaches[f];
    const question = `Mike Check touchline with ${coach.name} of ${FACTIONS[f].teamName} — why ${TACTIC_PROFILES[coach.currentTactic].label} paired with ${DOCTRINE_PROFILES[coach.currentDoctrine].label}?`;
    const answer = `${coach.rationale} We've adapted ${coach.adaptationCount} times this cycle, and our athletes know the 42-second clock rewards discipline.`;
    const interview: MikeCheckInterviewState = {
      active: true,
      animation: 'interviewing',
      subjectType: 'coach',
      subjectId: `coach_${f}`,
      subjectName: coach.name,
      subjectRole: `${FACTIONS[f].teamName} Head Coach`,
      subjectFaction: f,
      question,
      answer,
      stage: 'question',
      startedAt: Date.now(),
      durationSec: 11,
    };
    const lines = [
      makeBroadcastLine('mike', question, 'high', 'from_the_stands', matchId, 'Touchline Report'),
      makeBroadcastLine(
        f === 'rock' ? 'gideon' : f === 'paper' ? 'celeste' : 'tomas',
        `${coach.name}: "${answer}"`,
        'normal',
        'from_the_stands',
        matchId,
        'Coach Mic',
      ),
    ];
    return { interview, lines, interviewedFan: null };
  }

  if (subjectType === 'eliminated_athlete') {
    const losingFaction =
      last?.thirdPlace ?? FACTION_LIST[hashSeed(seed, 'mike_ath_fac') % 3];
    const pool = athletes.filter((a) => a.faction === losingFaction);
    const ath = pool[hashSeed(seed, 'mike_ath') % Math.max(1, pool.length)] ?? athletes[0];
    const question = `Mike Check catching up with #${ath.number} ${ath.name} by the tunnel — what caught ${FACTIONS[ath.faction].name} off guard out there?`;
    const answer = `We got pinched near the outer hex edge${last ? ` in ${last.id}` : ''}. I've got ${ath.career.eliminations} career eliminations — give me one cleaner angle next week and we flip it.`;
    const interview: MikeCheckInterviewState = {
      active: true,
      animation: 'interviewing',
      subjectType: 'eliminated_athlete',
      subjectId: ath.id,
      subjectName: ath.name,
      subjectRole: `#${ath.number} ${FACTIONS[ath.faction].name} ${ath.archetype}`,
      subjectFaction: ath.faction,
      question,
      answer,
      stage: 'question',
      startedAt: Date.now(),
      durationSec: 11,
    };
    const lines = [
      makeBroadcastLine('mike', question, 'high', 'from_the_stands', matchId, 'Tunnel Check-In'),
      makeBroadcastLine('brix', `${ath.name}: "${answer}"`, 'normal', 'from_the_stands', matchId, 'Athlete Mic'),
    ];
    return { interview, lines, interviewedFan: null };
  }

  // Stadium Security personnel
  const officers = [
    { name: 'Chief Barnaby Briggs', role: 'The Tesseract Head of Security' },
    { name: 'Officer Denise Vance-Free', role: 'Lower Bowl Steward Lead' },
    { name: 'Captain Ray Delgado', role: 'Touchline Containment Chief' },
  ];
  officers[1].name = 'Officer Denise Callahan';
  const officer = officers[hashSeed(seed, 'mike_sec') % officers.length];
  const question = `Mike Check checking in with ${officer.name} — how are the 180 diehard regulars behaving inside The Tesseract tonight?`;
  const answer = `Mostly foam fingers and loud chants, Mike! We confiscated three oversized inflatable scissors in the south tunnel, but the touchline is locked down tight.`;
  const interview: MikeCheckInterviewState = {
    active: true,
    animation: 'interviewing',
    subjectType: 'security',
    subjectId: `sec_${hashSeed(seed, 'mike_sec') % officers.length}`,
    subjectName: officer.name,
    subjectRole: officer.role,
    subjectFaction: null,
    question,
    answer,
    stage: 'question',
    startedAt: Date.now(),
    durationSec: 11,
  };
  const lines = [
    makeBroadcastLine('mike', question, 'high', 'from_the_stands', matchId, 'Security Beat'),
    makeBroadcastLine('vance', `${officer.name}: "${answer}"`, 'normal', 'from_the_stands', matchId, 'Arena Security'),
  ];
  return { interview, lines, interviewedFan: null };
}

const PROGRAMME_TITLES: Record<RpsnProgrammeId, string> = {
  matchday: 'RPSN Matchday',
  the_final_cut: 'The Final Cut',
  from_the_stands: 'From The Stands',
  sportscenter: 'RPSN SportsCenter',
  legends: 'RPSN Legends',
};

const PROGRAMME_PREPOSITIONS: Record<RpsnProgrammeId, string> = {
  matchday: 'presented by',
  the_final_cut: 'brought to you by',
  from_the_stands: 'supported by',
  sportscenter: 'powered by',
  legends: 'in association with',
};

/**
 * Generates a single concise broadcast programme transition acknowledgement
 * for an approved title sponsor. Never repeats spam or breaks live play-by-play.
 */
export function buildProgrammeSponsorAcknowledgement(
  programmeId: RpsnProgrammeId,
  brandName: string,
  tagline: string,
  matchId: string,
): CommentaryLine {
  const voice: BroadcastSpeakerId =
    programmeId === 'from_the_stands'
      ? 'mike'
      : programmeId === 'the_final_cut'
        ? 'gideon'
        : 'vance';
  const showTitle = PROGRAMME_TITLES[programmeId] ?? 'RPSN';
  const prep = PROGRAMME_PREPOSITIONS[programmeId] ?? 'presented by';
  const cleanTagline = tagline.trim();
  const suffix = cleanTagline ? ` — ${cleanTagline}.` : '.';
  const text = `${showTitle} is ${prep} ${brandName}${suffix}`;
  return makeBroadcastLine(voice, text, 'normal', programmeId, matchId, 'Programme Partner');
}


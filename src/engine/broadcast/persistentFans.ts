import {
  AthleteProfile,
  CoachState,
  FactionId,
  FanPersonalityArchetype,
  FanRelationship,
  MatchArchiveRecord,
  PersistentFan,
} from '../../types/league';
import { DOCTRINE_PROFILES } from '../simulation/coachAI';
import { FACTION_LIST, FACTIONS } from '../simulation/leagueData';
import { hashSeed } from '../simulation/prng';

export const FANS_PER_FACTION = 60;
export const TOTAL_PERSISTENT_FANS = FANS_PER_FACTION * 3; // 180 adult fans

const FIRST_NAMES_A = [
  'Arthur', 'Beatrice', 'Carlos', 'Diana', 'Edward', 'Fiona', 'Gordon', 'Hannah',
  'Ibrahim', 'Jolene', 'Kenneth', 'Lydia', 'Malcolm', 'Nadia', 'Oscar', 'Patricia',
  'Quentin', 'Rosa', 'Samuel', 'Tessa', 'Umar', 'Valerie', 'Walter', 'Ximena',
  'Yusuf', 'Zelda', 'Bernard', 'Clara', 'Desmond', 'Elena',
];

const FIRST_NAMES_B = [
  'Frank', 'Gloria', 'Hector', 'Ingrid', 'Julian', 'Kendra', 'Leonard', 'Miriam',
  'Norman', 'Olive', 'Preston', 'Ramona', 'Simon', 'Tabitha', 'Victor', 'Wendy',
  'Xavier', 'Yvonne', 'Zachary', 'Agnes', 'Bruno', 'Camille', 'Derrick', 'Estelle',
  'Felix', 'Greta', 'Harvey', 'Iris', 'Jerome', 'Karina',
];

const LAST_NAMES_BY_FACTION: Record<FactionId, string[]> = {
  rock: [
    'Gravel', 'Boulderman', 'Quarry', 'Cobble', 'Slater', 'Granite', 'Masonry',
    'Craggs', 'Pebbleton', 'Basalt', 'Flint', 'Chalker', 'Dolomite', 'Rubble',
    'Shale', 'Kessler', 'Oakhurst', 'Vandenberg', 'Hammersmith', 'Brimstone',
  ],
  paper: [
    'Vellum', 'Parchment', 'Folger', 'Bindery', 'Pressman', 'Callahan', 'Origami',
    'Quill', 'Folio', 'Broadsheet', 'Ledger', 'Marquez', 'Linwood', 'Creaser',
    'Drafton', 'Scrolls', 'Scribe', 'Papyrus', 'Whitmore', 'Alder',
  ],
  scissors: [
    'Shearer', 'Cutler', 'Snips', 'Blades', 'Honing', 'Edgeworth', 'Carver',
    'Trimble', 'Ferrier', 'Kowalski-No', 'Rivets', 'Steelman', 'Notch', 'Garrick',
    'Vargas', 'Sharpe', 'Clipper', 'Bevel', 'Lancer', 'Tinsley',
  ],
};

// Keep distinct from commentator Brix Kowalski
LAST_NAMES_BY_FACTION.scissors[9] = 'Rafferty';

const PERSONALITIES: FanPersonalityArchetype[] = [
  'diehard_ultra',
  'stat_nerd',
  'cynical_veteran',
  'optimistic_superfan',
  'costume_mascot',
  'tactical_armchair_coach',
  'casual_socialite',
  'dramatic_heckler',
];

const SECTIONS_BY_FACTION: Record<FactionId, string[]> = {
  rock: ['North Wall 101', 'Granite Terrace 104', 'Quarry Bowl 108', 'Basalt Upper 202'],
  paper: ['East Fold 112', 'Vellum Suite 115', 'Syndicate Deck 119', 'Origami Loft 214'],
  scissors: ['South Shear 121', 'Cobalt Pit 125', 'Blade Corner 129', 'Twin-Edge Upper 226'],
};

const COSTUME_PROPS: Record<FactionId, string[]> = {
  rock: [
    'Foam Boulder Helmet',
    'Cardboard Quarry Shield',
    'Granite Cape',
    'Hard Hat with Team Stripes',
    'Oversized Pebble Foam Finger',
    'Retro Season-1 Jersey',
  ],
  paper: [
    'Giant Origami Crown',
    'Newspaper Cape',
    'Oversized Clipboard',
    'Paper-Plane Hat',
    'Golden Bookmark Scarf',
    'Tactical Geometry Sash',
  ],
  scissors: [
    'Foam Twin-Blade Crown',
    'Chrome-Painted Visor',
    'Sparkling Cobalt Scarf',
    'Cardboard Shears Sign',
    'Crimson Cape',
    'Retro Razor Bucket Hat',
  ],
};

const CATCHPHRASES: Record<FactionId, string[]> = {
  rock: [
    'Hold the North Wall!',
    'Solid as granite, never cracks!',
    'Bring back the Phalanx!',
    'Don’t rush Paper — let Scissors eat first!',
    'Quarry pride forever!',
    'Overtime belongs to Rock!',
  ],
  paper: [
    'Fold the whole arena!',
    'Geometry beats brute force every week!',
    'Trust the Living Shield!',
    'Paper covers all sins!',
    'Wait for the Rock collapse!',
    'Syndicate chess at 30 frames a second!',
  ],
  scissors: [
    'Snip the flanks and run!',
    'Chaos is our favourite doctrine!',
    'Shear through the middle!',
    'One clean betrayal wins the cup!',
    'Twin blades, zero mercy!',
    'Speed kills in the hex!',
  ],
};

/**
 * Generates 180 deterministic persistent adult fans (60 per faction) with
 * personalities, favourite athletes, coach opinions, relationships, attendance
 * history, and interview histories.
 */
export function createInitialPersistentFans(
  athletes: AthleteProfile[],
): PersistentFan[] {
  const byFaction: Record<FactionId, AthleteProfile[]> = {
    rock: athletes.filter((a) => a.faction === 'rock'),
    paper: athletes.filter((a) => a.faction === 'paper'),
    scissors: athletes.filter((a) => a.faction === 'scissors'),
  };

  const fans: PersistentFan[] = [];

  for (const faction of FACTION_LIST) {
    const factionAthletes = byFaction[faction];
    const lastNames = LAST_NAMES_BY_FACTION[faction];
    const sections = SECTIONS_BY_FACTION[faction];
    const props = COSTUME_PROPS[faction];
    const phrases = CATCHPHRASES[faction];

    for (let i = 0; i < FANS_PER_FACTION; i++) {
      const h = hashSeed(90210, faction, i);
      const firstName =
        i < 30 ? FIRST_NAMES_A[i] : FIRST_NAMES_B[i - 30];
      const lastName = lastNames[(i * 7 + (h % 5)) % lastNames.length];
      const suffix = i >= 40 && i % 10 === 0 ? ' Sr.' : '';
      const fullName = `${firstName} ${lastName}${suffix}`;
      const age = 21 + (h % 54); // strictly adult: 21..74
      const fav =
        factionAthletes[h % Math.max(1, factionAthletes.length)] ?? athletes[0];
      const personality = PERSONALITIES[(i + (h % 3)) % PERSONALITIES.length];
      const initialOpinion = 20 + ((h >>> 4) % 55); // +20..+74

      fans.push({
        id: `fan_${faction}_${String(i + 1).padStart(2, '0')}`,
        name: fullName,
        age,
        faction,
        section: sections[i % sections.length],
        personality,
        favouriteAthleteId: fav.id,
        favouriteAthleteName: fav.name,
        coachOpinion: initialOpinion,
        relationship: {
          otherFanId: '',
          otherFanName: '',
          relation: 'best_friend',
        },
        matchesAttended: 0,
        seasonsAttended: 1,
        broadcastAppearances: 0,
        costumeProp: props[i % props.length],
        catchphrase: phrases[i % phrases.length],
        interviewHistory: [],
      });
    }
  }

  // Wire deterministic relationships (spouses, partners, siblings, best friends, and cross-faction section rivals)
  const relationTypes: FanRelationship['relation'][] = [
    'spouse',
    'partner',
    'best_friend',
    'sibling',
    'section_rival',
  ];

  for (let i = 0; i < fans.length; i++) {
    const fan = fans[i];
    const localIdx = i % FANS_PER_FACTION;
    const relType = relationTypes[localIdx % relationTypes.length];

    let partnerIdx: number;
    if (relType === 'section_rival') {
      // Pair with a fan from another faction (great for awkward Kiss Cam declines & comedic banter)
      const nextFactionOffset =
        ((Math.floor(i / FANS_PER_FACTION) + 1) % 3) * FANS_PER_FACTION;
      partnerIdx = nextFactionOffset + localIdx;
    } else {
      // Pair adjacent fans in the same faction
      const base = Math.floor(i / FANS_PER_FACTION) * FANS_PER_FACTION;
      const pairedLocal =
        localIdx % 2 === 0
          ? Math.min(FANS_PER_FACTION - 1, localIdx + 1)
          : localIdx - 1;
      partnerIdx = base + pairedLocal;
    }

    const other = fans[partnerIdx];
    fan.relationship = {
      otherFanId: other.id,
      otherFanName: other.name,
      relation: relType,
    };
  }

  return fans;
}

/**
 * Normalizes a persisted fan list or backfills cleanly if loading a pre-Phase-2 save.
 */
export function ensurePersistentFans(
  existing: PersistentFan[] | null | undefined,
  athletes: AthleteProfile[],
): PersistentFan[] {
  if (
    Array.isArray(existing) &&
    existing.length === TOTAL_PERSISTENT_FANS &&
    existing.every((f) => f && f.id && f.name && f.age >= 21)
  ) {
    return existing.map((f) => ({
      ...f,
      relationship: { ...f.relationship },
      interviewHistory: Array.isArray(f.interviewHistory)
        ? f.interviewHistory.slice(0, 12)
        : [],
    }));
  }
  return createInitialPersistentFans(athletes);
}

/**
 * Updates attendance records and grounded coach opinions after a completed match.
 * Purely narrative/broadcast persistence — zero effect on competitive outcomes.
 */
export function updatePersistentFansAfterMatch(
  fans: PersistentFan[],
  archive: MatchArchiveRecord,
  isNewSeasonRollover: boolean,
): void {
  const prematureSet = new Set(
    archive.strategicTelemetry?.prematurePreyWipeouts ?? [],
  );

  for (let i = 0; i < fans.length; i++) {
    const fan = fans[i];
    // ~72% attendance probability per match, deterministic per (seed, fanId)
    const roll = hashSeed(archive.seed, 'fan_attend', fan.id) % 100;
    const attended = roll < 72 || fan.broadcastAppearances > 0;
    if (!attended) continue;

    fan.matchesAttended += 1;
    if (isNewSeasonRollover) {
      fan.seasonsAttended += 1;
    }

    // Evolve coach opinion from actual match outcome
    let delta = 0;
    if (archive.winner === fan.faction) {
      delta += 8;
      if (archive.mvp.athleteId === fan.favouriteAthleteId) delta += 5;
    } else if (archive.isDraw) {
      delta += 1;
    } else {
      delta -= 5;
      if (archive.thirdPlace === fan.faction) delta -= 4;
    }
    if (prematureSet.has(fan.faction)) {
      delta -= 7;
    }
    if (fan.personality === 'cynical_veteran' || fan.personality === 'dramatic_heckler') {
      delta = delta < 0 ? Math.round(delta * 1.25) : Math.round(delta * 0.75);
    } else if (fan.personality === 'optimistic_superfan') {
      delta = delta > 0 ? Math.round(delta * 1.25) : Math.round(delta * 0.6);
    }
    fan.coachOpinion = Math.max(-100, Math.min(100, fan.coachOpinion + delta));
  }
}

/**
 * Merges server-approved Adopted Virtual Supporters into the persistent fan list
 * strictly for cosmetic broadcast features (Mike Check, Fan Cam, crowd reactions).
 * Never mutates simulation state or fabricates real-world personal statements.
 */
export function mergeAdoptedSupportersIntoFans(
  fans: PersistentFan[],
  adopted: Array<{
    id: string;
    basePersistentFanId: string | null;
    displayName: string;
    faction: FactionId;
    favoriteAthleteId: string;
    grandstandSection: string;
    outfitStyle: string;
    bannerCaption: string;
    fictionalTagline: string;
    attendanceCount: number;
  }>,
  athletes: AthleteProfile[],
): PersistentFan[] {
  if (!adopted || adopted.length === 0) return fans;
  const byId = new Map<string, PersistentFan>();
  for (const f of fans) byId.set(f.id, f);

  for (const sup of adopted) {
    const favAth =
      athletes.find((a) => a.id === sup.favoriteAthleteId) ??
      athletes.find((a) => a.faction === sup.faction) ??
      athletes[0];
    const targetId =
      sup.basePersistentFanId && byId.has(sup.basePersistentFanId)
        ? sup.basePersistentFanId
        : `adopted_${sup.id}`;
    const existing = byId.get(targetId);

    if (existing) {
      existing.name = sup.displayName;
      existing.faction = sup.faction;
      existing.section = sup.grandstandSection;
      existing.favouriteAthleteId = favAth.id;
      existing.favouriteAthleteName = favAth.name;
      existing.costumeProp = sup.outfitStyle.replace(/_/g, ' ');
      if (sup.bannerCaption) existing.catchphrase = sup.bannerCaption;
      existing.matchesAttended = Math.max(existing.matchesAttended, sup.attendanceCount);
      existing.isAdoptedSupporter = true;
      existing.adoptedSupporterId = sup.id;
      existing.outfitStyle = sup.outfitStyle;
      existing.bannerCaption = sup.bannerCaption;
      existing.fictionalProfileLabel = 'Fictionalized RPSN Virtual Supporter Profile';
    } else {
      const peer = fans.find((f) => f.faction === sup.faction) ?? fans[0];
      const created: PersistentFan = {
        id: targetId,
        name: sup.displayName,
        age: 29,
        faction: sup.faction,
        section: sup.grandstandSection,
        personality: 'optimistic_superfan',
        favouriteAthleteId: favAth.id,
        favouriteAthleteName: favAth.name,
        coachOpinion: 55,
        relationship: {
          otherFanId: peer?.id ?? 'fan_rock_01',
          otherFanName: peer?.name ?? 'Marcus Stone',
          relation: 'best_friend',
        },
        matchesAttended: Math.max(1, sup.attendanceCount),
        seasonsAttended: 1,
        broadcastAppearances: 0,
        costumeProp: sup.outfitStyle.replace(/_/g, ' '),
        catchphrase:
          sup.bannerCaption ||
          sup.fictionalTagline ||
          `Backing ${FACTIONS[sup.faction].teamName} from ${sup.grandstandSection}!`,
        interviewHistory: [],
        isAdoptedSupporter: true,
        adoptedSupporterId: sup.id,
        outfitStyle: sup.outfitStyle,
        bannerCaption: sup.bannerCaption,
        fictionalProfileLabel: 'Fictionalized RPSN Virtual Supporter Profile',
      };
      fans.push(created);
      byId.set(targetId, created);
    }
  }

  return fans;
}

/**
 * Picks a contextual fan for Fan Cam / Mike Check interviews, favouring recurring
 * stadium personalities and approved adopted virtual supporters.
 */
export function pickContextualFan(
  fans: PersistentFan[],
  seed: number,
  preferredFaction?: FactionId | null,
  preferredPersonality?: FanPersonalityArchetype,
): PersistentFan {
  let pool = preferredFaction
    ? fans.filter((f) => f.faction === preferredFaction)
    : fans;
  if (preferredPersonality) {
    const narrow = pool.filter((f) => f.personality === preferredPersonality);
    if (narrow.length > 0) pool = narrow;
  }
  if (pool.length === 0) pool = fans;

  // Highlight approved adopted virtual supporters cleanly in Fan Cam / Mike Check rotations
  const adoptedPool = pool.filter((f) => f.isAdoptedSupporter);
  if (adoptedPool.length > 0 && hashSeed(seed, 'fan_adopted_bias') % 100 < 40) {
    return adoptedPool[hashSeed(seed, 'fan_adopted_pick') % adoptedPool.length];
  }

  // 35% chance to revisit a recurring fan personality so viewers recognise regulars
  const regulars = pool.filter((f) => f.broadcastAppearances >= 1);
  if (regulars.length > 0 && hashSeed(seed, 'fan_regular_bias') % 100 < 35) {
    return regulars[hashSeed(seed, 'fan_reg_pick') % regulars.length];
  }
  return pool[hashSeed(seed, 'fan_pool_pick') % pool.length];
}

/**
 * Generates grounded fan interview dialogue strictly from actual match history,
 * favourite athlete statistics, coach records, and previous appearances.
 */
export function generateGroundedFanQuote(
  fan: PersistentFan,
  coaches: Record<FactionId, CoachState>,
  athletes: AthleteProfile[],
  recentArchives: MatchArchiveRecord[],
): { topic: string; quote: string } {
  const coach = coaches[fan.faction];
  const fav =
    athletes.find((a) => a.id === fan.favouriteAthleteId) ??
    athletes.find((a) => a.faction === fan.faction) ??
    athletes[0];
  const lastMatch = recentArchives[0] ?? null;
  const returningTag =
    fan.interviewHistory.length > 0
      ? `You remember me from Week ${fan.interviewHistory[0].week}, Mike — `
      : fan.matchesAttended >= 5
        ? `I've been in ${fan.section} for ${fan.matchesAttended} matches now — `
        : '';

  if (lastMatch && lastMatch.winner === fan.faction) {
    const doc = lastMatch.doctrinesUsed?.[fan.faction];
    const docLabel = doc ? DOCTRINE_PROFILES[doc].label : coach.doctrineLabel;
    return {
      topic: `${FACTIONS[fan.faction].name} Victory Reaction`,
      quote: `${returningTag}watching ${coach.name} dial up ${docLabel} in ${lastMatch.id} was pure magic! ${fav.name} already has ${fav.career.eliminations} career eliminations — ${fan.catchphrase}`,
    };
  }

  if (lastMatch && lastMatch.thirdPlace === fan.faction) {
    const coachBlast =
      fan.coachOpinion < 0
        ? `${coach.name} is testing my patience in ${fan.section} after finishing third in ${lastMatch.id}.`
        : `Rough outing in ${lastMatch.id}, but I still back ${coach.name} to adjust.`;
    return {
      topic: `${FACTIONS[fan.faction].name} Tough Loss Check-In`,
      quote: `${returningTag}${coachBlast} At least ${fav.name} (${fav.career.mvps} career MVPs) always leaves it on the hex.`,
    };
  }

  if (lastMatch && lastMatch.isDraw) {
    return {
      topic: 'Official Draw Reaction',
      quote: `${returningTag}a genuine draw in ${lastMatch.id}! Even my ${fan.relationship.relation.replace('_', ' ')} ${fan.relationship.otherFanName} couldn't believe the whole arena cleared out.`,
    };
  }

  const opinionLine =
    fan.coachOpinion >= 40
      ? `I'm 100% behind ${coach.name}'s ${coach.doctrineLabel} call today.`
      : fan.coachOpinion <= -10
        ? `${coach.name} needs to quit playing safe and unleash ${fav.name}!`
        : `Let's see if ${coach.name}'s ${coach.tacticLabel} holds up against the flanks.`;

  return {
    topic: `Section ${fan.section} Matchday Pulse`,
    quote: `${returningTag}${opinionLine} I wore my ${fan.costumeProp} just for ${fav.name}. ${fan.catchphrase}`,
  };
}

import {
  BroadcastSegment,
  CrowdDisturbanceEvent,
  CrowdDisturbanceType,
  FactionId,
  FanEvent,
  FanEventType,
  KissCamOutcome,
  LivingCrowdConfig,
  PersistentFan,
} from '../../types/league';
import { FACTION_LIST, FACTIONS } from '../simulation/leagueData';
import { hashSeed } from '../simulation/prng';
import { pickContextualFan } from './persistentFans';

/**
 * Default Living Crowd Phase 2 configuration.
 * Cosmetic presentation only: NO psychological effects, NO crowd penalties,
 * and competitive suspension behind an explicitly disabled experimental flag.
 */
export const DEFAULT_LIVING_CROWD_CONFIG: LivingCrowdConfig = {
  enabled: true,
  psychologicalEffectsEnabled: false,
  crowdPenaltiesEnabled: false,
  experimentalCompetitiveSuspensionEnabled: false,
  minIntervalSec: 16,
};

export interface FanEventContext {
  segment: BroadcastSegment;
  matchClock: number;
  overtimeActive: boolean;
  aliveCounts: Record<FactionId, number>;
  recentEliminationAgeSec: number;
  refereeActive: boolean;
  crowdHype: number;
  leaderFaction: FactionId;
  fans?: PersistentFan[];
  matchId?: string;
}

const PROTEST_BANNERS: Record<FactionId, string[]> = {
  rock: [
    'STOP CHASING PAPER — LET SCISSORS WORK!',
    'PHALANX FOREVER · NO MORE PREMATURE WIPES!',
    'JUSTICE FOR THE NORTHERN SECTOR!',
  ],
  paper: [
    'FOLD FASTER! WE PAID FOR INDIRECT ASSISTS!',
    'PROTECT ROCK OR PACK YOUR CLIPBOARD!',
    'GEOMETRY OVER CHAOS!',
  ],
  scissors: [
    'UNLEASH THE BETRAYAL WINDOW!',
    'STOP HIDING BEHIND THE SHIELD — ATTACK!',
    'TWIN BLADES WANT OVERTIME GLORY!',
  ],
};

const CHANTS: Record<FactionId, string[]> = {
  rock: [
    '“HOLD THE NORTH! HOLD THE NORTH! SOLID AS GRANITE!”',
    '“ROCK WALL! ROCK WALL! CRUSH THE SHEARS!”',
  ],
  paper: [
    '“FOLD THE HEX! FOLD THE HEX! PAPER RUNS THE CHESSBOARD!”',
    '“SYNDICATE! SYNDICATE! WRAP ’EM UP!”',
  ],
  scissors: [
    '“SNIP! SNAP! SWEEP THE HEX!”',
    '“TWIN BLADES! TWIN BLADES! CUT THE LINES!”',
  ],
};

const STYLISED_OBJECTS = [
  'an oversized foam boulder',
  'a giant origami paper airplane',
  'a squeaky inflatable pair of scissors',
  'a flying foam finger',
  'a stray souvenir rally towel',
];

/**
 * Living Crowd Fan Cam, Kiss Cam & Stylised Crowd Disturbance Scheduler.
 *
 * Strictly cosmetic by default:
 * - Zero athlete psychological modifiers.
 * - Zero crowd penalties.
 * - Picture-in-picture during active play; yields immediately to decisive action.
 * - Rare crowd disturbances are stylised, comedic, and non-graphic; competitive
 *   suspension is gated behind `experimentalCompetitiveSuspensionEnabled` (default false).
 */
export class FanEventManager {
  private config: LivingCrowdConfig;
  private activeEvent: FanEvent | null = null;
  private activeDisturbance: CrowdDisturbanceEvent | null = null;
  private lastEventEndedAt = 0;
  private lastDisturbanceAt = 0;
  private eventSeq = 0;
  private disturbanceSeq = 0;
  private typeCursor = 0;

  private readonly rotation: FanEventType[] = [
    'fan_celebration',
    'kiss_cam',
    'funny_costumes',
    'stadium_wave',
    'coordinated_chant',
    'disappointed_supporters',
    'protest_banner',
    'premature_celebration',
    'fans_falling_asleep',
    'marriage_proposal',
    'tifo_display',
  ];

  constructor(config?: Partial<LivingCrowdConfig>) {
    this.config = {
      ...DEFAULT_LIVING_CROWD_CONFIG,
      ...config,
      // Hard guarantees: Phase 2 never enables psychological modifiers or crowd penalties
      psychologicalEffectsEnabled: false,
      crowdPenaltiesEnabled: false,
    };
  }

  public getConfig(): LivingCrowdConfig {
    return { ...this.config };
  }

  public setExperimentalSuspensionEnabled(enabled: boolean): void {
    this.config.experimentalCompetitiveSuspensionEnabled = enabled;
  }

  public getActiveEvent(): FanEvent | null {
    return this.activeEvent ? { ...this.activeEvent } : null;
  }

  public getActiveDisturbance(): CrowdDisturbanceEvent | null {
    return this.activeDisturbance ? { ...this.activeDisturbance } : null;
  }

  public clear(): void {
    this.activeEvent = null;
    this.activeDisturbance = null;
  }

  /**
   * Explicitly triggers a specific fan event (used by FROM THE STANDS feature segments).
   */
  public triggerFeatureEvent(
    nowMs: number,
    ctx: FanEventContext,
    forcedType?: FanEventType,
  ): FanEvent {
    const type = forcedType ?? this.rotation[this.typeCursor % this.rotation.length];
    this.typeCursor += 1;
    const ev = this.buildFanEvent(type, nowMs, ctx, false);
    this.activeEvent = ev;
    return ev;
  }

  public tick(
    nowMs: number,
    ctx: FanEventContext,
  ): {
    fanEvent: FanEvent | null;
    disturbance: CrowdDisturbanceEvent | null;
    newFanIncident: { fanId: string; fanName: string; eventType: string; summary: string } | null;
  } {
    if (!this.config.enabled) {
      this.activeEvent = null;
      this.activeDisturbance = null;
      return { fanEvent: null, disturbance: null, newFanIncident: null };
    }

    const totalAlive =
      ctx.aliveCounts.rock + ctx.aliveCounts.paper + ctx.aliveCounts.scissors;
    const minFactionAlive = Math.min(
      ctx.aliveCounts.rock,
      ctx.aliveCounts.paper,
      ctx.aliveCounts.scissors,
    );

    // Yield immediately to decisive competitive action so overlays NEVER obscure key plays
    const decisiveAction =
      ctx.segment === 'live_match' &&
      (ctx.overtimeActive ||
        ctx.refereeActive ||
        ctx.recentEliminationAgeSec < 2.2 ||
        totalAlive <= 10 ||
        (minFactionAlive > 0 && minFactionAlive <= 2));

    if (decisiveAction) {
      if (this.activeEvent) {
        this.activeEvent = null;
        this.lastEventEndedAt = nowMs;
      }
      // Keep active disturbance only if experimental suspension is active; otherwise yield cleanly
      if (this.activeDisturbance && !this.activeDisturbance.competitiveSuspensionActive) {
        this.activeDisturbance = null;
      }
      return {
        fanEvent: null,
        disturbance: this.activeDisturbance ? { ...this.activeDisturbance } : null,
        newFanIncident: null,
      };
    }

    // Expire finished fan event
    if (this.activeEvent) {
      const elapsedSec = (nowMs - this.activeEvent.startedAt) / 1000;
      if (elapsedSec >= this.activeEvent.durationSec) {
        this.activeEvent = null;
        this.lastEventEndedAt = nowMs;
      }
    }

    // Expire finished crowd disturbance
    if (this.activeDisturbance) {
      const elapsedSec = (nowMs - this.activeDisturbance.startedAt) / 1000;
      if (elapsedSec >= this.activeDisturbance.durationSec) {
        this.activeDisturbance = null;
      }
    }

    if (this.activeEvent || this.activeDisturbance) {
      return {
        fanEvent: this.activeEvent ? { ...this.activeEvent } : null,
        disturbance: this.activeDisturbance ? { ...this.activeDisturbance } : null,
        newFanIncident: null,
      };
    }

    const eligibleSegment =
      ctx.segment === 'pre_match_analysis' ||
      ctx.segment === 'team_introductions' ||
      ctx.segment === 'from_the_stands_feature' ||
      ctx.segment === 'live_match' ||
      ctx.segment === 'match_highlights' ||
      ctx.segment === 'next_fixture_preview';

    if (!eligibleSegment) {
      return { fanEvent: null, disturbance: null, newFanIncident: null };
    }

    if (
      ctx.segment === 'live_match' &&
      (ctx.matchClock < 5.5 || ctx.matchClock > 38.0)
    ) {
      return { fanEvent: null, disturbance: null, newFanIncident: null };
    }

    const cooldownSec = (nowMs - this.lastEventEndedAt) / 1000;
    if (this.lastEventEndedAt > 0 && cooldownSec < this.config.minIntervalSec) {
      return { fanEvent: null, disturbance: null, newFanIncident: null };
    }

    let newFanIncident: {
      fanId: string;
      fanName: string;
      eventType: string;
      summary: string;
    } | null = null;

    // Rare contextual stylised Crowd Disturbance (~12% roll after 65s cooldown)
    const distCooldownSec = (nowMs - this.lastDisturbanceAt) / 1000;
    const distRoll = hashSeed(Math.floor(nowMs / 1000), this.eventSeq, 'dist_roll') % 100;
    if (
      (ctx.segment === 'live_match' || ctx.segment === 'from_the_stands_feature') &&
      (this.lastDisturbanceAt === 0 ? ctx.matchClock > 14 : distCooldownSec >= 65) &&
      distRoll < 12
    ) {
      const disturbance = this.buildCrowdDisturbance(nowMs, ctx);
      this.activeDisturbance = disturbance;
      this.lastDisturbanceAt = nowMs;
      this.lastEventEndedAt = nowMs;
      if (disturbance.involvedFanIds[0] && disturbance.involvedFanNames[0]) {
        newFanIncident = {
          fanId: disturbance.involvedFanIds[0],
          fanName: disturbance.involvedFanNames[0],
          eventType: disturbance.type,
          summary: disturbance.title,
        };
      }
      return {
        fanEvent: null,
        disturbance: { ...disturbance },
        newFanIncident,
      };
    }

    // Standard expanded Fan Cam / Kiss Cam event
    const nextType = this.pickContextualType(ctx);
    const ev = this.buildFanEvent(nextType, nowMs, ctx, ctx.segment === 'live_match');
    this.activeEvent = ev;
    if (ev.featuredFanIds?.[0] && ev.featuredFanNames?.[0]) {
      newFanIncident = {
        fanId: ev.featuredFanIds[0],
        fanName: ev.featuredFanNames[0],
        eventType: ev.type,
        summary: ev.title,
      };
    }

    return {
      fanEvent: { ...ev },
      disturbance: null,
      newFanIncident,
    };
  }

  private pickContextualType(ctx: FanEventContext): FanEventType {
    const base = this.rotation[this.typeCursor % this.rotation.length];
    this.typeCursor += 1;

    if (ctx.segment === 'live_match' && ctx.recentEliminationAgeSec > 10 && ctx.crowdHype < 45) {
      return 'fans_falling_asleep';
    }
    if (ctx.segment === 'live_match' && ctx.crowdHype >= 75) {
      return base === 'fans_falling_asleep' ? 'fan_celebration' : base;
    }
    return base;
  }

  private buildFanEvent(
    type: FanEventType,
    nowMs: number,
    ctx: FanEventContext,
    pictureInPicture: boolean,
  ): FanEvent {
    this.eventSeq += 1;
    const seed = this.eventSeq * 131 + Math.floor(ctx.matchClock * 10);
    const faction: FactionId =
      FACTION_LIST[hashSeed(seed, 'fe_fac') % FACTION_LIST.length] ?? ctx.leaderFaction;
    const fans = ctx.fans ?? [];
    const primaryFan =
      fans.length > 0 ? pickContextualFan(fans, seed, faction) : null;
    if (primaryFan) {
      primaryFan.broadcastAppearances += 1;
    }
    const partnerFan =
      primaryFan && fans.length > 0
        ? fans.find((f) => f.id === primaryFan.relationship.otherFanId) ?? null
        : null;

    const fanName = primaryFan?.name ?? `${FACTIONS[faction].name} Supporter`;
    const section = primaryFan?.section ?? `${FACTIONS[faction].name} Lower Bowl`;
    const prop = primaryFan?.costumeProp ?? 'Team Foam Finger';
    const featuredFanIds = primaryFan
      ? partnerFan && (type === 'kiss_cam' || type === 'marriage_proposal')
        ? [primaryFan.id, partnerFan.id]
        : [primaryFan.id]
      : [];
    const featuredFanNames = primaryFan
      ? partnerFan && (type === 'kiss_cam' || type === 'marriage_proposal')
        ? [primaryFan.name, partnerFan.name]
        : [primaryFan.name]
      : [];

    switch (type) {
      case 'kiss_cam': {
        const rel = primaryFan?.relationship.relation ?? 'best_friend';
        const partnerName = partnerFan?.name ?? 'Seated Neighbor';
        let outcome: KissCamOutcome;
        let subtitle: string;
        if (rel === 'section_rival') {
          outcome = 'declined_rival';
          subtitle = `${fanName} & ${partnerName} (cross-faction rivals!) cross arms and emphatically DECLINE the Kiss Cam — the arena erupts in laughter!`;
        } else if (rel === 'sibling' || hashSeed(seed, 'kiss_dec') % 100 < 38) {
          outcome = 'declined_awkward';
          subtitle = `${fanName} holds up a giant "${rel === 'sibling' ? 'WE ARE SIBLINGS!' : 'JUST FRIENDS!'}" sign to decline the Kiss Cam while ${partnerName} hides behind a ${prop}.`;
        } else if (rel === 'best_friend') {
          outcome = 'high_five';
          subtitle = `${fanName} & ${partnerName} decline the smooch and lock in a thunderous double high-five in ${section}!`;
        } else {
          outcome = 'kiss';
          subtitle = `${fanName} & ${partnerName} share a crowd-pleasing Kiss Cam moment from ${section} to loud cheers!`;
        }
        return {
          id: `fan_ev_${this.eventSeq}_${nowMs}`,
          type,
          faction,
          title: `THE TESSERACT KISS CAM · ${outcome === 'kiss' ? 'SWEET!' : 'DECLINED!'}`,
          subtitle,
          badgeText: outcome === 'kiss' ? 'KISS CAM ♥' : 'KISS CAM · DECLINED',
          section,
          featuredFanIds,
          featuredFanNames,
          kissCamOutcome: outcome,
          pictureInPicture,
          startedAt: nowMs,
          durationSec: 7.5,
          cosmeticOnly: true,
        };
      }

      case 'marriage_proposal': {
        const partnerName = partnerFan?.name ?? 'Longtime Partner';
        return {
          id: `fan_ev_${this.eventSeq}_${nowMs}`,
          type,
          faction,
          title: `JUMBOTRON MARRIAGE PROPOSAL · ${section.toUpperCase()}`,
          subtitle: `${fanName} drops to one knee with a hexagonal ring box for ${partnerName} — the entire ${FACTIONS[faction].name} section cheers "YES!"`,
          badgeText: 'PROPOSAL CAM',
          section,
          featuredFanIds,
          featuredFanNames,
          pictureInPicture,
          startedAt: nowMs,
          durationSec: 8.0,
          cosmeticOnly: true,
        };
      }

      case 'funny_costumes':
        return {
          id: `fan_ev_${this.eventSeq}_${nowMs}`,
          type,
          faction,
          title: `COSTUME SPOTLIGHT · ${fanName.toUpperCase()}`,
          subtitle: `${fanName} steals the camera in ${section} rocking a full ${prop} and leading cheers for ${primaryFan?.favouriteAthleteName ?? FACTIONS[faction].teamName}.`,
          badgeText: 'FAN COSTUME CAM',
          section,
          featuredFanIds,
          featuredFanNames,
          pictureInPicture,
          startedAt: nowMs,
          durationSec: 6.5,
          cosmeticOnly: true,
        };

      case 'fan_celebration':
        return {
          id: `fan_ev_${this.eventSeq}_${nowMs}`,
          type,
          faction,
          title: `${FACTIONS[faction].name.toUpperCase()} SECTION ERUPTION`,
          subtitle: `${fanName} leaps out of seat ${section} waving a ${prop}: "${primaryFan?.catchphrase ?? 'Let’s go!'}"`,
          badgeText: 'FAN CELEBRATION',
          section,
          featuredFanIds,
          featuredFanNames,
          pictureInPicture,
          startedAt: nowMs,
          durationSec: 6.0,
          cosmeticOnly: true,
        };

      case 'disappointed_supporters':
        return {
          id: `fan_ev_${this.eventSeq}_${nowMs}`,
          type,
          faction,
          title: `HEADS IN HANDS · ${section.toUpperCase()}`,
          subtitle: `${fanName} stares at the tactical board in disbelief as ${FACTIONS[faction].teamName} surrender ground in the hex.`,
          badgeText: 'REACTION CAM',
          section,
          featuredFanIds,
          featuredFanNames,
          pictureInPicture,
          startedAt: nowMs,
          durationSec: 6.0,
          cosmeticOnly: true,
        };

      case 'stadium_wave':
        return {
          id: `fan_ev_${this.eventSeq}_${nowMs}`,
          type,
          faction: null,
          title: '360° TESSERACT STADIUM WAVE',
          subtitle: `Starting in ${section} with ${fanName}, a full six-sided Mexican wave ripples around all three faction tiers!`,
          badgeText: 'STADIUM WAVE',
          section,
          featuredFanIds,
          featuredFanNames,
          pictureInPicture,
          startedAt: nowMs,
          durationSec: 7.0,
          cosmeticOnly: true,
        };

      case 'protest_banner':
      case 'crowd_protest': {
        const banners = PROTEST_BANNERS[faction];
        const banner = banners[hashSeed(seed, 'banner') % banners.length];
        return {
          id: `fan_ev_${this.eventSeq}_${nowMs}`,
          type: 'protest_banner',
          faction,
          title: `SUPPORTER BANNER · ${section.toUpperCase()}`,
          subtitle: `${fanName} unfurls a cardboard sign: "${banner}" (Cosmetic crowd expression — zero competitive penalties.)`,
          badgeText: 'PROTEST BANNER',
          section,
          featuredFanIds,
          featuredFanNames,
          pictureInPicture,
          startedAt: nowMs,
          durationSec: 7.0,
          cosmeticOnly: true,
        };
      }

      case 'coordinated_chant': {
        const chants = CHANTS[faction];
        const chant = chants[hashSeed(seed, 'chant') % chants.length];
        return {
          id: `fan_ev_${this.eventSeq}_${nowMs}`,
          type,
          faction,
          title: `${FACTIONS[faction].teamName.toUpperCase()} COORDINATED CHANT`,
          subtitle: `${section} echoes in unison led by ${fanName}: ${chant}`,
          badgeText: 'STADIUM CHANT',
          section,
          featuredFanIds,
          featuredFanNames,
          pictureInPicture,
          startedAt: nowMs,
          durationSec: 6.5,
          cosmeticOnly: true,
        };
      }

      case 'fans_falling_asleep':
        return {
          id: `fan_ev_${this.eventSeq}_${nowMs}`,
          type,
          faction,
          title: `NAP CAM · ${fanName.toUpperCase()} CAUGHT SNOOZING`,
          subtitle: `During a tense tactical standoff, ${fanName} dozes off in ${section} until neighbors tap their ${prop} to wake them up!`,
          badgeText: 'SLEEPY FAN CAM',
          section,
          featuredFanIds,
          featuredFanNames,
          pictureInPicture,
          startedAt: nowMs,
          durationSec: 6.5,
          cosmeticOnly: true,
        };

      case 'premature_celebration':
        return {
          id: `fan_ev_${this.eventSeq}_${nowMs}`,
          type,
          faction,
          title: `PREMATURE CELEBRATION · ${fanName.toUpperCase()}`,
          subtitle: `${fanName} pops confetti in ${section} thinking ${FACTIONS[faction].name} won — only to realise all three factions are still live on the pitch!`,
          badgeText: 'TOO SOON!',
          section,
          featuredFanIds,
          featuredFanNames,
          pictureInPicture,
          startedAt: nowMs,
          durationSec: 6.5,
          cosmeticOnly: true,
        };

      case 'tifo_display':
      default:
        return {
          id: `fan_ev_${this.eventSeq}_${nowMs}`,
          type: 'tifo_display',
          faction,
          title: `${FACTIONS[faction].teamName.toUpperCase()} GIANT TIFO UNFURL`,
          subtitle: `Supporters across ${section} raise a towering crest banner organised by ${fanName}.`,
          badgeText: 'TIFO DISPLAY',
          section,
          featuredFanIds,
          featuredFanNames,
          pictureInPicture,
          startedAt: nowMs,
          durationSec: 8.0,
          cosmeticOnly: true,
        };
    }
  }

  private buildCrowdDisturbance(
    nowMs: number,
    ctx: FanEventContext,
  ): CrowdDisturbanceEvent {
    this.disturbanceSeq += 1;
    const seed = this.disturbanceSeq * 509 + Math.floor(nowMs / 1000);
    const types: CrowdDisturbanceType[] = [
      'supporter_argument',
      'localised_disturbance',
      'pitch_invasion',
      'objects_thrown',
      'security_intervention',
    ];
    const type = types[hashSeed(seed, 'dist_type') % types.length];
    const faction = FACTION_LIST[hashSeed(seed, 'dist_fac') % 3];
    const fans = ctx.fans ?? [];
    const culprit = fans.length > 0 ? pickContextualFan(fans, seed, faction) : null;
    const rival =
      culprit && fans.length > 0
        ? fans.find((f) => f.id === culprit.relationship.otherFanId) ?? null
        : null;
    const nameA = culprit?.name ?? 'Rowdy Supporter';
    const nameB = rival?.name ?? 'Neighboring Fan';
    const section = culprit?.section ?? `${FACTIONS[faction].name} Concourse`;
    const propObj = STYLISED_OBJECTS[hashSeed(seed, 'dist_obj') % STYLISED_OBJECTS.length];

    // Competitive suspension is strictly separated behind the disabled experimental flag
    const canSuspend =
      this.config.experimentalCompetitiveSuspensionEnabled &&
      (type === 'pitch_invasion' || type === 'objects_thrown');

    const titles: Record<CrowdDisturbanceType, { title: string; detail: string }> = {
      supporter_argument: {
        title: `COMEDIC AISLE DEBATE · ${section.toUpperCase()}`,
        detail: `${nameA} and ${nameB} are furiously waving foam fingers over whether Living Shield counts as real offense. Stewards hand them complimentary popcorn.`,
      },
      localised_disturbance: {
        title: `CONCOURSE COMMOTION · ${section.toUpperCase()}`,
        detail: `A towering stack of souvenir cups toppled in ${section} while ${nameA} tried to re-enact a Sandwich flank in the aisle.`,
      },
      pitch_invasion: {
        title: `STYLISED STREAKER IN ${culprit?.costumeProp.toUpperCase() ?? 'FOAM COSTUME'}!`,
        detail: `${nameA} hopped the advertising board wearing a ${culprit?.costumeProp ?? 'giant foam hat'} to do a cartwheel before jogging politely toward security!`,
      },
      objects_thrown: {
        title: `ROGUE SOUVENIR ON THE TOUCHLINE`,
        detail: `Someone in ${section} sailed ${propObj} onto the outer apron — a stadium ball-bot swiftly scoops it out of play.`,
      },
      security_intervention: {
        title: `STADIUM SECURITY ESCORT · ${section.toUpperCase()}`,
        detail: `Chief Barnaby Briggs's stewards briskly escort ${nameA} (still clutching a foam megaphone) back to the concourse to polite applause.`,
      },
    };

    const copy = titles[type];

    return {
      id: `dist_${this.disturbanceSeq}_${nowMs}`,
      type,
      faction,
      section,
      title: copy.title,
      detail: copy.detail,
      involvedFanIds: culprit ? [culprit.id] : [],
      involvedFanNames: culprit ? [culprit.name] : [],
      startedAt: nowMs,
      durationSec: 7.5,
      cosmeticOnly: !canSuspend,
      competitiveSuspensionActive: canSuspend,
    };
  }
}

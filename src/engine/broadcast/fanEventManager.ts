import {
  BroadcastSegment,
  FactionId,
  FanEvent,
  FanEventType,
  LivingCrowdConfig,
} from '../../types/league';
import { FACTION_LIST, FACTIONS } from '../simulation/leagueData';

/**
 * Default Living Crowd foundation configuration.
 * Explicitly cosmetic-only: NO psychological effects and NO crowd penalties.
 */
export const DEFAULT_LIVING_CROWD_CONFIG: LivingCrowdConfig = {
  enabled: true,
  psychologicalEffectsEnabled: false,
  crowdPenaltiesEnabled: false,
  minIntervalSec: 18,
};

interface FanEventContext {
  segment: BroadcastSegment;
  matchClock: number;
  overtimeActive: boolean;
  aliveCounts: Record<FactionId, number>;
  recentEliminationAgeSec: number;
  refereeActive: boolean;
  crowdHype: number;
  leaderFaction: FactionId;
}

const FAN_NAMES: Record<FactionId, string[]> = {
  rock: ['Granite Greg', 'Boulders Betsy', 'Slate Sam', 'Obsidian Omar', 'Basalt Bea'],
  paper: ['Origami Owen', 'Vellum Vera', 'Parchment Pat', 'Folio Fiona', 'Scroll Sid'],
  scissors: ['Shears Sheila', 'Cobalt Carl', 'Blade Benny', 'Razor Rita', 'Edge Eddie'],
};

const INTERVIEW_QUOTES: Record<FactionId, string[]> = {
  rock: [
    '“Hold the northern wall! Once Paper slips into Scissors, Granite City takes over!”',
    '“We drove four hours to the Hex Arena — trust Coach Torvald’s living-shield counter!”',
    '“Nobody breaks the Rock Brigade in overtime. Watch the flanks!”',
  ],
  paper: [
    '“Fold the field! Paper’s wing positioning is pure chess tonight!”',
    '“Keep Rock alive just long enough to trim Scissors, then wrap the whole hexagon!”',
    '“The Ivory Fold section has been chanting since pre-match — this is our week!”',
  ],
  scissors: [
    '“Precision over panic! Cut Paper clean and kite Granite to the overtime ring!”',
    '“Look at that bait runner drawing Rock straight into the Paper cluster — textbook!”',
    '“Steel Cutters travel loud! Best tactical squad in the Eternal League!”',
  ],
};

const CHANTS: Record<FactionId, { title: string; subtitle: string }> = {
  rock: {
    title: 'COORDINATED CHANT · NORTH WALL',
    subtitle: '“STAND FIRM! HOLD STONE!” reverberates across the northern granite terrace.',
  },
  paper: {
    title: 'COORDINATED CHANT · SOUTHEAST DECK',
    subtitle: '“FOLD THE RING! WRAP THE PITCH!” rolls rhythmically across the Paper stands.',
  },
  scissors: {
    title: 'COORDINATED CHANT · SOUTHWEST TIER',
    subtitle: '“SHARP! FAST! CUT TO LAST!” echoes from the cobalt Scissors supporters.',
  },
};

const TIFO_BANNERS: Record<FactionId, { title: string; subtitle: string; badge: string }> = {
  rock: {
    title: 'STADIUM TIFO · MONOLITH RISING',
    subtitle: 'Northern supporters unfurl a giant crimson-and-granite hexagonal fortress banner.',
    badge: 'NORTH TIFO',
  },
  paper: {
    title: 'STADIUM TIFO · THE GRAND FOLD',
    subtitle: 'Southeastern stands raise thousands of luminous white cards forming an origami crest.',
    badge: 'EAST TIFO',
  },
  scissors: {
    title: 'STADIUM TIFO · TWIN BLADES ETERNAL',
    subtitle: 'Southwestern tiers reveal a sweeping metallic-cyan crossed-shears choreography.',
    badge: 'WEST TIFO',
  },
};

const PROTEST_LINES = [
  'Supporters wave oversized foam whistles demanding louder engagement across midfield!',
  'Upper-deck banners read “PLAY BOLD — NO STALLING IN THE HEX!” during a tactical lull.',
  'Neutral fans hold up cardboard stopwatches calling for a bold flank!',
];

/**
 * Extensible, strictly cosmetic Living Crowd event director.
 *
 * Guarantees:
 * - Zero interaction with BattleSimulation or its seeded PRNG.
 * - Zero stat/morale/penalty effects on athletes or coaches.
 * - Automatically yields to decisive sporting action (overtime, final duel,
 *   active referee intervention, or intense elimination bursts).
 */
export class FanEventManager {
  private config: LivingCrowdConfig;
  private activeEvent: FanEvent | null = null;
  private lastEventEndedAtMs = 0;
  private counter = 0;
  private rotationCursor = 0;

  constructor(config: Partial<LivingCrowdConfig> = {}) {
    this.config = {
      ...DEFAULT_LIVING_CROWD_CONFIG,
      ...config,
      // Explicitly locked false per foundation charter
      psychologicalEffectsEnabled: false,
      crowdPenaltiesEnabled: false,
    };
  }

  public getConfig(): LivingCrowdConfig {
    return { ...this.config };
  }

  public getActiveEvent(): FanEvent | null {
    return this.activeEvent ? { ...this.activeEvent } : null;
  }

  public clear(): void {
    this.activeEvent = null;
  }

  /**
   * Decisive sporting action guard: fan events never interrupt overtime,
   * 2-faction endgames, active referee calls, or fresh eliminations.
   */
  public isSportingActionDecisive(ctx: FanEventContext): boolean {
    if (ctx.overtimeActive) return true;
    if (ctx.refereeActive) return true;
    const aliveFactions = FACTION_LIST.filter((f) => ctx.aliveCounts[f] > 0).length;
    if (ctx.segment === 'live_match' && aliveFactions <= 2) return true;
    if (ctx.segment === 'live_match' && ctx.recentEliminationAgeSec < 2.4) return true;
    return false;
  }

  public tick(nowMs: number, ctx: FanEventContext): FanEvent | null {
    if (!this.config.enabled) {
      this.activeEvent = null;
      return null;
    }

    // Expire finished event or immediately yield to decisive action
    if (this.activeEvent) {
      const elapsedSec = (nowMs - this.activeEvent.startedAt) / 1000;
      const shouldYield =
        ctx.segment === 'live_match' && this.isSportingActionDecisive(ctx);
      if (elapsedSec >= this.activeEvent.durationSec || shouldYield) {
        this.activeEvent = null;
        this.lastEventEndedAtMs = nowMs;
      }
      return this.getActiveEvent();
    }

    // Eligible segments for cosmetic fan moments
    const eligibleSegment =
      ctx.segment === 'pre_match_analysis' ||
      ctx.segment === 'team_introductions' ||
      ctx.segment === 'live_match' ||
      ctx.segment === 'post_match_discussion' ||
      ctx.segment === 'next_fixture_preview';

    if (!eligibleSegment) return null;
    if (ctx.segment === 'live_match') {
      if (ctx.matchClock < 6.5 || this.isSportingActionDecisive(ctx)) {
        return null;
      }
    }

    const cooldownMs = this.config.minIntervalSec * 1000;
    if (this.lastEventEndedAtMs > 0 && nowMs - this.lastEventEndedAtMs < cooldownMs) {
      return null;
    }

    // Pick contextually appropriate cosmetic fan event
    const eventType = this.selectEventType(ctx);
    this.activeEvent = this.createEvent(eventType, nowMs, ctx);
    return this.getActiveEvent();
  }

  private selectEventType(ctx: FanEventContext): FanEventType {
    if (ctx.segment === 'team_introductions') {
      return 'tifo_display';
    }
    if (ctx.segment === 'pre_match_analysis' || ctx.segment === 'next_fixture_preview') {
      const prePool: FanEventType[] = ['live_fan_interview', 'tifo_display', 'kiss_cam'];
      const chosen = prePool[this.rotationCursor % prePool.length];
      this.rotationCursor += 1;
      return chosen;
    }
    if (ctx.segment === 'post_match_discussion') {
      const postPool: FanEventType[] = ['fan_reaction_closeup', 'live_fan_interview', 'coordinated_chant'];
      const chosen = postPool[this.rotationCursor % postPool.length];
      this.rotationCursor += 1;
      return chosen;
    }

    // During calm mid-match moments
    if (ctx.recentEliminationAgeSec > 10 && ctx.matchClock > 14) {
      this.rotationCursor += 1;
      return 'crowd_protest';
    }
    const livePool: FanEventType[] = [
      'coordinated_chant',
      'fan_reaction_closeup',
      'kiss_cam',
      'tifo_display',
    ];
    const chosen = livePool[this.rotationCursor % livePool.length];
    this.rotationCursor += 1;
    return chosen;
  }

  private createEvent(
    type: FanEventType,
    nowMs: number,
    ctx: FanEventContext,
  ): FanEvent {
    this.counter += 1;
    const faction: FactionId =
      type === 'crowd_protest'
        ? 'rock'
        : FACTION_LIST[(this.counter + (ctx.leaderFaction === 'paper' ? 1 : ctx.leaderFaction === 'scissors' ? 2 : 0)) % 3];
    const names = FAN_NAMES[faction];
    const fanA = names[this.counter % names.length];
    const otherFaction = FACTION_LIST[(FACTION_LIST.indexOf(faction) + 1) % 3];
    const fanB = FAN_NAMES[otherFaction][(this.counter + 2) % FAN_NAMES[otherFaction].length];

    const id = `fan_${this.counter}_${type}`;

    switch (type) {
      case 'tifo_display': {
        const tifo = TIFO_BANNERS[faction];
        return {
          id,
          type,
          title: tifo.title,
          subtitle: tifo.subtitle,
          faction,
          startedAt: nowMs,
          durationSec: 5.5,
          badgeText: tifo.badge,
          cosmeticOnly: true,
        };
      }
      case 'coordinated_chant': {
        const chant = CHANTS[faction];
        return {
          id,
          type,
          title: chant.title,
          subtitle: chant.subtitle,
          faction,
          startedAt: nowMs,
          durationSec: 5.0,
          badgeText: 'LIVING CROWD',
          cosmeticOnly: true,
        };
      }
      case 'live_fan_interview': {
        const quotes = INTERVIEW_QUOTES[faction];
        const quote = quotes[this.counter % quotes.length];
        return {
          id,
          type,
          title: `CONCOURSE CAM · ${fanA.toUpperCase()} (${FACTIONS[faction].name.toUpperCase()})`,
          subtitle: quote,
          faction,
          startedAt: nowMs,
          durationSec: 6.0,
          badgeText: 'FAN MIC',
          cosmeticOnly: true,
        };
      }
      case 'kiss_cam': {
        return {
          id,
          type,
          title: 'HEX ARENA KISS CAM · SECTION 114',
          subtitle: `${fanA} (${FACTIONS[faction].name}) & ${fanB} (${FACTIONS[otherFaction].name}) caught smiling across rival faction lines!`,
          faction: null,
          startedAt: nowMs,
          durationSec: 5.0,
          badgeText: 'KISS CAM',
          cosmeticOnly: true,
        };
      }
      case 'crowd_protest': {
        return {
          id,
          type,
          title: 'CROWD REACTION · UPPER DECK',
          subtitle: PROTEST_LINES[this.counter % PROTEST_LINES.length],
          faction: null,
          startedAt: nowMs,
          durationSec: 4.8,
          badgeText: 'CROWD CAM',
          cosmeticOnly: true,
        };
      }
      case 'fan_reaction_closeup':
      default: {
        return {
          id,
          type: 'fan_reaction_closeup',
          title: `CROWD CLOSE-UP · ${FACTIONS[faction].teamName.toUpperCase()} SUPPORTERS`,
          subtitle: `${fanA} leads the front-row rally as crowd energy hits ${Math.round(ctx.crowdHype)}%.`,
          faction,
          startedAt: nowMs,
          durationSec: 4.6,
          badgeText: 'FAN CAM',
          cosmeticOnly: true,
        };
      }
    }
  }
}

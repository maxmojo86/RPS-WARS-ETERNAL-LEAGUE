import {
  CommentaryLine,
  CommentatorId,
  EliminationEvent,
  FactionId,
  MatchArchiveRecord,
  SocialPost,
} from '../../types/league';
import { TACTIC_PROFILES } from '../simulation/coachAI';
import { FACTION_LIST, FACTIONS } from '../simulation/leagueData';
import {
  COMMENTATORS,
  CommentaryContext,
  ICommentaryProvider,
} from './types';

let lineUid = 0;
let postUid = 0;

function pick<T>(arr: T[]): T {
  return arr[Math.floor(Math.random() * arr.length)];
}

function makeLine(
  speaker: CommentatorId,
  text: string,
  priority: CommentaryLine['priority'],
  historicalTag?: string,
): CommentaryLine {
  lineUid += 1;
  const meta = COMMENTATORS[speaker];
  return {
    id: `cl_${Date.now()}_${lineUid}`,
    speaker,
    speakerName: meta.name,
    speakerRole: meta.role,
    text,
    priority,
    historicalTag,
    timestamp: Date.now(),
  };
}

const FAN_PROFILES: Array<{
  handle: string;
  displayName: string;
  affinity: FactionId | 'neutral';
}> = [
  { handle: '@granite_ultras', displayName: 'Granite Ultras', affinity: 'rock' },
  { handle: '@basalt_bruiser', displayName: 'Devon Stone', affinity: 'rock' },
  { handle: '@quarry_section4', displayName: 'Section 4 Rockers', affinity: 'rock' },
  { handle: '@origami_tactics', displayName: 'Fold & Conquer', affinity: 'paper' },
  { handle: '@vellum_vault', displayName: 'Maya Lin', affinity: 'paper' },
  { handle: '@syndicate_watch', displayName: 'Syndicate Watch', affinity: 'paper' },
  { handle: '@crimson_edge_tv', displayName: 'Shear Fanatics', affinity: 'scissors' },
  { handle: '@twinblade_99', displayName: 'Rico V.', affinity: 'scissors' },
  { handle: '@razor_curve', displayName: 'Hana K.', affinity: 'scissors' },
  { handle: '@eternal_stats', displayName: 'Eternal Metrics', affinity: 'neutral' },
  { handle: '@fantasy_shark', displayName: 'RPS Fantasy Wire', affinity: 'neutral' },
  { handle: '@pitchside_cam', displayName: 'Pitchside Insider', affinity: 'neutral' },
];

export class ProceduralCommentaryProvider implements ICommentaryProvider {
  public readonly providerName = 'ProceduralBroadcastEngine';

  private getLeader(ctx: CommentaryContext): FactionId {
    return [...FACTION_LIST].sort(
      (a, b) => ctx.standings[b].points - ctx.standings[a].points,
    )[0];
  }

  private getRivalryKey(aId: string, bId: string): string {
    return aId < bId ? `${aId}__${bId}` : `${bId}__${aId}`;
  }

  public generatePreMatchIntro(ctx: CommentaryContext): CommentaryLine[] {
    const leader = this.getLeader(ctx);
    const leaderStanding = ctx.standings[leader];
    const totalMatches = ctx.memory.totalMatchesCalled;

    const lines: CommentaryLine[] = [];

    if (totalMatches === 0) {
      lines.push(
        makeLine(
          'vance',
          `Welcome to the Eternal Colosseum! Season ${ctx.season}, Week ${ctx.week} gets underway right now — 33 athletes, three factions, one survivor.`,
          'high',
          'Season Premiere',
        ),
      );
      lines.push(
        makeLine(
          'mara',
          `Watch the opening chess match: ${ctx.coaches.rock.name} opens in ${TACTIC_PROFILES[ctx.coaches.rock.currentTactic].label}, while ${ctx.coaches.paper.name} spreads wide with ${TACTIC_PROFILES[ctx.coaches.paper.currentTactic].label}.`,
          'normal',
          'Coach Formations',
        ),
      );
    } else {
      const streakText =
        leaderStanding.winStreak >= 2
          ? `${FACTIONS[leader].teamName} ride a ${leaderStanding.winStreak}-match win streak into this fixture.`
          : `${FACTIONS[leader].teamName} sit atop the Season ${ctx.season} table with ${leaderStanding.points} points.`;

      lines.push(
        makeLine(
          'vance',
          `Live from the Eternal Colosseum for Season ${ctx.season}, Week ${ctx.week}, Match ${ctx.matchInWeek}! ${streakText}`,
          'high',
          `Match #${totalMatches + 1}`,
        ),
      );

      // Historical memory callout from Dr. Chen
      const adaptedCoach = FACTION_LIST.map((f) => ctx.coaches[f]).sort(
        (a, b) => b.adaptationCount - a.adaptationCount,
      )[0];
      const allTimeLeader = [...FACTION_LIST].sort(
        (a, b) => ctx.memory.factionAllTimeWins[b] - ctx.memory.factionAllTimeWins[a],
      )[0];
      const allTimeWins = ctx.memory.factionAllTimeWins[allTimeLeader];

      lines.push(
        makeLine(
          'mara',
          `Through ${totalMatches} archived matches, ${FACTIONS[allTimeLeader].name} holds ${allTimeWins} all-time victories. Notice ${adaptedCoach.name} adjusting into ${adaptedCoach.tacticLabel} today.`,
          'normal',
          `${totalMatches} Matches Archived`,
        ),
      );
    }

    return lines;
  }

  public generateEliminationCall(
    event: EliminationEvent,
    ctx: CommentaryContext,
  ): CommentaryLine {
    const killerFaction = FACTIONS[event.killerFaction];
    const victimFaction = FACTIONS[event.victimFaction];
    const killerProfile = ctx.athletes.find((a) => a.id === event.killerId);
    const careerElims = (killerProfile?.career.eliminations ?? 0) + event.killerMatchElims;

    // Check rivalry memory in IndexedDB
    const rKey = this.getRivalryKey(event.killerId, event.victimId);
    const rivalry = ctx.memory.rivalries[rKey];
    const priorScore = rivalry
      ? rivalry.athleteAId === event.killerId
        ? rivalry.aOverB
        : rivalry.bOverA
      : 0;

    // Faction wipeout call (urgent!)
    if (event.remainingCounts[event.victimFaction] === 0) {
      return makeLine(
        'vance',
        `TOTAL WIPEOUT! ${event.killerName} eliminates ${event.victimName} and ${victimFaction.teamName} are COMPLETELY OUT of the match! Down to two factions!`,
        'urgent',
        `${victimFaction.name} Eliminated`,
      );
    }

    // Rivalry historical memory callback
    if (priorScore >= 2) {
      return makeLine(
        'mara',
        `History repeats itself! ${event.killerName} takes down ${event.victimName} — that is career elimination number ${priorScore + 1} in their head-to-head rivalry!`,
        'high',
        `Rivalry ${priorScore + 1}–${rivalry ? (rivalry.athleteAId === event.killerId ? rivalry.bOverA : rivalry.aOverB) : 0}`,
      );
    }

    // Multi-kill rampage
    if (event.killerMatchElims >= 3) {
      return makeLine(
        'brix',
        `UNSTOPPABLE! ${event.killerName} bags elimination number ${event.killerMatchElims} in this match alone, bringing their career tally to ${careerElims}!`,
        'high',
        `${event.killerMatchElims} Match Elims`,
      );
    }

    // Clutch elimination
    if (event.wasClutch) {
      return makeLine(
        'brix',
        `Ice in the veins! ${event.killerName} delivers a clutch ${killerFaction.name} strike on ${event.victimName} under heavy pressure!`,
        'high',
        'Clutch Play',
      );
    }

    // Standard crisp play-by-play with action verbs tailored to RPS matchup
    const verbs: Record<FactionId, string[]> = {
      rock: ['shatters', 'crushes', 'steamrolls', 'smashes through'],
      paper: ['envelops', 'wraps up', 'blankets', 'shuts down'],
      scissors: ['slices past', 'severs', 'cuts down', 'shears through'],
    };
    const verb = pick(verbs[event.killerFaction]);

    const templates = [
      () =>
        makeLine(
          'vance',
          `${event.killerName} ${verb} ${event.victimName}! ${victimFaction.name} drops to ${event.remainingCounts[event.victimFaction]} remaining.`,
          'normal',
        ),
      () =>
        makeLine(
          'vance',
          `Clean intercept! ${event.killerName} (${killerFaction.shortCode}) ${verb} ${event.victimName} — ${careerElims} career eliminations and counting.`,
          'normal',
          `${careerElims} Career Elims`,
        ),
      () =>
        makeLine(
          'brix',
          `Boom! ${event.killerName} read that cut from ten meters away and ${verb} ${event.victimName}!`,
          'normal',
        ),
    ];

    return pick(templates)();
  }

  public generateMidMatchColor(
    clock: number,
    counts: Record<FactionId, number>,
    overtimeActive: boolean,
    ctx: CommentaryContext,
  ): CommentaryLine {
    if (overtimeActive) {
      return makeLine(
        'vance',
        `Overtime Collapse Ring is closing fast! Rock ${counts.rock}, Paper ${counts.paper}, Scissors ${counts.scissors} — nowhere left to hide!`,
        'high',
        'Overtime Ring',
      );
    }

    const sorted = [...FACTION_LIST].sort((a, b) => counts[b] - counts[a]);
    const top = sorted[0];
    const bottom = sorted[2];
    const topCoach = ctx.coaches[top];

    const options: Array<() => CommentaryLine> = [
      () =>
        makeLine(
          'mara',
          `${Math.round(clock)} seconds in and ${topCoach.name}'s ${topCoach.tacticLabel} has ${FACTIONS[top].name} leading with ${counts[top]} athletes on the pitch.`,
          'normal',
          'Tactical Check',
        ),
      () =>
        makeLine(
          'brix',
          `Watch the three-way tension here — ${FACTIONS[bottom].name} is down to ${counts[bottom]}, and if they fold too early, ${FACTIONS[FACTIONS[bottom].predator].name} is in big trouble!`,
          'normal',
          '3-Way Macro',
        ),
      () => {
        const recordHolder = ctx.memory.highestSingleMatchElims;
        if (recordHolder) {
          return makeLine(
            'mara',
            `For perspective, the single-match record stands at ${recordHolder.eliminations} eliminations by ${recordHolder.name} in Season ${recordHolder.season}.`,
            'low',
            'League Record',
          );
        }
        return makeLine(
          'vance',
          `Furious midfield pace: Rock ${counts.rock}, Paper ${counts.paper}, Scissors ${counts.scissors}. Every flank counts!`,
          'low',
        );
      },
    ];

    return pick(options)();
  }

  public generateVictoryCall(
    archive: MatchArchiveRecord,
    ctx: CommentaryContext,
  ): CommentaryLine {
    const winnerMeta = FACTIONS[archive.winner];
    const standing = ctx.standings[archive.winner];
    const streakNote =
      standing.winStreak >= 3
        ? ` That makes ${standing.winStreak} straight victories!`
        : '';

    return makeLine(
      'vance',
      `FINAL WHISTLE! ${winnerMeta.teamName} take Season ${archive.season} Week ${archive.week} in ${archive.durationSeconds} seconds! ${archive.mvp.name} earns MVP honors with ${archive.mvp.eliminations} eliminations!${streakNote}`,
      'urgent',
      `${winnerMeta.name} Wins`,
    );
  }

  public generatePostMatchPanel(
    archive: MatchArchiveRecord,
    ctx: CommentaryContext,
  ): CommentaryLine[] {
    const winnerMeta = FACTIONS[archive.winner];
    const runnerMeta = FACTIONS[archive.runnerUp];
    const thirdMeta = FACTIONS[archive.thirdPlace];
    const winCoach = ctx.coaches[archive.winner];
    const winStanding = ctx.standings[archive.winner];
    const allTimeWins = ctx.memory.factionAllTimeWins[archive.winner];
    const mvpProfile = ctx.athletes.find((a) => a.id === archive.mvp.athleteId);
    const mvpCareerElims = mvpProfile?.career.eliminations ?? archive.mvp.eliminations;
    const mvpMvps = mvpProfile?.career.mvps ?? 1;

    // Detect if this was an upset (winner had fewer points than another faction going in)
    const maxOtherPts = Math.max(
      ...FACTION_LIST.filter((f) => f !== archive.winner).map(
        (f) => ctx.standings[f].points,
      ),
    );
    const wasUpset = winStanding.points <= maxOtherPts && ctx.memory.totalMatchesCalled >= 3;

    const lines: CommentaryLine[] = [
      makeLine(
        'vance',
        `Welcome back to the ESN Analyst Desk! ${winnerMeta.teamName} stand victorious after ${archive.durationSeconds} seconds with ${archive.finalCounts[archive.winner]} survivors remaining. Mara, break down how they pulled it off.`,
        'high',
        'Post-Match Desk',
      ),
      makeLine(
        'mara',
        `Look at the numbers: ${winCoach.name} ran ${TACTIC_PROFILES[archive.tacticsUsed[archive.winner]].label} and finished with ${archive.eliminationsByFaction[archive.winner]} faction eliminations. ${archive.turningPoint}`,
        'normal',
        'Tactical Breakdown',
      ),
      makeLine(
        'brix',
        `I have to shout out our MVP, ${archive.mvp.name}! ${archive.mvp.eliminations} eliminations, ${archive.mvp.fantasyPoints} fantasy points — that puts ${archive.mvp.name} at ${mvpCareerElims} career eliminations and ${mvpMvps} MVP award${mvpMvps === 1 ? '' : 's'}!`,
        'normal',
        'MVP Spotlight',
      ),
      makeLine(
        'mara',
        wasUpset
          ? `Historically, this qualifies as a statement upset. That gives ${winnerMeta.name} ${allTimeWins} all-time wins and puts real pressure on ${runnerMeta.teamName} and ${thirdMeta.teamName} ahead of the next fixture.`
          : `In the Eternal League record books, ${winnerMeta.name} now hold ${allTimeWins} all-time victories and sit on ${winStanding.points} points in Season ${archive.season}. Expect ${ctx.coaches[archive.thirdPlace].name} to make major tactical adjustments next match.`,
        'normal',
        `All-Time Wins: ${allTimeWins}`,
      ),
      makeLine(
        'vance',
        `Fantasy managers with ${archive.mvp.name} on their roster are celebrating tonight. Don't go anywhere — the pitch crew is resetting for our next scheduled matchup!`,
        'normal',
        'Up Next',
      ),
    ];

    return lines;
  }

  public generateSocialBurst(
    trigger:
      | { type: 'pre_match' }
      | { type: 'elimination'; event: EliminationEvent }
      | { type: 'victory'; archive: MatchArchiveRecord },
    ctx: CommentaryContext,
  ): SocialPost[] {
    const posts: SocialPost[] = [];

    const createPost = (
      affinity: FactionId | 'neutral',
      text: string,
      tag: string,
      hypeBase: number,
    ) => {
      postUid += 1;
      const pool = FAN_PROFILES.filter((p) => p.affinity === affinity);
      const author = pick(pool.length > 0 ? pool : FAN_PROFILES);
      posts.push({
        id: `sp_${Date.now()}_${postUid}`,
        handle: author.handle,
        displayName: author.displayName,
        factionAffinity: author.affinity,
        text,
        likes: Math.floor(hypeBase + Math.random() * hypeBase * 2.4),
        reposts: Math.floor(hypeBase * 0.25 + Math.random() * hypeBase * 0.6),
        timestamp: Date.now(),
        tag,
      });
    };

    if (trigger.type === 'pre_match') {
      const f = pick(FACTION_LIST);
      createPost(
        f,
        `Coach ${ctx.coaches[f].name.replace('Coach ', '')} dialing up ${ctx.coaches[f].tacticLabel} for S${ctx.season} W${ctx.week}. Stadium energy is electric tonight!`,
        `#${FACTIONS[f].shortCode}Nation`,
        45,
      );
      createPost(
        'neutral',
        `Checked the IndexedDB career charts before kickoff — expecting huge fantasy points if overtime hits early.`,
        '#EternalLeague',
        32,
      );
    } else if (trigger.type === 'elimination') {
      const ev = trigger.event;
      const kMeta = FACTIONS[ev.killerFaction];
      const vMeta = FACTIONS[ev.victimFaction];

      if (ev.remainingCounts[ev.victimFaction] === 0) {
        createPost(
          ev.killerFaction,
          `${ev.killerName} JUST WIPED ${vMeta.name.toUpperCase()} OFF THE PITCH! Section roaring right now!`,
          '#Wipeout',
          240,
        );
        createPost(
          ev.victimFaction,
          `Zero ${vMeta.name} left... Coach needs a total formation rethink before the next fixture.`,
          `#${vMeta.shortCode}`,
          110,
        );
      } else if (ev.killerMatchElims >= 2 || ev.wasClutch) {
        createPost(
          ev.killerFaction,
          `${ev.killerName} is on fire (${ev.killerMatchElims} elims)! Best fantasy pick on my roster right now.`,
          `#${kMeta.shortCode}`,
          135,
        );
      } else if (Math.random() < 0.45) {
        createPost(
          'neutral',
          `${ev.killerName} takes out ${ev.victimName} at ${ev.time.toFixed(0)}s. Counts: RCK ${ev.remainingCounts.rock} / PAP ${ev.remainingCounts.paper} / SCI ${ev.remainingCounts.scissors}.`,
          '#LivePitch',
          55,
        );
      }
    } else if (trigger.type === 'victory') {
      const arc = trigger.archive;
      const wMeta = FACTIONS[arc.winner];
      const lMeta = FACTIONS[arc.thirdPlace];
      createPost(
        arc.winner,
        `${wMeta.teamName.toUpperCase()} TAKE THE CROWN! ${arc.mvp.name} with ${arc.mvp.eliminations} elims is pure Eternal League greatness!`,
        `#${wMeta.shortCode}Wins`,
        380,
      );
      createPost(
        arc.thirdPlace,
        `Tough finish for ${lMeta.teamName} in ${arc.durationSeconds}s. Trusting ${ctx.coaches[arc.thirdPlace].name} to adapt for next match.`,
        '#BounceBack',
        95,
      );
      createPost(
        'neutral',
        `Post-match desk heating up: ${arc.mvp.name} drops ${arc.mvp.fantasyPoints} fantasy pts in S${arc.season} W${arc.week}.`,
        '#RPSFantasy',
        180,
      );
    }

    return posts;
  }
}

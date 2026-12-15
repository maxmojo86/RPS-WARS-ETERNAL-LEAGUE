import {
  CommentaryLine,
  CommentatorId,
  EliminationEvent,
  FactionId,
  MatchArchiveRecord,
  SocialPost,
  StrategicEvent,
} from '../../types/league';
import { DOCTRINE_PROFILES, TACTIC_PROFILES } from '../simulation/coachAI';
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
          `Welcome to The Tesseract, the home of the Eternal League! Season ${ctx.season}, Week ${ctx.week} gets underway right now — 33 athletes, three factions, one survivor.`,
          'high',
          'Season Premiere',
        ),
      );
      lines.push(
        makeLine(
          'mara',
          `Watch the opening chess match: ${ctx.coaches.rock.name} pairs ${TACTIC_PROFILES[ctx.coaches.rock.currentTactic].label} with ${DOCTRINE_PROFILES[ctx.coaches.rock.currentDoctrine].label}, while ${ctx.coaches.paper.name} opens ${TACTIC_PROFILES[ctx.coaches.paper.currentTactic].label} + ${DOCTRINE_PROFILES[ctx.coaches.paper.currentDoctrine].label}.`,
          'normal',
          'Coach Doctrines',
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
          `Live from The Tesseract for Season ${ctx.season}, Week ${ctx.week}, Match ${ctx.matchInWeek}! ${streakText}`,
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
          `Through ${totalMatches} archived matches, ${FACTIONS[allTimeLeader].name} holds ${allTimeWins} all-time victories. Watch ${adaptedCoach.name} pairing ${adaptedCoach.tacticLabel} with ${adaptedCoach.doctrineLabel} today.`,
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

  public generateStrategicCall(
    event: StrategicEvent,
    ctx: CommentaryContext,
  ): CommentaryLine | null {
    const fMeta = FACTIONS[event.faction];
    const preyMeta = FACTIONS[fMeta.prey];
    const predMeta = FACTIONS[fMeta.predator];
    const coach = ctx.coaches[event.faction];
    const fromLabel = event.fromDoctrine
      ? DOCTRINE_PROFILES[event.fromDoctrine].label
      : coach.doctrineLabel;
    const toLabel = event.toDoctrine
      ? DOCTRINE_PROFILES[event.toDoctrine].label
      : coach.doctrineLabel;

    switch (event.type) {
      case 'prey_restraint': {
        const lines = [
          () =>
            makeLine(
              'vance',
              `${fMeta.name} have stopped chasing ${preyMeta.name}! They need ${preyMeta.name} alive to deal with ${predMeta.name}.`,
              'high',
              'Prey Preservation',
            ),
          () =>
            makeLine(
              'brix',
              `Mara, this is not mercy — this is strategy! ${fMeta.name} are holding fire on ${preyMeta.name} while ${predMeta.name} still loom large!`,
              'high',
              'Tactical Restraint',
            ),
          () =>
            makeLine(
              'mara',
              `Brilliant discipline from ${coach.name}: ${fMeta.name} are keeping ${preyMeta.name} between themselves and ${predMeta.name} instead of taking a reckless kill.`,
              'high',
              'Living Shield',
            ),
        ];
        return pick(lines)();
      }

      case 'premature_prey_wipe':
        return makeLine(
          'brix',
          `COSTLY MISTAKE! ${fMeta.name} just eliminated the last ${preyMeta.name} while ${predMeta.name} are still on the pitch — nobody left can touch ${predMeta.name} now!`,
          'urgent',
          'Premature Wipeout',
        );

      case 'predator_eliminated':
        return makeLine(
          'vance',
          `The final ${predMeta.name} is gone! ${fMeta.name} have switched from ${fromLabel} straight into Total Execution!`,
          'urgent',
          'Total Execution',
        );

      case 'bait_success':
        return makeLine(
          'mara',
          `Textbook indirect warfare! ${event.athleteName ?? `${fMeta.name}'s runner`} baited ${predMeta.name} directly into ${preyMeta.name}'s path for the elimination!`,
          'high',
          'Bait Trap',
        );

      case 'betrayal_launch':
        return makeLine(
          'brix',
          `Watch ${fMeta.name}! ${coach.name} just signaled Betrayal — they are closing the net on ${preyMeta.name} right before the last ${predMeta.name} goes down!`,
          'high',
          'Betrayal Window',
        );

      case 'desperate_survival':
        return makeLine(
          'vance',
          `With ${preyMeta.name} wiped out, ${fMeta.name} have no shield left — they scatter into Scattered Survival to outrun ${predMeta.name}!`,
          'high',
          'Scattered Survival',
        );

      case 'doctrine_change': {
        if (!event.toDoctrine || event.toDoctrine === event.fromDoctrine) {
          return null;
        }
        const detailMap: Partial<Record<typeof event.toDoctrine, string>> = {
          sandwich: `${coach.name} shifts ${fMeta.name} to Sandwich — herding ${preyMeta.name} right into ${predMeta.name}.`,
          living_shield: `${coach.name} calls Living Shield! ${fMeta.name} are anchoring behind ${preyMeta.name} to block ${predMeta.name}.`,
          bait: `${coach.name} dials up Bait — sending fast ${fMeta.name} runners to drag ${predMeta.name} into ${preyMeta.name}.`,
          protected_prey: `${coach.name} switches to Protected Prey — ${fMeta.name} cannot afford to lose ${preyMeta.name} right now.`,
          let_them_fight: `${coach.name} signals Let Them Fight — ${fMeta.name} pull back to recover stamina while ${preyMeta.name} and ${predMeta.name} clash.`,
        };
        const text =
          detailMap[event.toDoctrine] ??
          `${coach.name} adjusts ${fMeta.name} from ${fromLabel} to ${toLabel}.`;
        return makeLine('mara', text, 'normal', `Doctrine: ${toLabel}`);
      }
    }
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
    const finaleChampion =
      ctx.isSeasonFinale && ctx.seasonChampion ? ctx.seasonChampion : null;

    if (archive.isDraw || archive.winner === null) {
      const tiedNames =
        archive.tiedFactions.length > 0
          ? archive.tiedFactions.map((f) => FACTIONS[f].teamName).join(' and ')
          : 'the remaining factions';
      const cause =
        archive.drawReason === 'arena_wipeout'
          ? 'a complete arena wipeout'
          : 'an overtime stalemate deadlock';
      const finaleNote = finaleChampion
        ? ` That closes Season ${finaleChampion.season} with ${FACTIONS[finaleChampion.champion].teamName} crowned Eternal Champions on ${finaleChampion.points} points!`
        : '';
      return makeLine(
        'vance',
        `FINAL WHISTLE — IT'S AN OFFICIAL DRAW! Season ${ctx.season} Week ${ctx.week} ends in ${cause} at ${archive.durationSeconds} seconds with ${tiedNames} splitting the points! ${archive.mvp.name} still claims MVP honors with ${archive.mvp.eliminations} eliminations!${finaleNote}`,
        'urgent',
        finaleChampion
          ? `Season ${finaleChampion.season} Finale Draw`
          : archive.drawReason === 'arena_wipeout'
            ? 'Arena Wipeout Draw'
            : 'Match Draw',
      );
    }

    const winnerMeta = FACTIONS[archive.winner];
    const standing = ctx.standings[archive.winner];
    const streakNote =
      standing.winStreak >= 3
        ? ` That makes ${standing.winStreak} straight victories!`
        : '';
    const finaleNote = finaleChampion
      ? ` Season ${finaleChampion.season} is in the books — ${FACTIONS[finaleChampion.champion].teamName} clinch the championship with ${finaleChampion.points} points!`
      : '';

    return makeLine(
      'vance',
      `FINAL WHISTLE! ${winnerMeta.teamName} take Season ${ctx.season} Week ${ctx.week} in ${archive.durationSeconds} seconds! ${archive.mvp.name} earns MVP honors with ${archive.mvp.eliminations} eliminations!${streakNote}${finaleNote}`,
      'urgent',
      finaleChampion
        ? `Season ${finaleChampion.season} Finale`
        : `${winnerMeta.name} Wins`,
    );
  }

  public generatePostMatchPanel(
    archive: MatchArchiveRecord,
    ctx: CommentaryContext,
  ): CommentaryLine[] {
    const mvpProfile = ctx.athletes.find((a) => a.id === archive.mvp.athleteId);
    const mvpCareerElims = mvpProfile?.career.eliminations ?? archive.mvp.eliminations;
    const mvpMvps = mvpProfile?.career.mvps ?? 1;
    const finaleChampion =
      ctx.isSeasonFinale && ctx.seasonChampion ? ctx.seasonChampion : null;

    if (archive.isDraw || archive.winner === null) {
      const tiedNames =
        archive.tiedFactions.length > 0
          ? archive.tiedFactions.map((f) => FACTIONS[f].teamName).join(' & ')
          : 'all contenders';
      const totalDraws = ctx.memory.allTimeDraws;
      const drawSummary =
        archive.drawReason === 'arena_wipeout'
          ? 'Nobody walked off the pitch standing — simultaneous eliminations cleared the arena!'
          : 'Neither side blinked before the overtime stalemate horn sounded!';

      const turn4Text = finaleChampion
        ? `What a way to conclude Season ${finaleChampion.season}! With ${totalDraws} all-time draws now in the books, ${FACTIONS[finaleChampion.champion].teamName} finish atop the Season ${finaleChampion.season} standings as Eternal Champions on ${finaleChampion.points} points.`
        : `That marks draw number ${totalDraws} across ${ctx.memory.totalMatchesCalled} Eternal League fixtures. All three coaches are already recalibrating their formations for the next kickoff.`;

      const turn5Text = finaleChampion
        ? `Season ${finaleChampion.season} ends in unforgettable drama! Don't go anywhere — The Tesseract grounds crew is resetting the hexagonal pitch for Season ${finaleChampion.season + 1}, Week 1!`
        : `Catch your breath — The Tesseract crew is resetting the hexagonal pitch for our next scheduled battle!`;

      return [
        makeLine(
          'vance',
          `Welcome back to the ESN Analyst Desk after a historic draw! ${drawSummary} ${tiedNames} take one standing point each after ${archive.durationSeconds} seconds. Mara, how do you score a finish like that?`,
          'high',
          finaleChampion ? `Season ${finaleChampion.season} Finale Desk` : 'Draw Desk',
        ),
        makeLine(
          'mara',
          `${archive.turningPoint} Under Eternal League draw rules, each tied faction earns one point and all win streaks reset, while fantasy rosters score eliminations and survival without a match-win bonus.`,
          'normal',
          'Draw Rules',
        ),
        makeLine(
          'brix',
          `Even without a faction trophy, ${archive.mvp.name} stole the spotlight! ${archive.mvp.eliminations} eliminations and ${archive.mvp.fantasyPoints} fantasy points — that brings ${archive.mvp.name} to ${mvpCareerElims} career eliminations and ${mvpMvps} MVP award${mvpMvps === 1 ? '' : 's'}!`,
          'normal',
          'MVP Spotlight',
        ),
        makeLine(
          'mara',
          turn4Text,
          'normal',
          finaleChampion
            ? `S${finaleChampion.season} Champ: ${FACTIONS[finaleChampion.champion].shortCode}`
            : `All-Time Draws: ${totalDraws}`,
        ),
        makeLine(
          'vance',
          turn5Text,
          'normal',
          finaleChampion ? `Season ${finaleChampion.season + 1} Next` : 'Up Next',
        ),
      ];
    }

    const winner = archive.winner;
    const winnerMeta = FACTIONS[winner];
    const fallbackOthers = FACTION_LIST.filter((f) => f !== winner);
    const runnerFaction = archive.runnerUp ?? fallbackOthers[0];
    const thirdFaction = archive.thirdPlace ?? fallbackOthers[1];
    const runnerMeta = FACTIONS[runnerFaction];
    const thirdMeta = FACTIONS[thirdFaction];
    const winCoach = ctx.coaches[winner];
    const winTacticLabel =
      TACTIC_PROFILES[archive.tacticsUsed[winner]]?.label ?? winCoach.tacticLabel;
    const winDocId =
      archive.strategicTelemetry?.primaryDoctrine[winner] ??
      archive.doctrinesUsed?.[winner] ??
      winCoach.currentDoctrine;
    const winDocLabel = DOCTRINE_PROFILES[winDocId]?.label ?? winCoach.doctrineLabel;
    const winBaits = archive.strategicTelemetry?.successfulBaits[winner] ?? 0;
    const baitNote =
      winBaits > 0
        ? ` Their bait runners even lured ${winBaits} predator${winBaits === 1 ? '' : 's'} into fatal traps.`
        : '';
    const winStanding = ctx.standings[winner];
    const allTimeWins = ctx.memory.factionAllTimeWins[winner];

    // Detect if this was an upset (winner had fewer points than another faction in the completed season)
    const maxOtherPts = Math.max(
      ...FACTION_LIST.filter((f) => f !== winner).map(
        (f) => ctx.standings[f].points,
      ),
    );
    const wasUpset = winStanding.points <= maxOtherPts && ctx.memory.totalMatchesCalled >= 3;

    const turn4Text = finaleChampion
      ? `That wraps up Season ${finaleChampion.season}! ${FACTIONS[finaleChampion.champion].teamName} finish atop the Season ${finaleChampion.season} table as Eternal Champions with ${finaleChampion.points} points, while ${winnerMeta.name} close Season ${ctx.season} on ${winStanding.points} points and ${allTimeWins} all-time victories.`
      : wasUpset
        ? `Historically, this qualifies as a statement upset. That gives ${winnerMeta.name} ${allTimeWins} all-time wins and puts real pressure on ${runnerMeta.teamName} and ${thirdMeta.teamName} ahead of the next fixture.`
        : `In the Eternal League record books, ${winnerMeta.name} now hold ${allTimeWins} all-time victories and sit on ${winStanding.points} points in Season ${ctx.season}. Expect ${ctx.coaches[thirdFaction].name} to make major tactical adjustments next match.`;

    const turn5Text = finaleChampion
      ? `Fantasy managers with ${archive.mvp.name} on their roster are celebrating a huge Season ${finaleChampion.season} finale! Don't go anywhere — the pitch crew is resetting for Season ${finaleChampion.season + 1}, Week 1!`
      : `Fantasy managers with ${archive.mvp.name} on their roster are celebrating tonight. Don't go anywhere — the pitch crew is resetting for our next scheduled matchup!`;

    const lines: CommentaryLine[] = [
      makeLine(
        'vance',
        `Welcome back to the ESN Analyst Desk! ${winnerMeta.teamName} stand victorious after ${archive.durationSeconds} seconds with ${archive.finalCounts[winner]} survivors remaining. Mara, break down how they pulled it off.`,
        'high',
        finaleChampion ? `Season ${finaleChampion.season} Finale Desk` : 'Post-Match Desk',
      ),
      makeLine(
        'mara',
        `Look at the numbers: ${winCoach.name} ran ${winTacticLabel} paired with ${winDocLabel} and finished with ${archive.eliminationsByFaction[winner]} faction eliminations.${baitNote} ${archive.turningPoint}`,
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
        turn4Text,
        'normal',
        finaleChampion
          ? `S${finaleChampion.season} Champ: ${FACTIONS[finaleChampion.champion].shortCode}`
          : `All-Time Wins: ${allTimeWins}`,
      ),
      makeLine(
        'vance',
        turn5Text,
        'normal',
        finaleChampion ? `Season ${finaleChampion.season + 1} Next` : 'Up Next',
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
        `Checked the all-time career charts before kickoff — expecting huge fantasy points if overtime hits early.`,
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
      const finaleChampion =
        ctx.isSeasonFinale && ctx.seasonChampion ? ctx.seasonChampion : null;

      if (arc.isDraw || arc.winner === null) {
        const tiedTags = arc.tiedFactions.map((f) => FACTIONS[f].shortCode).join('/');
        const drawFlavor =
          arc.drawReason === 'arena_wipeout'
            ? 'COMPLETE ARENA WIPEOUT! ZERO SURVIVORS ON THE PITCH!'
            : 'OVERTIME DEADLOCK! SPLIT POINTS AT THE HORN!';
        createPost(
          'neutral',
          `${drawFlavor} S${ctx.season} W${ctx.week} goes in the books as an official draw (${tiedTags}) after ${arc.durationSeconds}s!`,
          '#OfficialDraw',
          360,
        );
        const reactingFaction = arc.tiedFactions[0] ?? 'rock';
        createPost(
          reactingFaction,
          `Wild finish — we take the +1 draw point and reset for the next battle. Unbelievable clash!`,
          `#${FACTIONS[reactingFaction].shortCode}`,
          145,
        );
        createPost(
          'neutral',
          finaleChampion
            ? `Season ${finaleChampion.season} Finale wrapped: ${FACTIONS[finaleChampion.champion].teamName} take the title on ${finaleChampion.points} pts while ${arc.mvp.name} logs ${arc.mvp.fantasyPoints} fantasy pts!`
            : `Fantasy wire: no win bonus on a draw, yet ${arc.mvp.name} still puts up ${arc.mvp.fantasyPoints} pts (${arc.mvp.eliminations} elims).`,
          finaleChampion ? `#Season${finaleChampion.season}Champ` : '#RPSFantasy',
          170,
        );
      } else {
        const wMeta = FACTIONS[arc.winner];
        const fallbackThird =
          arc.thirdPlace ?? FACTION_LIST.find((f) => f !== arc.winner) ?? 'scissors';
        const lMeta = FACTIONS[fallbackThird];
        createPost(
          arc.winner,
          `${wMeta.teamName.toUpperCase()} TAKE THE CROWN! ${arc.mvp.name} with ${arc.mvp.eliminations} elims is pure Eternal League greatness!`,
          `#${wMeta.shortCode}Wins`,
          380,
        );
        createPost(
          fallbackThird,
          `Tough finish for ${lMeta.teamName} in ${arc.durationSeconds}s. Trusting ${ctx.coaches[fallbackThird].name} to adapt for next match.`,
          '#BounceBack',
          95,
        );
        createPost(
          'neutral',
          finaleChampion
            ? `Season ${finaleChampion.season} Finale: ${FACTIONS[finaleChampion.champion].teamName} finish #1 with ${finaleChampion.points} pts! ${arc.mvp.name} drops ${arc.mvp.fantasyPoints} fantasy pts.`
            : `Post-match desk heating up: ${arc.mvp.name} drops ${arc.mvp.fantasyPoints} fantasy pts in S${ctx.season} W${ctx.week}.`,
          finaleChampion ? `#Season${finaleChampion.season}Champ` : '#RPSFantasy',
          180,
        );
      }
    }

    return posts;
  }
}

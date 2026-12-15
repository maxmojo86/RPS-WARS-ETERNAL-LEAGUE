import {
  CommentaryLine,
  EliminationEvent,
  FactionId,
  MatchArchiveRecord,
  SocialPost,
  StrategicEvent,
} from '../../types/league';
import { LeagueController } from '../LeagueController';
import { leagueDB } from '../persistence/db';
import { FACTION_LIST, FACTIONS } from '../simulation/leagueData';
import { ProceduralCommentaryProvider } from './proceduralProvider';
import { SpeechManager } from './speechManager';
import { CommentaryContext, ICommentaryProvider } from './types';

const assert = {
  ok(cond: unknown, msg?: string): void {
    if (!cond) throw new Error(msg ?? 'Assertion failed: expected truthy value');
  },
  equal<T>(actual: T, expected: T, msg?: string): void {
    if (actual !== expected) {
      throw new Error(
        msg ??
          `Assertion failed: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
      );
    }
  },
  notEqual<T>(actual: T, unexpected: T, msg?: string): void {
    if (actual === unexpected) {
      throw new Error(
        msg ?? `Assertion failed: did not expect ${JSON.stringify(unexpected)}`,
      );
    }
  },
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => globalThis.setTimeout(resolve, ms));
}

class MockSpeechSynthesisUtterance {
  public text: string;
  public voice: SpeechSynthesisVoice | null = null;
  public pitch = 1;
  public rate = 1;
  public volume = 1;
  public onend: ((ev?: unknown) => void) | null = null;
  public onerror: ((ev?: unknown) => void) | null = null;

  constructor(text: string) {
    this.text = text;
  }
}

interface MockSpeechHarness {
  spoken: MockSpeechSynthesisUtterance[];
  cancelCount: number;
  cleanup: () => void;
}

function installMockSpeechSynthesis(): MockSpeechHarness {
  const g = globalThis as Record<string, unknown>;
  const prevWindow = g.window;
  const prevUtterance = g.SpeechSynthesisUtterance;

  const harness: MockSpeechHarness = {
    spoken: [],
    cancelCount: 0,
    cleanup: () => {
      if (prevWindow === undefined) {
        delete g.window;
      } else {
        g.window = prevWindow;
      }
      if (prevUtterance === undefined) {
        delete g.SpeechSynthesisUtterance;
      } else {
        g.SpeechSynthesisUtterance = prevUtterance;
      }
    },
  };

  const mockSpeechSynthesis = {
    onvoiceschanged: null as (() => void) | null,
    getVoices: () => [] as SpeechSynthesisVoice[],
    speak: (utter: MockSpeechSynthesisUtterance) => {
      harness.spoken.push(utter);
    },
    cancel: () => {
      harness.cancelCount += 1;
    },
  };

  g.SpeechSynthesisUtterance = MockSpeechSynthesisUtterance;
  g.window = {
    speechSynthesis: mockSpeechSynthesis,
  };

  return harness;
}

function makeTestLine(
  id: string,
  speaker: CommentaryLine['speaker'],
  text: string,
  priority: CommentaryLine['priority'] = 'normal',
  matchId?: string,
): CommentaryLine {
  return {
    id,
    matchId,
    speaker,
    speakerName: speaker,
    speakerRole: 'Analyst',
    text,
    priority,
    timestamp: Date.now(),
  };
}

class SpyCommentaryProvider implements ICommentaryProvider {
  public readonly providerName = 'SpyProceduralProvider';
  private inner = new ProceduralCommentaryProvider();
  public lastVictoryCtx: CommentaryContext | null = null;
  public lastPanelCtx: CommentaryContext | null = null;
  public lastSocialVictoryCtx: CommentaryContext | null = null;
  public lastVictoryLine: CommentaryLine | null = null;
  public lastPanelLines: CommentaryLine[] = [];

  public generatePreMatchIntro(ctx: CommentaryContext): CommentaryLine[] {
    return this.inner.generatePreMatchIntro(ctx);
  }

  public generateEliminationCall(
    event: EliminationEvent,
    ctx: CommentaryContext,
  ): CommentaryLine {
    return this.inner.generateEliminationCall(event, ctx);
  }

  public generateStrategicCall(
    event: StrategicEvent,
    ctx: CommentaryContext,
  ): CommentaryLine | null {
    return this.inner.generateStrategicCall(event, ctx);
  }

  public generateMidMatchColor(
    clock: number,
    counts: Record<FactionId, number>,
    overtimeActive: boolean,
    ctx: CommentaryContext,
  ): CommentaryLine {
    return this.inner.generateMidMatchColor(clock, counts, overtimeActive, ctx);
  }

  public generateVictoryCall(
    archive: MatchArchiveRecord,
    ctx: CommentaryContext,
  ): CommentaryLine {
    this.lastVictoryCtx = ctx;
    const line = this.inner.generateVictoryCall(archive, ctx);
    this.lastVictoryLine = line;
    return line;
  }

  public generatePostMatchPanel(
    archive: MatchArchiveRecord,
    ctx: CommentaryContext,
  ): CommentaryLine[] {
    this.lastPanelCtx = ctx;
    const lines = this.inner.generatePostMatchPanel(archive, ctx);
    this.lastPanelLines = lines;
    return lines;
  }

  public generateSocialBurst(
    trigger:
      | { type: 'pre_match' }
      | { type: 'elimination'; event: EliminationEvent }
      | { type: 'victory'; archive: MatchArchiveRecord },
    ctx: CommentaryContext,
  ): SocialPost[] {
    if (trigger.type === 'victory') {
      this.lastSocialVictoryCtx = ctx;
    }
    return this.inner.generateSocialBurst(trigger, ctx);
  }
}

async function testSeasonFinaleCommentarySnapshot(): Promise<void> {
  await leagueDB.resetAll();
  const ctrl = new LeagueController({
    estimateDurationMs: () => 40,
    watchdogBufferMs: 80,
    minVisualFallbackMs: 25,
  });
  const spy = new SpyCommentaryProvider();
  ctrl.setCommentaryProvider(spy);
  await ctrl.initialize();

  // Advance 17 matches to reach Season 1, Week 6, Match 3 (Season Finale)
  assert.equal(await ctrl.fastForwardMatches(10), true);
  assert.equal(await ctrl.fastForwardMatches(7), true);

  const preFinaleUI = ctrl.getUIState();
  assert.equal(preFinaleUI.leagueState.season, 1, 'Must be Season 1');
  assert.equal(preFinaleUI.leagueState.week, 6, 'Must be Week 6');
  assert.equal(preFinaleUI.leagueState.matchInWeek, 3, 'Must be Match 3 (Season Finale)');

  const preFinaleCoachTactics: Record<FactionId, string> = {
    rock: preFinaleUI.leagueState.coaches.rock.currentTactic,
    paper: preFinaleUI.leagueState.coaches.paper.currentTactic,
    scissors: preFinaleUI.leagueState.coaches.scissors.currentTactic,
  };

  // Start and complete the Season 1 Finale live
  ctrl.skipPhase(); // pre_match -> live_match
  ctrl.skipPhase(); // live_match -> post_match (triggers Season 1 -> Season 2 rollover!)

  const postFinaleUI = ctrl.getUIState();
  assert.equal(postFinaleUI.leagueState.season, 2, 'League must have rolled over to Season 2');
  assert.equal(postFinaleUI.leagueState.week, 1, 'League must be at Week 1 of Season 2');
  for (const f of FACTION_LIST) {
    assert.equal(
      postFinaleUI.leagueState.standings[f].points,
      0,
      'Season 2 live standings should be reset to 0',
    );
  }

  // Verify ALL post-match commentary contexts captured the completed Season 1 fixture
  const vCtx = spy.lastVictoryCtx!;
  const pCtx = spy.lastPanelCtx!;
  const sCtx = spy.lastSocialVictoryCtx!;
  assert.ok(vCtx && pCtx && sCtx, 'All post-match commentary hooks must receive context');

  for (const ctx of [vCtx, pCtx, sCtx]) {
    assert.equal(ctx.season, 1, 'Post-match context must reference completed Season 1');
    assert.equal(ctx.week, 6, 'Post-match context must reference completed Week 6');
    assert.equal(ctx.matchInWeek, 3, 'Post-match context must reference completed Match 3');
    assert.equal(ctx.isSeasonFinale, true, 'isSeasonFinale must be true');
    assert.ok(ctx.seasonChampion !== null && ctx.seasonChampion !== undefined);
    assert.equal(ctx.seasonChampion!.season, 1);
    assert.ok(
      ctx.seasonChampion!.points > 0,
      'Season 1 champion points must be > 0 (not reset standings)',
    );
    for (const f of FACTION_LIST) {
      assert.equal(
        ctx.standings[f].matches,
        18,
        `Completed Season 1 standings must have 18 matches for ${f}`,
      );
      assert.equal(
        ctx.coaches[f].currentTactic,
        preFinaleCoachTactics[f],
        `Completed fixture coach tactics for ${f} must reflect finale tactics before adaptation`,
      );
    }
  }

  // Verify generated victory & 5-turn panel text references Season 1 and champion points (not 0 points)
  assert.equal(spy.lastPanelLines.length, 5, 'Post-match panel must have all 5 analyst turns');
  assert.ok(
    spy.lastVictoryLine!.text.includes('Season 1'),
    'Victory call must mention Season 1',
  );
  assert.ok(
    spy.lastVictoryLine!.text.includes(`${vCtx.seasonChampion!.points} points`),
    'Victory call must mention completed Season 1 champion points',
  );
  assert.ok(
    spy.lastPanelLines[3].text.includes('Season 1') &&
      spy.lastPanelLines[3].text.includes(`${pCtx.seasonChampion!.points} points`),
    'Analyst turn 4 must reference completed Season 1 standings & champion points',
  );
  assert.ok(
    !/\b0 points\b/.test(spy.lastPanelLines[3].text),
    'Analyst turn 4 must never reference reset 0-point standings',
  );

  ctrl.dispose();
  console.log(
    `[PASS] Commentary Test 1: Season 1 Finale snapshot captured completed standings (18 MP, champ=${FACTIONS[vCtx.seasonChampion!.champion].shortCode} with ${vCtx.seasonChampion!.points} pts), week 6, and pre-adaptation coach tactics after Season 2 rollover.`,
  );
}

async function testPostMatchSpeechCompletionQueue(): Promise<void> {
  const harness = installMockSpeechSynthesis();
  try {
    await leagueDB.resetAll();
    const ctrl = new LeagueController({
      estimateDurationMs: () => 1200,
      watchdogBufferMs: 2500,
      minVisualFallbackMs: 60,
    });
    const spy = new SpyCommentaryProvider();
    ctrl.setCommentaryProvider(spy);
    await ctrl.initialize();

    // Enable voice before live match finishes
    ctrl.toggleVoice();
    assert.equal(ctrl.getUIState().voiceEnabled, true);

    ctrl.skipPhase(); // pre_match -> live_match

    // Deliberately saturate normal live commentary queue with 3 normal lines
    const sm = ctrl.getSpeechManager();
    const activeMatchId = ctrl.getSnapshot().matchId;
    sm.enqueue(makeTestLine('live_q1', 'vance', 'Live chatter 1', 'normal', activeMatchId));
    sm.enqueue(makeTestLine('live_q2', 'mara', 'Live chatter 2', 'normal', activeMatchId));
    sm.enqueue(makeTestLine('live_q3', 'brix', 'Live chatter 3', 'normal', activeMatchId));

    // Finish live match -> enters post_match and schedules victory + 5 analyst turns
    const spokenBeforeEnd = harness.spoken.length;
    ctrl.skipPhase(); // live_match -> post_match

    assert.equal(ctrl.getSnapshot().phase, 'post_match');
    assert.equal(
      harness.spoken.length,
      spokenBeforeEnd + 1,
      'Victory announcement must start speaking immediately',
    );
    assert.equal(
      harness.spoken[harness.spoken.length - 1].text,
      spy.lastVictoryLine!.text,
      'First post-match spoken line must be the victory announcement',
    );

    // Advance 10 seconds of render ticks (far beyond old 4.4s timer) WITHOUT completing speech
    for (let i = 0; i < 200; i++) {
      ctrl.tick(0.05);
    }
    assert.equal(
      harness.spoken.length,
      spokenBeforeEnd + 1,
      'Must NOT advance analyst turns on a fixed 4.4s timer before speech completes',
    );
    assert.equal(
      ctrl.getSnapshot().postMatchLineIndex,
      -1,
      'Analyst turn 0 must wait until victory announcement finishes',
    );
    assert.equal(
      ctrl.getSnapshot().phase,
      'post_match',
      'Must remain in post_match while post-match speech is still in progress',
    );

    // Complete victory call + each of the 5 analyst turns via utterance.onend
    const expectedTexts = [
      spy.lastVictoryLine!.text,
      ...spy.lastPanelLines.map((l) => l.text),
    ];
    assert.equal(expectedTexts.length, 6, 'Victory + 5 analyst turns = 6 spoken lines');

    for (let turn = 0; turn < expectedTexts.length; turn++) {
      const currentUtter = harness.spoken[spokenBeforeEnd + turn];
      assert.ok(currentUtter, `Utterance ${turn} must exist`);
      assert.equal(currentUtter.text, expectedTexts[turn], `Turn ${turn} text must match`);
      if (turn > 0) {
        assert.equal(
          ctrl.getSnapshot().postMatchLineIndex,
          turn - 1,
          `postMatchLineIndex must reflect active analyst turn ${turn - 1}`,
        );
      }
      // Fire Web Speech completion callback
      currentUtter.onend?.();
    }

    // After final analyst turn completes, wrap-up countdown should transition cleanly to next fixture
    assert.equal(ctrl.getSnapshot().phase, 'post_match');
    for (let i = 0; i < 60; i++) {
      ctrl.tick(0.05); // 3.0s > 2.5s wrap-up
    }
    assert.equal(
      ctrl.getSnapshot().phase,
      'pre_match',
      'Must advance to next fixture pre_match after all 5 analyst turns complete + wrap-up',
    );
    assert.equal(ctrl.getSnapshot().matchId, 'S1-W1-M2');

    // Also verify SpeechManager never drops guaranteed lines even when normal queue is full
    const directStarted: string[] = [];
    const directSm = new SpeechManager(
      { onStart: (_s, l) => directStarted.push(l.id) },
      { estimateDurationMs: () => 5000 },
    );
    directSm.enqueue(makeTestLine('n1', 'vance', 'Normal 1', 'normal'));
    directSm.enqueue(makeTestLine('n2', 'mara', 'Normal 2', 'normal'));
    directSm.enqueue(makeTestLine('n3', 'brix', 'Normal 3', 'normal'));
    // Queue already has 2 normal queued items; guaranteed analyst lines must NEVER be dropped
    directSm.enqueue(makeTestLine('g1', 'vance', 'Analyst 1', 'normal'), { guaranteed: true });
    directSm.enqueue(makeTestLine('g2', 'mara', 'Analyst 2', 'normal'), { guaranteed: true });
    directSm.enqueue(makeTestLine('g3', 'brix', 'Analyst 3', 'normal'), { guaranteed: true });
    assert.equal(
      directSm.getQueuedCount(),
      5,
      'All 3 guaranteed analyst lines must be retained alongside full normal queue',
    );
    directSm.clearQueue();

    ctrl.dispose();
    console.log(
      '[PASS] Commentary Test 2: Post-match queue played victory call + all 5 analyst turns strictly on speech completion (no 4.4s timer, zero dropped scheduled lines).',
    );
  } finally {
    harness.cleanup();
  }
}

async function testSpeechFailureAndStallTimeoutFallback(): Promise<void> {
  const harness = installMockSpeechSynthesis();
  try {
    const started: string[] = [];
    const ended: string[] = [];

    const sm = new SpeechManager(
      {
        onStart: (_s, line) => started.push(line.id),
        onEnd: (_s, line) => ended.push(line.id),
      },
      {
        estimateDurationMs: () => 90,
        watchdogBufferMs: 70,
        minVisualFallbackMs: 60,
      },
    );
    sm.setEnabled(true);

    const line1 = makeTestLine('fail_1', 'vance', 'TTS error test line', 'high');
    const line2 = makeTestLine('stall_2', 'mara', 'TTS silent stall test line', 'normal');
    const line3 = makeTestLine('ok_3', 'brix', 'Final recovery line', 'normal');
    sm.enqueueSequence([line1, line2, line3], { interrupt: true });

    // Case A: Trigger utter.onerror immediately on line1
    assert.equal(harness.spoken.length, 1);
    harness.spoken[0].onerror?.();

    // Subtitle must be preserved (NOT skipped instantaneously)
    assert.equal(
      sm.isSpeaking(),
      true,
      'On TTS error, subtitle must remain active during visual timeout fallback',
    );
    assert.equal(sm.getCurrentLine()?.id, 'fail_1');
    assert.equal(ended.length, 0, 'Line must not prematurely end immediately on onerror');

    // Wait for visual fallback timeout (~90ms)
    await sleep(140);
    assert.equal(ended[0], 'fail_1', 'Line 1 must complete after visual fallback timeout');
    assert.equal(started[1], 'stall_2', 'Line 2 must start speaking automatically');
    assert.equal(harness.spoken.length, 2);

    // Case B: Do NOT fire onend or onerror on line2 -> watchdog timeout (90 + 70 = 160ms) must recover!
    const cancelsBeforeStall = harness.cancelCount;
    await sleep(220);
    assert.ok(
      harness.cancelCount > cancelsBeforeStall,
      'Watchdog fallback must cancel stalled utterance',
    );
    assert.equal(ended[1], 'stall_2', 'Stalled line 2 must complete via watchdog timeout');
    assert.equal(started[2], 'ok_3', 'Line 3 must advance automatically after stall recovery');

    // Complete line 3 via normal onend
    harness.spoken[2].onend?.();
    assert.equal(ended[2], 'ok_3');
    assert.equal(sm.isSpeaking(), false);

    sm.clearQueue();
    console.log(
      '[PASS] Commentary Test 3: Speech synthesis onerror visual fallback and silent-stall watchdog timeout fallback both preserved subtitles and advanced sequence reliably.',
    );
  } finally {
    harness.cleanup();
  }
}

async function testVoiceTogglingMidLine(): Promise<void> {
  const harness = installMockSpeechSynthesis();
  try {
    const started: string[] = [];
    const ended: string[] = [];

    const sm = new SpeechManager(
      {
        onStart: (_s, line) => started.push(line.id),
        onEnd: (_s, line) => ended.push(line.id),
      },
      {
        estimateDurationMs: () => 140,
        watchdogBufferMs: 400,
        minVisualFallbackMs: 80,
      },
    );
    sm.setEnabled(true);

    const lineA = makeTestLine('toggle_A', 'vance', 'First spoken line', 'high');
    const lineB = makeTestLine('toggle_B', 'mara', 'Second line resumes voice', 'normal');
    sm.enqueueSequence([lineA, lineB], { interrupt: true });

    assert.equal(harness.spoken.length, 1);
    assert.equal(sm.getCurrentLine()?.id, 'toggle_A');

    // Disable voice mid-speech after 30ms
    await sleep(30);
    const cancelsBeforeMute = harness.cancelCount;
    sm.setEnabled(false);

    // Audio stopped, but subtitle & turn preserved on remaining visual timing
    assert.equal(
      harness.cancelCount,
      cancelsBeforeMute + 1,
      'Disabling voice mid-line must cancel browser TTS audio',
    );
    assert.equal(sm.isSpeaking(), true, 'Turn must remain active on visual timing');
    assert.equal(
      sm.getCurrentLine()?.id,
      'toggle_A',
      'Subtitle must be preserved when voice is disabled mid-line',
    );
    assert.equal(ended.length, 0, 'Line A must not end prematurely when muted');

    // Re-enable voice while lineA is still completing its visual timing
    await sleep(25);
    sm.setEnabled(true);
    assert.equal(
      harness.spoken.length,
      1,
      'Re-enabling voice must NOT re-speak or interrupt current visual line',
    );
    assert.equal(sm.getCurrentLine()?.id, 'toggle_A');

    // Wait for lineA's remaining visual timing (~110ms) to finish naturally
    await sleep(160);
    assert.equal(ended[0], 'toggle_A', 'Line A must finish via visual timing');
    assert.equal(started[1], 'toggle_B', 'Line B must begin automatically after Line A');
    assert.equal(
      harness.spoken.length,
      2,
      'Audible TTS must resume automatically starting from the next line (Line B)',
    );
    assert.equal(harness.spoken[1].text, 'Second line resumes voice');

    harness.spoken[1].onend?.();
    assert.equal(ended[1], 'toggle_B');

    sm.clearQueue();
    console.log(
      '[PASS] Commentary Test 4: Disabling voice mid-line stopped audio while preserving subtitle & completing on visual timing; re-enabling resumed audible TTS on the next line.',
    );
  } finally {
    harness.cleanup();
  }
}

async function testCrossMatchCommentaryIsolation(): Promise<void> {
  const harness = installMockSpeechSynthesis();
  try {
    await leagueDB.resetAll();
    const ctrl = new LeagueController({
      estimateDurationMs: () => 500,
      watchdogBufferMs: 500,
      minVisualFallbackMs: 60,
    });
    await ctrl.initialize();
    ctrl.toggleVoice();

    // Finish Match 1 (S1-W1-M1) -> post_match victory + 5 analyst turns active/queued
    ctrl.skipPhase(); // pre_match -> live_match
    ctrl.skipPhase(); // live_match -> post_match
    assert.equal(ctrl.getSnapshot().phase, 'post_match');
    assert.equal(ctrl.getSnapshot().activeLine?.matchId, 'S1-W1-M1');

    const match1Utterance = harness.spoken[harness.spoken.length - 1];
    assert.ok(match1Utterance, 'Match 1 post-match utterance must be active');
    const cancelsBeforeNext = harness.cancelCount;

    // Advance immediately to Match 2 (S1-W1-M2)
    ctrl.skipPhase(); // post_match -> next pre_match (S1-W1-M2)
    assert.equal(ctrl.getSnapshot().phase, 'pre_match');
    assert.equal(ctrl.getSnapshot().matchId, 'S1-W1-M2');
    assert.ok(
      harness.cancelCount > cancelsBeforeNext,
      'Transitioning to next fixture must cancel previous match TTS',
    );
    assert.equal(
      ctrl.getSnapshot().activeLine?.matchId,
      'S1-W1-M2',
      'Active subtitle must belong exclusively to Match 2',
    );

    const spokenAfterM2Start = harness.spoken.length;

    // Simulate a late/stale browser onend & onerror firing from Match 1's cancelled utterance
    match1Utterance.onend?.();
    match1Utterance.onerror?.();

    assert.equal(
      harness.spoken.length,
      spokenAfterM2Start,
      'Stale Match 1 utterance callbacks must never advance or inject commentary into Match 2',
    );
    assert.equal(
      ctrl.getSnapshot().activeLine?.matchId,
      'S1-W1-M2',
      'Match 2 active line must remain untouched after stale Match 1 callbacks',
    );

    // Complete Match 2's pre-match intro utterances and verify ZERO Match 1 lines ever appear
    while (ctrl.getSpeechManager().isSpeaking()) {
      const active = ctrl.getSnapshot().activeLine;
      assert.notEqual(
        active?.matchId,
        'S1-W1-M1',
        'No Match 1 commentary line may ever speak during Match 2',
      );
      const lastSpoken = harness.spoken[harness.spoken.length - 1];
      lastSpoken.onend?.();
    }

    // Also verify fastForwardMatches resets prior match commentary cleanly
    ctrl.skipPhase(); // live_match
    ctrl.skipPhase(); // post_match for S1-W1-M2
    assert.equal(ctrl.getSnapshot().activeLine?.matchId, 'S1-W1-M2');
    await ctrl.fastForwardMatches(1);
    assert.equal(ctrl.getSnapshot().matchId, 'S1-W2-M1');
    assert.equal(ctrl.getSnapshot().activeLine?.matchId, 'S1-W2-M1');

    ctrl.dispose();
    console.log(
      '[PASS] Commentary Test 5: Cross-match commentary isolation prevented prior-match utterances, queues, and stale callbacks from continuing into subsequent fixtures.',
    );
  } finally {
    harness.cleanup();
  }
}

async function main(): Promise<void> {
  await testSeasonFinaleCommentarySnapshot();
  await testPostMatchSpeechCompletionQueue();
  await testSpeechFailureAndStallTimeoutFallback();
  await testVoiceTogglingMidLine();
  await testCrossMatchCommentaryIsolation();
  console.log('\nALL COMMENTARY VERIFICATION TESTS PASSED.');
}

main().catch((err) => {
  console.error('COMMENTARY VERIFICATION FAILED:', err);
  throw err;
});

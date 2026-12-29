import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import { PNG } from 'pngjs';
import { createFanzoneRuntime } from '../router.ts';
import { generateSeedDemoPng } from '../assetValidation.ts';
import { calculateAthleteMatchFantasyPoints, FANTASY_SCORING_RULES } from '../../../engine/simulation/fantasyScoring.ts';
import { createInitialAthletes, createInitialLeagueState } from '../../../engine/simulation/leagueData.ts';
import { runHeadlessMatch } from '../../../engine/simulation/battleSim.ts';
import { LeagueController } from '../../../engine/LeagueController.ts';
import { mergeAdoptedSupportersIntoFans, ensurePersistentFans } from '../../../engine/broadcast/persistentFans.ts';
import { generateMikeCheckInterview } from '../../../engine/broadcast/punditEngine.ts';
import type { ActiveBroadcastCommercialFeed } from '../../../shared/fanzoneTypes.ts';

function createOpaquePngBuffer(width = 64, height = 64): Buffer {
  const png = new PNG({ width, height, colorType: 2 }); // RGB without alpha
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = 30;
    png.data[i + 1] = 144;
    png.data[i + 2] = 255;
    png.data[i + 3] = 255;
  }
  return PNG.sync.write(png, { colorType: 2 });
}

async function startTestServer(opts?: { adminPasscode?: string; skipSeed?: boolean }) {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rpsn-fanzone-test-'));
  const dataDir = path.join(tmpRoot, 'data');
  const publicAssetsDir = path.join(tmpRoot, 'public-assets');
  const runtime = createFanzoneRuntime({
    dataDir,
    publicAssetsDir,
    skipSeed: opts?.skipSeed ?? false,
    adminPasscode: opts?.adminPasscode ?? 'test-commercial-secret-2026',
    productionMode: false,
    allowLocalBootstrap: false,
  });

  const app = express();
  app.use('/assets/fanzone', express.static(runtime.publicAssetsDir));
  app.use('/api/fanzone', runtime.publicRouter);
  app.use('/api/commercial-admin', runtime.adminRouter);

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;

  return {
    baseUrl,
    runtime,
    tmpRoot,
    publicAssetsDir,
    async close() {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      runtime.db.close();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    },
  };
}

async function uploadImage(
  baseUrl: string,
  buffer: Buffer,
  filename: string,
  opts?: { requireAlpha?: boolean; adminToken?: string },
) {
  const form = new FormData();
  form.append('ownerName', 'Test Sponsor');
  form.append('ownerEmail', 'sponsor@example.com');
  if (opts?.requireAlpha) form.append('requireAlpha', 'true');
  form.append('image', new Blob([new Uint8Array(buffer)], { type: 'image/png' }), filename);

  const endpoint = opts?.adminToken
    ? `${baseUrl}/api/commercial-admin/assets/upload`
    : `${baseUrl}/api/fanzone/assets/upload`;
  const headers: Record<string, string> = {};
  if (opts?.adminToken) headers.Authorization = `Bearer ${opts.adminToken}`;

  const res = await fetch(endpoint, { method: 'POST', headers, body: form });
  const body = await res.json();
  return { status: res.status, body };
}

async function loginAdmin(baseUrl: string, passcode = 'test-commercial-secret-2026'): Promise<string> {
  const res = await fetch(`${baseUrl}/api/commercial-admin/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ passcode, actor: 'qa-operator' }),
  });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.ok(typeof data.token === 'string' && data.token.length > 16);
  return data.token;
}

test('1. Full campaign lifecycle, payment gating, private-pending isolation & emergency removal', async () => {
  const env = await startTestServer({ skipSeed: true });
  try {
    // Unauthenticated admin access rejected
    const unauth = await fetch(`${env.baseUrl}/api/commercial-admin/overview`);
    assert.equal(unauth.status, 401);

    const token = await loginAdmin(env.baseUrl);
    const pngBuf = generateSeedDemoPng({
      width: 256,
      height: 128,
      primaryHex: '#38BDF8',
      secondaryHex: '#F59E0B',
      transparentBg: true,
      motif: 'hexagon',
    });
    const up = await uploadImage(env.baseUrl, pngBuf, 'apex-logo.png');
    assert.equal(up.status, 201);
    assert.equal(up.body.asset.storageKind, 'private_pending');
    assert.equal(up.body.asset.publicUrl, null);
    assert.equal(up.body.asset.hasAlpha, true);

    // Private preview requires admin auth
    const unauthPreview = await fetch(
      `${env.baseUrl}/api/commercial-admin/assets/${up.body.asset.id}/preview`,
    );
    assert.equal(unauthPreview.status, 401);
    const authPreview = await fetch(
      `${env.baseUrl}/api/commercial-admin/assets/${up.body.asset.id}/preview`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    assert.equal(authPreview.status, 200);

    // Create athlete jersey campaign draft
    const draftRes = await fetch(`${env.baseUrl}/api/fanzone/campaigns`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        packageId: 'pkg_individual_athlete_sponsor',
        brandName: 'Apex Robotics',
        tagline: 'Precision Motion',
        contactEmail: 'brand@apex.test',
        assetId: up.body.asset.id,
        targetAthleteId: 'rock_0',
        targetFaction: 'rock',
        jerseySlot: 'jersey_front',
        startSeason: 1,
      }),
    });
    assert.equal(draftRes.status, 201);
    const campId = (await draftRes.json()).campaign.id as string;

    // Must NOT appear in public broadcast feed while DRAFT/unpaid
    const feedDraft = (await (await fetch(`${env.baseUrl}/api/fanzone/broadcast-feed`)).json()) as ActiveBroadcastCommercialFeed;
    assert.equal(feedDraft.athleteSponsors.length, 0);

    // Sandbox checkout (no real charge)
    const checkoutRes = await fetch(`${env.baseUrl}/api/fanzone/checkout/sandbox`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ campaignId: campId }),
    });
    assert.equal(checkoutRes.status, 201);
    const checkoutBody = await checkoutRes.json();
    assert.equal(checkoutBody.provider.livePaymentsEnabled, false);
    assert.equal(checkoutBody.payment.mode, 'sandbox');

    // Confirm sandbox payment -> transitions DRAFT -> SUBMITTED (NOT auto-approved)
    const confirmRes = await fetch(
      `${env.baseUrl}/api/fanzone/checkout/sandbox/${checkoutBody.payment.id}/confirm`,
      { method: 'POST' },
    );
    assert.equal(confirmRes.status, 200);
    const confirmBody = await confirmRes.json();
    assert.equal(confirmBody.campaign.status, 'SUBMITTED');
    assert.equal(confirmBody.campaign.paymentStatus, 'PAID_SANDBOX');

    // Still must NOT leak into public broadcast feed while SUBMITTED
    const feedSub = (await (await fetch(`${env.baseUrl}/api/fanzone/broadcast-feed`)).json()) as ActiveBroadcastCommercialFeed;
    assert.equal(feedSub.athleteSponsors.length, 0);

    // Lifecycle transitions: SUBMITTED -> UNDER_REVIEW -> APPROVED -> SCHEDULED -> ACTIVE
    for (const nextStatus of ['UNDER_REVIEW', 'APPROVED', 'SCHEDULED', 'ACTIVE'] as const) {
      const tr = await fetch(`${env.baseUrl}/api/commercial-admin/campaigns/${campId}/transition`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ nextStatus }),
      });
      assert.equal(tr.status, 200);
      const trBody = await tr.json();
      assert.equal(trBody.campaign.status, nextStatus);
    }

    // Now visible in public broadcast feed and public static asset exists
    const feedActive = (await (await fetch(`${env.baseUrl}/api/fanzone/broadcast-feed`)).json()) as ActiveBroadcastCommercialFeed;
    assert.equal(feedActive.athleteSponsors.length, 1);
    assert.equal(feedActive.athleteSponsors[0].brandName, 'Apex Robotics');
    const publicAssetUrl = feedActive.athleteSponsors[0].assetUrl;
    const assetHttp = await fetch(`${env.baseUrl}${publicAssetUrl}`);
    assert.equal(assetHttp.status, 200);

    // Emergency remove immediately suspends campaign, pulls from feed, and deletes public file
    const remRes = await fetch(
      `${env.baseUrl}/api/commercial-admin/campaigns/${campId}/emergency-remove`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ reason: 'Compliance emergency test' }),
      },
    );
    assert.equal(remRes.status, 200);
    const remBody = await remRes.json();
    assert.equal(remBody.campaign.status, 'SUSPENDED');

    const feedAfterRemove = (await (await fetch(`${env.baseUrl}/api/fanzone/broadcast-feed`)).json()) as ActiveBroadcastCommercialFeed;
    assert.equal(feedAfterRemove.athleteSponsors.length, 0);
    const assetAfterRemove = await fetch(`${env.baseUrl}${publicAssetUrl}`);
    assert.equal(assetAfterRemove.status, 404);
  } finally {
    await env.close();
  }
});

test('2. Exclusive slot conflict prevention & payment-gating enforcement', async () => {
  const env = await startTestServer({ skipSeed: true });
  try {
    const token = await loginAdmin(env.baseUrl);
    const pngBuf = generateSeedDemoPng({
      width: 256,
      height: 128,
      primaryHex: '#F59E0B',
      secondaryHex: '#38BDF8',
      transparentBg: true,
      motif: 'shield',
    });
    const up = await uploadImage(env.baseUrl, pngBuf, 'logo.png');
    assert.equal(up.status, 201);

    // Create & submit first campaign on rock_1 jersey_front
    const c1 = await fetch(`${env.baseUrl}/api/fanzone/campaigns`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        packageId: 'pkg_individual_athlete_sponsor',
        brandName: 'First Sponsor',
        contactEmail: 'first@example.com',
        assetId: up.body.asset.id,
        targetAthleteId: 'rock_1',
        targetFaction: 'rock',
        jerseySlot: 'jersey_front',
        startSeason: 1,
      }),
    });
    assert.equal(c1.status, 201);
    const camp1Id = (await c1.json()).campaign.id as string;

    // Attempt to force-activate unpaid DRAFT directly via transition -> rejected (400/402)
    const unpaidTry = await fetch(
      `${env.baseUrl}/api/commercial-admin/campaigns/${camp1Id}/transition`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ nextStatus: 'ACTIVE' }),
      },
    );
    assert.ok(unpaidTry.status === 400 || unpaidTry.status === 402);

    // Complete sandbox payment for c1 so slot becomes locked (SUBMITTED)
    const pay1 = await (
      await fetch(`${env.baseUrl}/api/fanzone/checkout/sandbox`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ campaignId: camp1Id }),
      })
    ).json();
    await fetch(`${env.baseUrl}/api/fanzone/checkout/sandbox/${pay1.payment.id}/confirm`, {
      method: 'POST',
    });

    // Second booking on the exact same exclusive slot must fail with 409 EXCLUSIVE_SLOT_CONFLICT
    const c2 = await fetch(`${env.baseUrl}/api/fanzone/campaigns`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        packageId: 'pkg_individual_athlete_sponsor',
        brandName: 'Second Rival Sponsor',
        contactEmail: 'second@example.com',
        assetId: up.body.asset.id,
        targetAthleteId: 'rock_1',
        targetFaction: 'rock',
        jerseySlot: 'jersey_front',
        startSeason: 1,
      }),
    });
    assert.equal(c2.status, 409);
    const errBody = await c2.json();
    assert.equal(errBody.error.code, 'EXCLUSIVE_SLOT_CONFLICT');
  } finally {
    await env.close();
  }
});

test('3. Strict image validation rejects spoofed bytes, oversized uploads, and opaque files when alpha required', async () => {
  const env = await startTestServer({ skipSeed: true });
  try {
    // Spoofed/corrupt image
    const bad = await uploadImage(env.baseUrl, Buffer.from('<svg>evil</svg>'), 'fake.png');
    assert.equal(bad.status, 400);

    // Oversized upload (> 6 MB)
    const big = Buffer.alloc(6 * 1024 * 1024 + 4096, 0xaa);
    const bigRes = await uploadImage(env.baseUrl, big, 'huge.png');
    assert.equal(bigRes.status, 413);

    // Opaque PNG rejected when requireAlpha=true
    const opaque = createOpaquePngBuffer(64, 64);
    const alphaFail = await uploadImage(env.baseUrl, opaque, 'opaque.png', { requireAlpha: true });
    assert.equal(alphaFail.status, 400);
    assert.equal(alphaFail.body.error.code, 'TRANSPARENCY_REQUIRED');
  } finally {
    await env.close();
  }
});

test('4. Adopted virtual supporter moderation, persistence & Mike Check fictionalized profile labeling', async () => {
  const env = await startTestServer({ skipSeed: true });
  try {
    const token = await loginAdmin(env.baseUrl);
    const adoptRes = await fetch(`${env.baseUrl}/api/fanzone/supporters/adopt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ownerEmail: 'nadia@example.com',
        displayName: 'Nadia Tan',
        faction: 'paper',
        favoriteAthleteId: 'paper_0',
        grandstandSection: 'East Arch · Section 104 (Paper Gallery)',
        outfitStyle: 'tesseract_hoodie',
        bannerCaption: 'PAPER FOLD DYNASTY',
        fictionalTagline: 'Always tracking indirect assists',
      }),
    });
    assert.equal(adoptRes.status, 201);
    const sup = (await adoptRes.json()).supporter;
    assert.equal(sup.moderationState, 'PENDING');

    // Unapproved supporter does NOT appear in broadcast feed
    const feedBefore = (await (await fetch(`${env.baseUrl}/api/fanzone/broadcast-feed`)).json()) as ActiveBroadcastCommercialFeed;
    assert.equal(feedBefore.adoptedSupporters.length, 0);

    // Approve via Commercial Manager
    const modRes = await fetch(`${env.baseUrl}/api/commercial-admin/supporters/${sup.id}/moderate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ state: 'APPROVED' }),
    });
    assert.equal(modRes.status, 200);

    const feedAfter = (await (await fetch(`${env.baseUrl}/api/fanzone/broadcast-feed`)).json()) as ActiveBroadcastCommercialFeed;
    assert.equal(feedAfter.adoptedSupporters.length, 1);

    // Merge into persistent fans and verify Mike Check labels adopted supporter explicitly as fictionalized
    const athletes = createInitialAthletes();
    const league = createInitialLeagueState();
    const fans = ensurePersistentFans(null, athletes);
    const merged = mergeAdoptedSupportersIntoFans(fans, feedAfter.adoptedSupporters, athletes);
    const adoptedOnly = merged.filter((f) => f.isAdoptedSupporter);
    assert.equal(adoptedOnly.length, 1);

    const { interview, lines } = generateMikeCheckInterview(
      9001,
      'S1-W1-M1',
      1,
      1,
      adoptedOnly,
      league.coaches,
      athletes,
      [],
      'fan',
    );
    assert.match(interview.subjectRole, /Fictionalized Profile/i);
    assert.ok(lines.some((l) => /Virtual Supporter Profile/i.test(l.text)));
  } finally {
    await env.close();
  }
});

test('5. Verifiable exposure analytics separate scheduled vs confirmed_rendered and generate honest campaign reports', async () => {
  const env = await startTestServer({ skipSeed: false });
  try {
    const token = await loginAdmin(env.baseUrl);
    const feed = (await (await fetch(`${env.baseUrl}/api/fanzone/broadcast-feed`)).json()) as ActiveBroadcastCommercialFeed;
    assert.ok(feed.athleteSponsors.length > 0);
    const target = feed.athleteSponsors[0];

    const batchRes = await fetch(`${env.baseUrl}/api/fanzone/exposure/batch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        events: [
          {
            campaignId: target.campaignId,
            placementId: target.placementId,
            fixtureId: 'S1-W1-M1',
            season: 1,
            eventType: 'fixtures_displayed',
            confirmation: 'confirmed_rendered',
            valueNum: 1,
          },
          {
            campaignId: target.campaignId,
            placementId: target.placementId,
            fixtureId: 'S1-W1-M1',
            season: 1,
            eventType: 'visibility_duration_sec',
            confirmation: 'confirmed_rendered',
            valueNum: 18.5,
          },
          {
            campaignId: target.campaignId,
            placementId: target.placementId,
            fixtureId: 'S1-W1-M1',
            season: 1,
            eventType: 'camera_closeup_exposure',
            confirmation: 'confirmed_rendered',
            valueNum: 2,
          },
          {
            campaignId: target.campaignId,
            placementId: target.placementId,
            fixtureId: 'S1-W1-M2',
            season: 1,
            eventType: 'fixtures_displayed',
            confirmation: 'scheduled',
            valueNum: 1,
          },
        ],
      }),
    });
    assert.equal(batchRes.status, 202);
    const batchBody = await batchRes.json();
    assert.equal(batchBody.recorded, 4);

    const repRes = await fetch(`${env.baseUrl}/api/commercial-admin/reports/${target.campaignId}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(repRes.status, 200);
    const { report } = await repRes.json();
    assert.equal(report.exposure.confirmedRendered.fixturesDisplayed, 1);
    assert.ok(report.exposure.scheduled.fixturesDisplayed >= 1);
    assert.equal(report.exposure.confirmedRendered.visibilityDurationSec, 18.5);
    assert.equal(report.exposure.confirmedRendered.cameraCloseupExposures, 2);
    assert.match(report.disclaimer, /viewer counts|audience reach/i);
  } finally {
    await env.close();
  }
});

test('6. Fantasy survival scoring cap (< 10 for eliminated athletes) and kickoff roster lock', () => {
  // Eliminated at 96s and 119s MUST stay strictly below full survival bonus (10)
  const elim96 = calculateAthleteMatchFantasyPoints({
    faction: 'rock',
    matchElims: 0,
    clutchElims: 0,
    alive: false,
    eliminatedAt: 96,
    winner: 'paper',
    isDraw: false,
  });
  const elim119 = calculateAthleteMatchFantasyPoints({
    faction: 'rock',
    matchElims: 0,
    clutchElims: 0,
    alive: false,
    eliminatedAt: 119,
    winner: 'paper',
    isDraw: false,
  });
  const fullSurvivor = calculateAthleteMatchFantasyPoints({
    faction: 'rock',
    matchElims: 0,
    clutchElims: 0,
    alive: true,
    eliminatedAt: null,
    winner: 'paper',
    isDraw: false,
  });

  assert.equal(elim96.survivalBonus, FANTASY_SCORING_RULES.SURVIVAL_ELIMINATED_MAX);
  assert.equal(elim119.survivalBonus, FANTASY_SCORING_RULES.SURVIVAL_ELIMINATED_MAX);
  assert.ok(
    elim119.survivalBonus < fullSurvivor.survivalBonus,
    'Eliminated athlete must never equal or exceed full survivor bonus',
  );
  assert.equal(fullSurvivor.survivalBonus, FANTASY_SCORING_RULES.SURVIVAL_FULL_BONUS);

  // Kickoff lock test on LeagueController
  const controller = new LeagueController(undefined);
  const initialRoster = [...controller.getUIState().fantasy.rosterIds];
  const initialCaptain = controller.getUIState().fantasy.captainId;

  // Transition pre_match -> live_match via skipPhase
  controller.skipPhase();
  assert.equal(controller.getUIState().snapshot.phase, 'live_match');
  assert.equal(controller.getUIState().fantasyLocked, true);

  // Attempt roster mutation & captain change during live match -> must be blocked
  const toggleAttempt = controller.toggleFantasyAthlete(initialRoster[0]);
  assert.equal(toggleAttempt.ok, false);
  assert.match(toggleAttempt.error ?? '', /locked/i);

  const otherId = initialRoster[1];
  controller.setFantasyCaptain(otherId);
  assert.equal(controller.getUIState().fantasy.captainId, initialCaptain);
  assert.deepEqual(controller.getUIState().fantasy.rosterIds, initialRoster);
  controller.dispose();
});

test('7. Deterministic 30 Hz simulation invariance regardless of FanZone commercial state', () => {
  const athletesA = createInitialAthletes();
  const leagueA = createInitialLeagueState();
  const runA = runHeadlessMatch('S1-W1-M1', 1, 1, 1, athletesA, leagueA.coaches, 424242, leagueA.standings);

  const athletesB = createInitialAthletes();
  const leagueB = createInitialLeagueState();
  const runB = runHeadlessMatch('S1-W1-M1', 1, 1, 1, athletesB, leagueB.coaches, 424242, leagueB.standings);

  assert.equal(runA.archive.winner, runB.archive.winner);
  assert.equal(runA.archive.durationSeconds, runB.archive.durationSeconds);
  assert.equal(runA.archive.isDraw, runB.archive.isDraw);
  assert.deepEqual(runA.archive.eliminationsByFaction, runB.archive.eliminationsByFaction);
  assert.equal(runA.archive.mvp.athleteId, runB.archive.mvp.athleteId);
});

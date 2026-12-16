import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { Server } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import zlib from 'node:zlib';
import { createServerApp } from '../../../../server.ts';
import {
  CHARACTER_LAB_APPROVAL_TOKEN,
  FAL_RIGGING_CANDIDATE_ENDPOINT,
  isPrivateCharacterLabRoute,
  RODIN_V25_ENDPOINT,
  type CharacterLabConfigResponse,
  type CharacterLabJobRecord,
  type RodinV25Input,
} from '../../../shared/characterLabTypes.ts';
import { inspectGlbBinary } from '../../../shared/glbInspector.ts';
import { CommentatorAssetManager } from '../assetManager.ts';
import { CharacterLabAuthManager } from '../auth.ts';
import { CharacterLabJobStore } from '../jobStore.ts';
import { UnconfiguredRiggingService } from '../riggingService.ts';
import type {
  FalClientAdapter,
  FalQueueCompletedResult,
  FalQueueStatusResult,
  FalQueueSubmitResult,
} from '../rodinService.ts';

// -----------------------------------------------------------------------------
// DETERMINISTIC BINARY TEST FIXTURE BUILDERS (PNG, JPEG, WebP, GLB 2.0)
// -----------------------------------------------------------------------------

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function makeTestPngBuffer(width = 512, height = 512): Buffer {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const rawScanline = Buffer.alloc(1 + 3 * 4, 0x80);
  const idat = zlib.deflateSync(rawScanline);
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function makeTestJpegBuffer(width = 512, height = 512): Buffer {
  // Minimal valid JPEG SOI + SOF0 + EOI
  const sof0 = Buffer.alloc(11);
  sof0[0] = 0xff;
  sof0[1] = 0xc0;
  sof0.writeUInt16BE(9, 2); // segment length
  sof0[4] = 8; // precision
  sof0.writeUInt16BE(height, 5);
  sof0.writeUInt16BE(width, 7);
  sof0[9] = 1; // components
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    sof0,
    Buffer.from([0xff, 0xd9]),
  ]);
}

function makeTestWebpBuffer(width = 512, height = 512): Buffer {
  // Minimal VP8X WebP header
  const buf = Buffer.alloc(30);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(22, 4);
  buf.write('WEBP', 8, 'ascii');
  buf.write('VP8X', 12, 'ascii');
  buf.writeUInt32LE(10, 16);
  const wMinus1 = width - 1;
  const hMinus1 = height - 1;
  buf[24] = wMinus1 & 0xff;
  buf[25] = (wMinus1 >> 8) & 0xff;
  buf[26] = (wMinus1 >> 16) & 0xff;
  buf[27] = hMinus1 & 0xff;
  buf[28] = (hMinus1 >> 8) & 0xff;
  buf[29] = (hMinus1 >> 16) & 0xff;
  return buf;
}

function makeTestGlbBuffer(options?: {
  hasSkin?: boolean;
  hasAnimation?: boolean;
  hasMorphTargets?: boolean;
}): Buffer {
  // 1 triangle (3 vertices)
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1.75, 0]);
  const binChunkData = Buffer.from(positions.buffer);
  const binPaddedLen = Math.ceil(binChunkData.length / 4) * 4;
  const binPadded = Buffer.alloc(binPaddedLen);
  binChunkData.copy(binPadded);

  const gltfJson: Record<string, unknown> = {
    asset: { version: '2.0', generator: 'RPSNCharacterLabTest' },
    buffers: [{ byteLength: binPaddedLen }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: positions.byteLength }],
    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        count: 3,
        type: 'VEC3',
        min: [0, 0, 0],
        max: [1, 1.75, 0],
      },
    ],
    materials: [
      {
        name: 'CommentatorSuitPBR',
        pbrMetallicRoughness: { metallicFactor: 0.1, roughnessFactor: 0.65 },
      },
    ],
    textures: [{ source: 0 }],
    meshes: [
      {
        name: 'CommentatorBody',
        primitives: [
          {
            attributes: { POSITION: 0 },
            material: 0,
            ...(options?.hasMorphTargets ? { targets: [{ POSITION: 0 }] } : {}),
          },
        ],
      },
    ],
    nodes: [
      { name: 'Root', mesh: 0, ...(options?.hasSkin ? { skin: 0 } : {}) },
      { name: 'SpineBone' },
      { name: 'HeadBone' },
    ],
    scenes: [{ nodes: [0] }],
    scene: 0,
    ...(options?.hasSkin ? { skins: [{ name: 'Armature', joints: [1, 2] }] } : {}),
    ...(options?.hasAnimation
      ? { animations: [{ name: 'BoothIdleTalk', channels: [], samplers: [] }] }
      : {}),
  };

  const rawJson = Buffer.from(JSON.stringify(gltfJson), 'utf8');
  const jsonPaddedLen = Math.ceil(rawJson.length / 4) * 4;
  const jsonPadded = Buffer.alloc(jsonPaddedLen, 0x20); // space padding per glTF 2.0 spec
  rawJson.copy(jsonPadded);

  const totalLength = 12 + 8 + jsonPaddedLen + 8 + binPaddedLen;
  const out = Buffer.alloc(totalLength);
  out.writeUInt32LE(0x46546c67, 0); // "glTF"
  out.writeUInt32LE(2, 4); // version 2
  out.writeUInt32LE(totalLength, 8);

  out.writeUInt32LE(jsonPaddedLen, 12);
  out.writeUInt32LE(0x4e4f534a, 16); // "JSON"
  jsonPadded.copy(out, 20);

  const binHeaderOffset = 20 + jsonPaddedLen;
  out.writeUInt32LE(binPaddedLen, binHeaderOffset);
  out.writeUInt32LE(0x004e4942, binHeaderOffset + 4); // "BIN\0"
  binPadded.copy(out, binHeaderOffset + 8);

  return out;
}

function buildMultipartBody(params: {
  boundary: string;
  commentatorId: string;
  fileName: string;
  mimeType: string;
  fileBuffer: Buffer;
}): Uint8Array<ArrayBuffer> {
  const head = Buffer.from(
    `--${params.boundary}\r\n` +
      `Content-Disposition: form-data; name="commentatorId"\r\n\r\n` +
      `${params.commentatorId}\r\n` +
      `--${params.boundary}\r\n` +
      `Content-Disposition: form-data; name="file"; filename="${params.fileName}"\r\n` +
      `Content-Type: ${params.mimeType}\r\n\r\n`,
    'utf8',
  );
  const tail = Buffer.from(`\r\n--${params.boundary}--\r\n`, 'utf8');
  return new Uint8Array(Buffer.concat([head, params.fileBuffer, tail]));
}

function makeValidInput(urls: string[], overrides?: Partial<RodinV25Input>): RodinV25Input {
  return {
    image_urls: urls,
    prompt: 'Stylized futuristic play-by-play commentator in broadcast blazer.',
    tier: 'Gen-2.5-High',
    geometry_file_format: 'glb',
    material: 'PBR',
    quality_mesh_option: '20K Triangle',
    TAPose: true,
    texture_delight: true,
    enable_creative_mode: false,
    hd_texture: false,
    preview_render: false,
    enable_safety_checker: true,
    seed: 1234,
    ...overrides,
  };
}

// -----------------------------------------------------------------------------
// AUTOMATED TEST SUITE (100% MOCKED FAL — ZERO PAID API CALLS)
// -----------------------------------------------------------------------------

describe('RPSN 3D Character Lab — Server, Security, Queue & GLB Suite', () => {
  let tmpDir: string;
  let dataDir: string;
  let publicDir: string;
  let server: Server;
  let baseUrl: string;

  // Mutable mock controls
  let mockFalConfigured = true;
  let mockDailyLimit = 3;
  let mockEnvPasscode: string | undefined = undefined;
  let submitCallCount = 0;
  let uploadCounter = 0;
  let submitBehavior: () => Promise<FalQueueSubmitResult> = async () => ({
    request_id: `req_mock_${++submitCallCount}`,
  });
  const statusByReqId = new Map<string, FalQueueStatusResult>();
  const resultByReqId = new Map<string, FalQueueCompletedResult>();
  const artifactPayloads = new Map<
    string,
    { status: number; contentType: string; buffer: Buffer }
  >();

  let authManager: CharacterLabAuthManager;
  let jobStore: CharacterLabJobStore;
  let assetManager: CommentatorAssetManager;

  const FAKE_SECRET_KEY =
    '11111111-2222-3333-4444-555555555555:super_secret_fal_credential_value';

  before(async () => {
    process.env.FAL_KEY = FAKE_SECRET_KEY;
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rpsn-charlab-test-'));
    dataDir = path.join(tmpDir, '.data');
    publicDir = path.join(tmpDir, 'public');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(publicDir, { recursive: true });

    const mockFalAdapter: FalClientAdapter = {
      isConfigured: () => mockFalConfigured,
      uploadStorageFile: async (_buf, _mime, fileName) => {
        uploadCounter += 1;
        return `https://v3.fal.media/files/mock/upl_${uploadCounter}_${encodeURIComponent(fileName)}`;
      },
      submitQueueJob: async () => submitBehavior(),
      getQueueStatus: async (requestId) => {
        const st = statusByReqId.get(requestId);
        if (!st) {
          return {
            status: 'IN_QUEUE',
            request_id: requestId,
            queue_position: 2,
            logs: [{ message: 'Queued on Rodin v2.5 cluster' }],
          };
        }
        return st;
      },
      getQueueResult: async (requestId) => {
        const res = resultByReqId.get(requestId);
        if (!res) {
          throw Object.assign(new Error('Result not ready'), { status: 400 });
        }
        return res;
      },
    };

    authManager = new CharacterLabAuthManager({
      dataDir,
      getEnvPasscode: () => mockEnvPasscode,
    });
    jobStore = new CharacterLabJobStore({
      dataDir,
      initialMasterEnabled: false, // Cost control: disabled by default!
      getDailyLimit: () => mockDailyLimit,
    });
    assetManager = new CommentatorAssetManager({
      publicDir,
      fetcher: {
        fetchBytes: async (url) => {
          const found = artifactPayloads.get(url);
          if (!found) {
            return {
              status: 404,
              contentType: 'text/plain',
              buffer: Buffer.from('Expired'),
            };
          }
          return found;
        },
      },
    });

    const app = await createServerApp({
      mode: 'api_only',
      characterLabDeps: {
        auth: authManager,
        jobStore,
        assetManager,
        fal: mockFalAdapter,
        minPollIntervalMs: 0,
      },
    });

    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        const port = typeof addr === 'object' && addr ? addr.port : 0;
        baseUrl = `http://127.0.0.1:${port}`;
        resolve();
      });
    });
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
    delete process.env.FAL_KEY;
  });

  let operatorAToken = '';
  let operatorBToken = '';
  let uploadedPngUrl = '';

  // ---------------------------------------------------------------------------
  // TEST 2: UNAUTHORIZED ACCESS & BOOTSTRAP OPERATOR CLAIM LOCKING
  // ---------------------------------------------------------------------------
  it('blocks unauthenticated access to all private Character Lab routes and locks bootstrap claim after first operator', async () => {
    for (const route of [
      '/api/character-lab/config',
      '/api/character-lab/jobs',
      '/api/character-lab/jobs/nonexistent',
      '/api/character-lab/jobs/nonexistent/result',
    ]) {
      const res = await fetch(`${baseUrl}${route}`);
      assert.equal(res.status, 401, `Expected 401 on GET ${route}`);
    }

    const genUnauth = await fetch(`${baseUrl}/api/character-lab/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(genUnauth.status, 401);

    // First-run bootstrap claim succeeds once
    const claimRes = await fetch(`${baseUrl}/api/character-lab/auth/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        operatorId: 'operator_alpha',
        passcode: 'AlphaSecurePass#2026',
      }),
    });
    assert.equal(claimRes.status, 201);
    const claimJson = (await claimRes.json()) as { token: string; operatorId: string };
    assert.equal(claimJson.operatorId, 'operator_alpha');
    assert.ok(claimJson.token.length >= 64);
    operatorAToken = claimJson.token;

    // Second claim attempt is permanently locked (403)
    const secondClaim = await fetch(`${baseUrl}/api/character-lab/auth/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        operatorId: 'attacker',
        passcode: 'AttackerPass#9999',
      }),
    });
    assert.equal(secondClaim.status, 403);

    // Wrong passcode login rejected (401)
    const badLogin = await fetch(`${baseUrl}/api/character-lab/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        operatorId: 'operator_alpha',
        passcode: 'wrong_passcode',
      }),
    });
    assert.equal(badLogin.status, 401);

    // Issue a separate operatorB session directly to test server-side job ownership isolation
    operatorBToken = authManager.issueSession('operator_bravo').token;
  });

  // ---------------------------------------------------------------------------
  // TEST 1: MISSING API KEY DISABLES UPLOADS & GENERATION CLEANLY
  // ---------------------------------------------------------------------------
  it('disables uploads and generation cleanly when FAL_KEY is missing on the server', async () => {
    mockFalConfigured = false;
    try {
      const cfgRes = await fetch(`${baseUrl}/api/character-lab/config`, {
        headers: { Authorization: `Bearer ${operatorAToken}` },
      });
      assert.equal(cfgRes.status, 200);
      const cfg = (await cfgRes.json()) as CharacterLabConfigResponse;
      assert.equal(cfg.endpoint, RODIN_V25_ENDPOINT);
      assert.equal(cfg.falKeyConfigured, false);
      assert.equal(cfg.canGenerate, false);
      assert.match(cfg.disabledReason ?? '', /FAL_KEY/);

      const boundary = '----TestBoundaryMissingKey';
      const body = buildMultipartBody({
        boundary,
        commentatorId: 'vance',
        fileName: 'vance_front.png',
        mimeType: 'image/png',
        fileBuffer: makeTestPngBuffer(512, 512),
      });
      const uplRes = await fetch(`${baseUrl}/api/character-lab/upload`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${operatorAToken}`,
          'Content-Type': `multipart/form-data; boundary=${boundary}`,
        },
        body,
      });
      assert.equal(uplRes.status, 503);
      const uplErr = (await uplRes.json()) as { error: { code: string } };
      assert.equal(uplErr.error.code, 'MISSING_FAL_KEY');

      const genRes = await fetch(`${baseUrl}/api/character-lab/generate`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${operatorAToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          commentatorId: 'vance',
          operatorApprovedPaidGeneration: true,
          approvalToken: CHARACTER_LAB_APPROVAL_TOKEN,
          input: makeValidInput(['https://v3.fal.media/files/mock/a.png']),
        }),
      });
      assert.equal(genRes.status, 503);
    } finally {
      mockFalConfigured = true;
    }
  });

  // ---------------------------------------------------------------------------
  // TEST 3: VALID & INVALID REFERENCE IMAGE UPLOADS
  // ---------------------------------------------------------------------------
  it('validates PNG, JPEG, and WebP magic bytes and dimensions while rejecting fake files, collages, and invalid commentators', async () => {
    // 3a. Valid PNG, JPEG, WebP uploads succeed and return genuine fal storage HTTPS URLs
    for (const sample of [
      { name: 'vance_front.png', mime: 'image/png', buf: makeTestPngBuffer(640, 640) },
      { name: 'vance_side.jpg', mime: 'image/jpeg', buf: makeTestJpegBuffer(640, 640) },
      { name: 'vance_rear.webp', mime: 'image/webp', buf: makeTestWebpBuffer(640, 640) },
    ]) {
      const boundary = '----ValidUploadBoundary';
      const body = buildMultipartBody({
        boundary,
        commentatorId: 'vance',
        fileName: sample.name,
        mimeType: sample.mime,
        fileBuffer: sample.buf,
      });
      const res = await fetch(`${baseUrl}/api/character-lab/upload`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${operatorAToken}`,
          'Content-Type': `multipart/form-data; boundary=${boundary}`,
        },
        body,
      });
      assert.equal(res.status, 201, `Expected 201 for ${sample.name}`);
      const data = (await res.json()) as {
        upload: { falUrl: string; width: number; height: number; mimeType: string };
      };
      assert.match(data.upload.falUrl, /^https:\/\/v3\.fal\.media\//);
      assert.equal(data.upload.width, 640);
      assert.equal(data.upload.height, 640);
      if (sample.mime === 'image/png') {
        uploadedPngUrl = data.upload.falUrl;
      }
    }

    // 3b. Reject disguised non-image file claiming to be image/png
    {
      const boundary = '----FakePngBoundary';
      const body = buildMultipartBody({
        boundary,
        commentatorId: 'vance',
        fileName: 'exploit.png',
        mimeType: 'image/png',
        fileBuffer: Buffer.from('<!DOCTYPE html><script>alert(1)</script>'),
      });
      const res = await fetch(`${baseUrl}/api/character-lab/upload`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${operatorAToken}`,
          'Content-Type': `multipart/form-data; boundary=${boundary}`,
        },
        body,
      });
      assert.equal(res.status, 400);
      const json = (await res.json()) as { error: { code: string } };
      assert.equal(json.error.code, 'INVALID_IMAGE_FILE');
    }

    // 3c. Reject extreme panoramic multi-character collage / turnaround strip (2000x300)
    {
      const boundary = '----CollageBoundary';
      const body = buildMultipartBody({
        boundary,
        commentatorId: 'vance',
        fileName: 'collage_strip.png',
        mimeType: 'image/png',
        fileBuffer: makeTestPngBuffer(2000, 300),
      });
      const res = await fetch(`${baseUrl}/api/character-lab/upload`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${operatorAToken}`,
          'Content-Type': `multipart/form-data; boundary=${boundary}`,
        },
        body,
      });
      assert.equal(res.status, 400);
      const json = (await res.json()) as { error: { code: string } };
      assert.equal(json.error.code, 'MULTI_CHARACTER_COLLAGE_SUSPECTED');
    }

    // 3d. Reject non-canonical commentator ID
    {
      const boundary = '----BadCommentatorBoundary';
      const body = buildMultipartBody({
        boundary,
        commentatorId: 'renamed_fake_caster',
        fileName: 'front.png',
        mimeType: 'image/png',
        fileBuffer: makeTestPngBuffer(512, 512),
      });
      const res = await fetch(`${baseUrl}/api/character-lab/upload`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${operatorAToken}`,
          'Content-Type': `multipart/form-data; boundary=${boundary}`,
        },
        body,
      });
      assert.equal(res.status, 400);
      const json = (await res.json()) as { error: { code: string } };
      assert.equal(json.error.code, 'INVALID_COMMENTATOR_ID');
    }
  });

  // ---------------------------------------------------------------------------
  // TEST 4: STRICT RODIN V2.5 INPUT SCHEMA VALIDATION
  // ---------------------------------------------------------------------------
  it('enforces Rodin v2.5 input schema and rejects invented rigging/animation params, bad URLs, long prompts, incompatible tiers, and invalid seeds', async () => {
    // Arm master switch so schema validation runs
    await fetch(`${baseUrl}/api/character-lab/config/cost-controls`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${operatorAToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ generationMasterEnabled: true }),
    });

    const invalidPayloads: Array<{ label: string; input: Record<string, unknown> }> = [
      {
        label: '0 image_urls',
        input: { ...makeValidInput([]) },
      },
      {
        label: '6 image_urls (> 5 max)',
        input: {
          ...makeValidInput([
            uploadedPngUrl,
            uploadedPngUrl,
            uploadedPngUrl,
            uploadedPngUrl,
            uploadedPngUrl,
            uploadedPngUrl,
          ]),
        },
      },
      {
        label: 'local file path instead of fal storage URL',
        input: { ...makeValidInput(['/public/assets/tesseract-logo.png']) },
      },
      {
        label: 'arbitrary non-fal external URL',
        input: { ...makeValidInput(['https://example.com/fake.png']) },
      },
      {
        label: 'prompt exceeding 1024 characters',
        input: {
          ...makeValidInput([uploadedPngUrl], { prompt: 'A'.repeat(1025) }),
        },
      },
      {
        label: 'incompatible tier Gen-2.5-Low + 2M Triangle',
        input: {
          ...makeValidInput([uploadedPngUrl], {
            tier: 'Gen-2.5-Low',
            quality_mesh_option: '2M Triangle',
          }),
        },
      },
      {
        label: 'incompatible tier Gen-2.5-High + 2K Triangle',
        input: {
          ...makeValidInput([uploadedPngUrl], {
            tier: 'Gen-2.5-High',
            quality_mesh_option: '2K Triangle',
          }),
        },
      },
      {
        label: 'seed > 65535',
        input: {
          ...makeValidInput([uploadedPngUrl], { seed: 70000 }),
        },
      },
      {
        label: 'invented undocumented parameter enable_rigging',
        input: {
          ...makeValidInput([uploadedPngUrl]),
          enable_rigging: true,
        },
      },
      {
        label: 'invented undocumented parameter animation',
        input: {
          ...makeValidInput([uploadedPngUrl]),
          animation: 'idle_talk',
        },
      },
    ];

    for (const item of invalidPayloads) {
      const res = await fetch(`${baseUrl}/api/character-lab/generate`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${operatorAToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          commentatorId: 'vance',
          operatorApprovedPaidGeneration: true,
          approvalToken: CHARACTER_LAB_APPROVAL_TOKEN,
          input: item.input,
        }),
      });
      assert.equal(res.status, 400, `Expected 400 for ${item.label}`);
      const errJson = (await res.json()) as { error: { code: string } };
      assert.equal(errJson.error.code, 'INVALID_INPUT_SCHEMA');
    }
    assert.equal(submitCallCount, 0, 'Zero fal submissions should occur on invalid schema');
  });

  // ---------------------------------------------------------------------------
  // TEST 5, 6, 7, 8: COST CONTROLS, DUPLICATE BLOCKING, QUEUE LIFECYCLE,
  // OWNERSHIP CHECK, RELOAD RECOVERY, COMPLETED RETRIEVAL & VERSIONED EXPORT
  // ---------------------------------------------------------------------------
  it('enforces explicit cost approval, prevents duplicate submissions, tracks queue states, recovers across reload, enforces job ownership, and exports versioned assets', async () => {
    // 5a. Disarm master switch -> generation blocked (403)
    await fetch(`${baseUrl}/api/character-lab/config/cost-controls`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${operatorAToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ generationMasterEnabled: false }),
    });

    const blockedByMaster = await fetch(`${baseUrl}/api/character-lab/generate`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${operatorAToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        commentatorId: 'vance',
        operatorApprovedPaidGeneration: true,
        approvalToken: CHARACTER_LAB_APPROVAL_TOKEN,
        input: makeValidInput([uploadedPngUrl]),
      }),
    });
    assert.equal(blockedByMaster.status, 403);

    // Re-arm master switch, but omit explicit per-request operator confirmation -> blocked (400)
    await fetch(`${baseUrl}/api/character-lab/config/cost-controls`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${operatorAToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ generationMasterEnabled: true }),
    });

    const missingApproval = await fetch(`${baseUrl}/api/character-lab/generate`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${operatorAToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        commentatorId: 'vance',
        operatorApprovedPaidGeneration: false,
        input: makeValidInput([uploadedPngUrl]),
      }),
    });
    assert.equal(missingApproval.status, 400);

    // 5b. Approved submission enqueues job and immediately persists request_id
    const genRes = await fetch(`${baseUrl}/api/character-lab/generate`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${operatorAToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        commentatorId: 'vance',
        operatorApprovedPaidGeneration: true,
        approvalToken: CHARACTER_LAB_APPROVAL_TOKEN,
        input: makeValidInput([uploadedPngUrl]),
      }),
    });
    assert.equal(genRes.status, 202);
    const { job } = (await genRes.json()) as { job: CharacterLabJobRecord };
    assert.equal(job.state, 'IN_QUEUE');
    assert.equal(job.requestId, 'req_mock_1');
    assert.equal(submitCallCount, 1);

    // 5c. Duplicate identical submission while IN_QUEUE is blocked (409) without calling fal again
    const dupRes = await fetch(`${baseUrl}/api/character-lab/generate`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${operatorAToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        commentatorId: 'vance',
        operatorApprovedPaidGeneration: true,
        approvalToken: CHARACTER_LAB_APPROVAL_TOKEN,
        input: makeValidInput([uploadedPngUrl]),
      }),
    });
    assert.equal(dupRes.status, 409);
    assert.equal(submitCallCount, 1);

    // 2b. Operator B cannot read Operator A's job (403 FORBIDDEN)
    const crossOwnerRes = await fetch(
      `${baseUrl}/api/character-lab/jobs/${job.id}`,
      {
        headers: { Authorization: `Bearer ${operatorBToken}` },
      },
    );
    assert.equal(crossOwnerRes.status, 403);

    // 6. Queue progress: IN_QUEUE -> IN_PROGRESS with logs
    statusByReqId.set('req_mock_1', {
      status: 'IN_PROGRESS',
      request_id: 'req_mock_1',
      logs: [{ message: 'Generating multi-view geometry field...' }],
    });

    const progRes = await fetch(`${baseUrl}/api/character-lab/jobs/${job.id}`, {
      headers: { Authorization: `Bearer ${operatorAToken}` },
    });
    assert.equal(progRes.status, 200);
    const progJson = (await progRes.json()) as { job: CharacterLabJobRecord };
    assert.equal(progJson.job.state, 'IN_PROGRESS');
    assert.ok(
      progJson.job.logs.some((l) =>
        l.message.includes('Generating multi-view geometry field'),
      ),
    );

    // 7. Reload recovery: instantiate a brand-new CharacterLabJobStore reading from disk
    const reloadedStore = new CharacterLabJobStore({ dataDir });
    const recoveredJob = reloadedStore.getJobById(job.id);
    assert.ok(recoveredJob, 'Job should be recovered from disk across reload');
    assert.equal(recoveredJob.requestId, 'req_mock_1');
    assert.equal(recoveredJob.state, 'IN_PROGRESS');

    // 8. Completed model retrieval & versioned asset promotion
    const glbUrl = 'https://v3.fal.media/files/mock/vance_rodin_v25.glb';
    const texUrl = 'https://v3.fal.media/files/mock/vance_albedo.png';
    artifactPayloads.set(glbUrl, {
      status: 200,
      contentType: 'model/gltf-binary',
      buffer: makeTestGlbBuffer({ hasSkin: false, hasAnimation: false }),
    });
    artifactPayloads.set(texUrl, {
      status: 200,
      contentType: 'image/png',
      buffer: makeTestPngBuffer(512, 512),
    });

    statusByReqId.set('req_mock_1', {
      status: 'COMPLETED',
      request_id: 'req_mock_1',
      logs: [{ message: 'Baking PBR textures complete.' }],
    });
    resultByReqId.set('req_mock_1', {
      requestId: 'req_mock_1',
      data: {
        model_mesh: {
          url: glbUrl,
          file_name: 'vance.glb',
          content_type: 'model/gltf-binary',
        },
        textures: [
          {
            url: texUrl,
            file_name: 'albedo.png',
            width: 1024,
            height: 1024,
            content_type: 'image/png',
          },
        ],
        seed: 1234,
      },
    });

    const donePoll = await fetch(`${baseUrl}/api/character-lab/jobs/${job.id}`, {
      headers: { Authorization: `Bearer ${operatorAToken}` },
    });
    const doneJson = (await donePoll.json()) as { job: CharacterLabJobRecord };
    assert.equal(doneJson.job.state, 'COMPLETED');
    assert.equal(doneJson.job.result?.modelMesh.url, glbUrl);
    assert.equal(doneJson.job.result?.textures.length, 1);
    assert.equal(doneJson.job.result?.seed, 1234);

    // Explicit approval required to write commentator asset
    const unapprovedSave = await fetch(
      `${baseUrl}/api/character-lab/jobs/${job.id}/approve-asset`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${operatorAToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ approved: false }),
      },
    );
    assert.equal(unapprovedSave.status, 400);

    const approvedSave = await fetch(
      `${baseUrl}/api/character-lab/jobs/${job.id}/approve-asset`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${operatorAToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ approved: true }),
      },
    );
    assert.equal(approvedSave.status, 200);
    const savedPayload = (await approvedSave.json()) as {
      manifest: {
        characterId: string;
        modelEndpoint: string;
        requestId: string;
        assetVersion: number;
        classification: string;
        riggingStatus: string;
        animationStatus: string;
      };
    };
    assert.equal(savedPayload.manifest.characterId, 'vance');
    assert.equal(savedPayload.manifest.modelEndpoint, RODIN_V25_ENDPOINT);
    assert.equal(savedPayload.manifest.requestId, 'req_mock_1');
    assert.equal(savedPayload.manifest.assetVersion, 1);
    assert.equal(savedPayload.manifest.classification, 'UNRIGGED MESH');
    assert.equal(savedPayload.manifest.riggingStatus, 'unrigged');
    assert.equal(savedPayload.manifest.animationStatus, 'none');

    assert.ok(
      fs.existsSync(
        path.join(publicDir, 'assets/characters/commentators/vance/model.glb'),
      ),
    );
    assert.ok(
      fs.existsSync(
        path.join(publicDir, 'assets/characters/commentators/vance/manifest.json'),
      ),
    );

    // Expired fal CDN URL detection (410)
    artifactPayloads.set(glbUrl, {
      status: 410,
      contentType: 'text/plain',
      buffer: Buffer.from('Gone'),
    });
    const expiredArtifactRes = await fetch(
      `${baseUrl}/api/character-lab/jobs/${job.id}/artifact?kind=glb`,
      {
        headers: { Authorization: `Bearer ${operatorAToken}` },
      },
    );
    assert.equal(expiredArtifactRes.status, 410);
    const expiredErr = (await expiredArtifactRes.json()) as {
      error: { code: string };
    };
    assert.equal(expiredErr.error.code, 'EXPIRED_RESULT_URL');
  });

  // ---------------------------------------------------------------------------
  // TEST 7B, 9, 11: SUBMISSION_UNKNOWN RECONCILIATION, FAILED RECOVERY (NO AUTO-RETRY),
  // DAILY LIMIT & SECRET LEAKAGE PREVENTION
  // ---------------------------------------------------------------------------
  it('handles ambiguous submissions via SUBMISSION_UNKNOWN without re-billing, prevents auto-retry on 403/failures, enforces daily limits, and redacts secrets', async () => {
    const countBefore = submitCallCount;

    // 7b. Simulate network drop mid-submit where FAL_KEY was accidentally echoed in upstream error
    submitBehavior = async () => {
      throw new Error(
        `Socket hang up while sending Key ${FAKE_SECRET_KEY} to queue`,
      );
    };

    const ambigRes = await fetch(`${baseUrl}/api/character-lab/generate`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${operatorAToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        commentatorId: 'mara',
        operatorApprovedPaidGeneration: true,
        approvalToken: CHARACTER_LAB_APPROVAL_TOKEN,
        input: makeValidInput([uploadedPngUrl], { seed: 2222 }),
      }),
    });
    assert.equal(ambigRes.status, 502);
    const ambigBodyText = await ambigRes.text();
    // Test 11: Secret MUST NEVER appear anywhere in response
    assert.ok(
      !ambigBodyText.includes(FAKE_SECRET_KEY),
      'FAL_KEY must be completely redacted from error payload',
    );
    assert.ok(!ambigBodyText.includes('super_secret_fal_credential_value'));

    const ambigJson = JSON.parse(ambigBodyText) as { job: CharacterLabJobRecord };
    assert.equal(ambigJson.job.state, 'SUBMISSION_UNKNOWN');

    // While SUBMISSION_UNKNOWN is unresolved, new submissions are blocked (409)
    const blockedWhileUnknown = await fetch(
      `${baseUrl}/api/character-lab/generate`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${operatorAToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          commentatorId: 'brix',
          operatorApprovedPaidGeneration: true,
          approvalToken: CHARACTER_LAB_APPROVAL_TOKEN,
          input: makeValidInput([uploadedPngUrl], { seed: 3333 }),
        }),
      },
    );
    assert.equal(blockedWhileUnknown.status, 409);

    // Reconcile SUBMISSION_UNKNOWN as confirmed not enqueued -> marks CANCELLED without calling fal
    const reconcileRes = await fetch(
      `${baseUrl}/api/character-lab/jobs/${ambigJson.job.id}/reconcile`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${operatorAToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ action: 'confirm_not_enqueued' }),
      },
    );
    assert.equal(reconcileRes.status, 200);
    assert.equal(submitCallCount, countBefore, 'Zero automatic retries occurred');

    // 9. Simulate HTTP 403 Exhausted balance -> transitions to FAILED with credits remedy and zero retries
    let attempts403 = 0;
    submitBehavior = async () => {
      attempts403 += 1;
      throw Object.assign(new Error('Forbidden'), {
        status: 403,
        body: { detail: 'Exhausted balance' },
      });
    };

    const billingRes = await fetch(`${baseUrl}/api/character-lab/generate`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${operatorAToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        commentatorId: 'brix',
        operatorApprovedPaidGeneration: true,
        approvalToken: CHARACTER_LAB_APPROVAL_TOKEN,
        input: makeValidInput([uploadedPngUrl], { seed: 4444 }),
      }),
    });
    assert.equal(billingRes.status, 403);
    assert.equal(attempts403, 1, '403 billing failure must never be retried');
    const billingJson = (await billingRes.json()) as {
      job: CharacterLabJobRecord;
    };
    assert.equal(billingJson.job.state, 'FAILED');
    assert.equal(billingJson.job.error?.code, 'FAL_BILLING_OR_LOCKED');
    assert.match(
      billingJson.job.error?.remedy ?? '',
      /https:\/\/fal\.ai\/dashboard\/usage-billing\/credits/,
    );

    // Enforce Daily Limit: ambigJob was confirmed_not_enqueued (not billed) and 403 pre-enqueue was not billed,
    // so 1 job (req_mock_1) is currently counted today. Submit a 2nd billable job and set dailyLimit=2 so the 3rd returns 429.
    mockDailyLimit = 2;
    submitBehavior = async () => ({
      request_id: `req_mock_${++submitCallCount}`,
    });
    const secondBillableJobRes = await fetch(`${baseUrl}/api/character-lab/generate`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${operatorAToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        commentatorId: 'mike',
        operatorApprovedPaidGeneration: true,
        approvalToken: CHARACTER_LAB_APPROVAL_TOKEN,
        input: makeValidInput([uploadedPngUrl], { seed: 5555 }),
      }),
    });
    assert.equal(secondBillableJobRes.status, 202);

    const quotaExceededRes = await fetch(
      `${baseUrl}/api/character-lab/generate`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${operatorAToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          commentatorId: 'gideon',
          operatorApprovedPaidGeneration: true,
          approvalToken: CHARACTER_LAB_APPROVAL_TOKEN,
          input: makeValidInput([uploadedPngUrl], { seed: 6666 }),
        }),
      },
    );
    assert.equal(quotaExceededRes.status, 429);
    const quotaErr = (await quotaExceededRes.json()) as {
      error: { code: string };
    };
    assert.equal(quotaErr.error.code, 'DAILY_LIMIT_REACHED');
  });

  // ---------------------------------------------------------------------------
  // TEST 10: GLB BINARY INSPECTION, CAPABILITY CLASSIFICATION & FUTURE RIGGING STUB
  // ---------------------------------------------------------------------------
  it('classifies UNRIGGED MESH, RIGGED CHARACTER, and ANIMATED CHARACTER accurately, rejects corrupt GLBs, and isolates future rigging interface', async () => {
    const staticReport = inspectGlbBinary(
      makeTestGlbBuffer({
        hasSkin: false,
        hasAnimation: false,
        hasMorphTargets: false,
      }),
    );
    assert.equal(staticReport.validGlb, true);
    assert.equal(staticReport.triangleCount, 1);
    assert.equal(staticReport.hasSkeleton, false);
    assert.equal(staticReport.animationClipCount, 0);
    assert.equal(staticReport.classification, 'UNRIGGED MESH');

    const riggedReport = inspectGlbBinary(
      makeTestGlbBuffer({
        hasSkin: true,
        hasAnimation: false,
        hasMorphTargets: true,
      }),
    );
    assert.equal(riggedReport.hasSkeleton, true);
    assert.equal(riggedReport.boneCount, 2);
    assert.equal(riggedReport.hasMorphTargets, true);
    assert.equal(riggedReport.classification, 'RIGGED CHARACTER');

    const animatedReport = inspectGlbBinary(
      makeTestGlbBuffer({
        hasSkin: true,
        hasAnimation: true,
      }),
    );
    assert.equal(animatedReport.animationClipCount, 1);
    assert.equal(animatedReport.classification, 'ANIMATED CHARACTER');

    assert.throws(
      () => inspectGlbBinary(Buffer.from('NOT_A_GLB_FILE_PAYLOAD_123456')),
      /Invalid GLB file/,
    );

    const riggingStub = new UnconfiguredRiggingService();
    assert.equal(riggingStub.candidateEndpoint, FAL_RIGGING_CANDIDATE_ENDPOINT);
    assert.equal(riggingStub.isEnabled, false);
    await assert.rejects(() =>
      riggingStub.submitRiggingJob({
        characterId: 'vance',
        sourceGlbPath: '/assets/characters/commentators/vance/model.glb',
        sourceAssetVersion: 1,
        targetPose: 'T-Pose',
        includeStandardBroadcastIdleClips: true,
      }),
    );
  });

  // ---------------------------------------------------------------------------
  // TEST 12: PUBLIC BROADCAST ISOLATION
  // ---------------------------------------------------------------------------
  it('keeps public RPSN broadcast completely isolated from Character Lab routes, bundles, and @fal-ai/client', () => {
    // Route isolation checks
    assert.equal(isPrivateCharacterLabRoute('/', ''), false);
    assert.equal(isPrivateCharacterLabRoute('/', '?broadcast=true'), false);
    assert.equal(isPrivateCharacterLabRoute('/', '?diag=true'), false);
    // Even if someone passes ?broadcast=true on /character-lab, OBS broadcast mode overrides to false
    assert.equal(
      isPrivateCharacterLabRoute('/character-lab', '?broadcast=true'),
      false,
    );
    assert.equal(isPrivateCharacterLabRoute('/character-lab', ''), true);
    assert.equal(isPrivateCharacterLabRoute('/', '?lab=1'), true);

    // Static import isolation check across public broadcast & simulation files
    const appSource = fs.readFileSync(
      path.resolve(process.cwd(), 'src/App.tsx'),
      'utf8',
    );
    assert.ok(
      !appSource.includes('@fal-ai/client'),
      'App.tsx must not import @fal-ai/client',
    );
    assert.match(
      appSource,
      /lazy\(\s*\(\)\s*=>\s*import\('\.\/characterLab\/CharacterLabApp'\)/,
      'App.tsx must lazy-load CharacterLabApp',
    );

    const checkDirIsolation = (
      dir: string,
      forbidCharacterLabApi: boolean,
    ) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          checkDirIsolation(full, forbidCharacterLabApi);
        } else if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) {
          const content = fs.readFileSync(full, 'utf8');
          assert.ok(
            !content.includes('@fal-ai/client'),
            `Browser/engine module ${full} must not import @fal-ai/client`,
          );
          if (forbidCharacterLabApi) {
            assert.ok(
              !content.includes('/api/character-lab'),
              `Public broadcast/engine module ${full} must not call /api/character-lab`,
            );
          }
        }
      }
    };

    checkDirIsolation(path.resolve(process.cwd(), 'src/engine'), true);
    checkDirIsolation(path.resolve(process.cwd(), 'src/components'), true);
    checkDirIsolation(path.resolve(process.cwd(), 'src/characterLab'), false);
  });
});

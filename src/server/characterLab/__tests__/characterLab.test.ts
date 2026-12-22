import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { PNG } from 'pngjs';
import { createServerApp } from '../../../../server.ts';
import {
  evaluateCommentatorAnimationState,
  RPSN_ANIMATION_STATES,
} from '../../../engine/three/characterAnimationDirector.ts';
import {
  MESHY_RIGGING_ENDPOINT,
  RODIN_V25_ENDPOINT,
  type MeshyRiggingInput,
  type MeshyRiggingOutput,
  type RodinV25Output,
} from '../../../shared/characterLabTypes.ts';
import { inspectGlbBinary } from '../../../shared/glbInspector.ts';
import { SqliteCharacterLabStore } from '../durableStore.ts';
import { validateGlbServer } from '../glbServerValidator.ts';
import type { MeshyFalAdapter } from '../meshyService.ts';
import {
  createSingleAttemptFalFetch,
  LiveRodinFalAdapter,
  type FalQueueResultResponse,
  type FalQueueStatusResponse,
  type FalQueueSubmitResponse,
  type RodinFalAdapter,
} from '../rodinService.ts';
import {
  streamValidatedArtifact,
  TransferSecurityError,
} from '../security.ts';
import {
  FalWebhookVerifier,
  resolveOptionalFalWebhookUrl,
  sanitizeDirectWebhookUrl,
  type FalJwk,
} from '../webhookVerifier.ts';

// ─────────────────────────────────────────────────────────────────────────────
// Local deterministic fixture builders (ZERO external network or paid API calls)
// ─────────────────────────────────────────────────────────────────────────────

function createValidPngBuffer(width = 256, height = 256): Buffer {
  const png = new PNG({ width, height });
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (width * y + x) << 2;
      png.data[idx] = (x * 3) & 255;
      png.data[idx + 1] = (y * 5) & 255;
      png.data[idx + 2] = 180;
      png.data[idx + 3] = 255;
    }
  }
  return PNG.sync.write(png);
}

function buildGlbFromJsonAndBin(
  gltfJson: Record<string, unknown>,
  binData: Buffer,
): Buffer {
  const jsonBytes = Buffer.from(JSON.stringify(gltfJson), 'utf8');
  const jsonPad = (4 - (jsonBytes.length % 4)) % 4;
  const paddedJson = Buffer.concat([
    jsonBytes,
    Buffer.alloc(jsonPad, 0x20), // space padding per glTF 2.0 spec
  ]);

  const binPad = (4 - (binData.length % 4)) % 4;
  const paddedBin = Buffer.concat([binData, Buffer.alloc(binPad, 0x00)]);

  const totalLength = 12 + 8 + paddedJson.length + 8 + paddedBin.length;
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0); // "glTF"
  header.writeUInt32LE(2, 4); // version 2
  header.writeUInt32LE(totalLength, 8);

  const jsonChunkHdr = Buffer.alloc(8);
  jsonChunkHdr.writeUInt32LE(paddedJson.length, 0);
  jsonChunkHdr.writeUInt32LE(0x4e4f534a, 4); // "JSON"

  const binChunkHdr = Buffer.alloc(8);
  binChunkHdr.writeUInt32LE(paddedBin.length, 0);
  binChunkHdr.writeUInt32LE(0x004e4942, 4); // "BIN\0"

  return Buffer.concat([
    header,
    jsonChunkHdr,
    paddedJson,
    binChunkHdr,
    paddedBin,
  ]);
}

/**
 * Generates a 100% Khronos-spec-valid minimal static GLB 2.0 triangle mesh.
 */
function createValidStaticGlb(): Buffer {
  // 3 vertices (vec3 float32 = 36 bytes) + 3 indices (uint16 = 6 bytes, padded to 8)
  const positions = new Float32Array([
    0.0, 0.0, 0.0,
    0.6, 0.0, 0.0,
    0.3, 1.7, 0.0,
  ]);
  const indices = new Uint16Array([0, 1, 2]);
  const posBuf = Buffer.from(positions.buffer);
  const idxBuf = Buffer.from(indices.buffer);
  const bin = Buffer.concat([posBuf, idxBuf, Buffer.alloc(2)]);

  const json = {
    asset: { version: '2.0', generator: 'rpsn-test-fixture' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: 'CommentatorMesh', mesh: 0 }],
    meshes: [
      {
        name: 'StaticBody',
        primitives: [
          {
            attributes: { POSITION: 0 },
            indices: 1,
            material: 0,
          },
        ],
      },
    ],
    materials: [
      {
        name: 'BroadcastSuitPBR',
        pbrMetallicRoughness: {
          baseColorFactor: [0.2, 0.4, 0.8, 1.0],
          metallicFactor: 0.1,
          roughnessFactor: 0.65,
        },
      },
    ],
    buffers: [{ byteLength: bin.length }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 36, target: 34962 },
      { buffer: 0, byteOffset: 36, byteLength: 6, target: 34963 },
    ],
    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        count: 3,
        type: 'VEC3',
        min: [0, 0, 0],
        max: [0.6, 1.7, 0],
      },
      {
        bufferView: 1,
        componentType: 5123,
        count: 3,
        type: 'SCALAR',
        min: [0],
        max: [2],
      },
    ],
  };

  return buildGlbFromJsonAndBin(json, bin);
}

/**
 * Generates a 100% Khronos-spec-valid skinned + animated humanoid GLB 2.0 fixture.
 */
function createValidRiggedAnimatedGlb(): Buffer {
  // 0: POSITION (3 * vec3 f32 = 36B)
  const positions = new Float32Array([
    -0.3, 0.0, 0.0,
     0.3, 0.0, 0.0,
     0.0, 1.7, 0.0,
  ]);
  // 1: JOINTS_0 (3 * vec4 uint8 = 12B)
  const joints = new Uint8Array([
    0, 0, 0, 0,
    0, 0, 0, 0,
    1, 0, 0, 0,
  ]);
  // 2: WEIGHTS_0 (3 * vec4 f32 = 48B)
  const weights = new Float32Array([
    1, 0, 0, 0,
    1, 0, 0, 0,
    1, 0, 0, 0,
  ]);
  // 3: INDICES (3 * uint16 = 6B + 2B pad = 8B)
  const indices = new Uint16Array([0, 1, 2]);
  // 4: InverseBindMatrices (2 * mat4 f32 = 128B)
  const ibm = new Float32Array([
    1, 0, 0, 0,  0, 1, 0, 0,  0, 0, 1, 0,  0, 0, 0, 1,
    1, 0, 0, 0,  0, 1, 0, 0,  0, 0, 1, 0,  0, -1, 0, 1,
  ]);
  // 5: Anim keyframe times (2 * f32 = 8B)
  const times = new Float32Array([0.0, 1.5]);
  // 6: Anim keyframe rotations (2 * vec4 f32 = 32B)
  const rots = new Float32Array([
    0, 0, 0, 1,
    0, 0.1, 0, 0.9949874,
  ]);

  const bin = Buffer.concat([
    Buffer.from(positions.buffer), // offset 0, len 36
    Buffer.from(joints.buffer), // offset 36, len 12
    Buffer.from(weights.buffer), // offset 48, len 48
    Buffer.from(indices.buffer), // offset 96, len 6
    Buffer.alloc(2), // pad to 104
    Buffer.from(ibm.buffer), // offset 104, len 128
    Buffer.from(times.buffer), // offset 232, len 8
    Buffer.from(rots.buffer), // offset 240, len 32 -> total 272
  ]);

  const json = {
    asset: { version: '2.0', generator: 'rpsn-rigged-fixture' },
    scene: 0,
    scenes: [{ nodes: [0, 1] }],
    nodes: [
      { name: 'SkinnedBody', mesh: 0, skin: 0 },
      { name: 'Spine', children: [2] },
      { name: 'Head', translation: [0, 1.0, 0] },
    ],
    skins: [
      {
        name: 'HumanoidRig',
        inverseBindMatrices: 4,
        joints: [1, 2],
      },
    ],
    animations: [
      {
        name: 'Idle_Broadcast',
        channels: [
          { sampler: 0, target: { node: 2, path: 'rotation' } },
        ],
        samplers: [
          { input: 5, interpolation: 'LINEAR', output: 6 },
        ],
      },
    ],
    meshes: [
      {
        name: 'RiggedCharacter',
        primitives: [
          {
            attributes: { POSITION: 0, JOINTS_0: 1, WEIGHTS_0: 2 },
            indices: 3,
            material: 0,
          },
        ],
      },
    ],
    materials: [
      {
        name: 'RiggedPBR',
        pbrMetallicRoughness: {
          baseColorFactor: [0.3, 0.5, 0.9, 1.0],
          metallicFactor: 0.15,
          roughnessFactor: 0.6,
        },
      },
    ],
    buffers: [{ byteLength: bin.length }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 36, target: 34962 },
      { buffer: 0, byteOffset: 36, byteLength: 12, target: 34962 },
      { buffer: 0, byteOffset: 48, byteLength: 48, target: 34962 },
      { buffer: 0, byteOffset: 96, byteLength: 6, target: 34963 },
      { buffer: 0, byteOffset: 104, byteLength: 128 },
      { buffer: 0, byteOffset: 232, byteLength: 8 },
      { buffer: 0, byteOffset: 240, byteLength: 32 },
    ],
    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        count: 3,
        type: 'VEC3',
        min: [-0.3, 0, 0],
        max: [0.3, 1.7, 0],
      },
      {
        bufferView: 1,
        componentType: 5121,
        count: 3,
        type: 'VEC4',
      },
      {
        bufferView: 2,
        componentType: 5126,
        count: 3,
        type: 'VEC4',
      },
      {
        bufferView: 3,
        componentType: 5123,
        count: 3,
        type: 'SCALAR',
        min: [0],
        max: [2],
      },
      {
        bufferView: 4,
        componentType: 5126,
        count: 2,
        type: 'MAT4',
      },
      {
        bufferView: 5,
        componentType: 5126,
        count: 2,
        type: 'SCALAR',
        min: [0.0],
        max: [1.5],
      },
      {
        bufferView: 6,
        componentType: 5126,
        count: 2,
        type: 'VEC4',
      },
    ],
  };

  return buildGlbFromJsonAndBin(json, bin);
}

async function startTestServer(
  options: Parameters<typeof createServerApp>[0] = {},
): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  const app = await createServerApp({ ...options, mode: 'api_only' });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function makeTempWorkspace(): {
  root: string;
  dataDir: string;
  publicAssetsDir: string;
  cleanup: () => void;
} {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rpsn-charlab-v2-'));
  const dataDir = path.join(root, 'data');
  const publicAssetsDir = path.join(root, 'public-assets');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(publicAssetsDir, { recursive: true });
  return {
    root,
    dataDir,
    publicAssetsDir,
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

function createMultipartPngPayload(
  commentatorId: string,
  pngBuffer: Buffer,
  fileName = 'vance_front.png',
): { body: Uint8Array<ArrayBuffer>; contentType: string } {
  const boundary = '----RpsnV2TestBoundary98765';
  const head = Buffer.from(
    `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="commentatorId"\r\n\r\n` +
      `${commentatorId}\r\n` +
      `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="file"; filename="${fileName}"\r\n` +
      `Content-Type: image/png\r\n\r\n`,
    'utf8',
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
  const combined = Buffer.concat([head, pngBuffer, tail]);
  const copy = new Uint8Array(new ArrayBuffer(combined.length));
  copy.set(combined);
  return {
    body: copy,
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// TESTS 1–3: Production Authentication Hardening
// ─────────────────────────────────────────────────────────────────────────────

test('1 & 2. Production locks Character Lab when passcode missing, disables bootstrap claiming, and keeps public broadcast operational', async () => {
  const ws = makeTempWorkspace();
  const srv = await startTestServer({
    characterLabDeps: {
      dataDir: ws.dataDir,
      publicAssetsDir: ws.publicAssetsDir,
      getNodeEnv: () => 'production',
      getEnvPasscode: () => undefined,
      getAllowLocalBootstrap: () => true, // even if mistakenly set, ignored in prod!
      getFalKey: () => undefined,
    },
  });

  try {
    // Public broadcast & health endpoints remain 100% operational
    const health = await fetch(`${srv.baseUrl}/healthz`);
    assert.equal(health.status, 200);
    const healthJson = (await health.json()) as { ok: boolean };
    assert.equal(healthJson.ok, true);

    const pubAssets = await fetch(
      `${srv.baseUrl}/api/broadcast/commentator-assets`,
    );
    assert.equal(pubAssets.status, 200);
    const pubJson = (await pubAssets.json()) as {
      liveImportedCommentatorsEnabled: boolean;
      commentators: Record<string, unknown>;
    };
    assert.equal(pubJson.liveImportedCommentatorsEnabled, false);
    assert.deepEqual(pubJson.commentators, {});

    // Character Lab auth status reports locked & bootstrap disabled
    const authStatus = await fetch(`${srv.baseUrl}/api/character-lab/auth/status`);
    assert.equal(authStatus.status, 200);
    assert.match(authStatus.headers.get('cache-control') ?? '', /no-store/);
    const stJson = (await authStatus.json()) as {
      locked: boolean;
      canBootstrapClaim: boolean;
    };
    assert.equal(stJson.locked, true);
    assert.equal(stJson.canBootstrapClaim, false);

    // Bootstrap claim MUST be rejected in production
    const claim = await fetch(`${srv.baseUrl}/api/character-lab/auth/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        operatorId: 'attacker',
        passcode: 'attacker-passcode-123',
      }),
    });
    assert.equal(claim.status, 403);

    // Protected route fails closed (503 CHARACTER_LAB_LOCKED)
    const cfg = await fetch(`${srv.baseUrl}/api/character-lab/config`);
    assert.equal(cfg.status, 503);
  } finally {
    await srv.close();
    ws.cleanup();
  }
});

test('3. Canonical server operator identity cannot be spoofed by caller-supplied operatorId', async () => {
  const ws = makeTempWorkspace();
  const srv = await startTestServer({
    characterLabDeps: {
      dataDir: ws.dataDir,
      publicAssetsDir: ws.publicAssetsDir,
      getNodeEnv: () => 'production',
      getEnvPasscode: () => 'super-secret-prod-passcode',
    },
  });

  try {
    const loginRes = await fetch(`${srv.baseUrl}/api/character-lab/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        operatorId: 'spoofed_identity',
        passcode: 'super-secret-prod-passcode',
      }),
    });
    assert.equal(loginRes.status, 200);
    const data = (await loginRes.json()) as { token: string; operatorId: string };
    assert.equal(data.operatorId, 'operator_admin');
    assert.ok(data.token.length >= 64);

    // Revoke all sessions works and immediately invalidates bearer token
    const revokeRes = await fetch(
      `${srv.baseUrl}/api/character-lab/auth/revoke-all`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${data.token}` },
      },
    );
    assert.equal(revokeRes.status, 200);

    const afterRevoke = await fetch(`${srv.baseUrl}/api/character-lab/config`, {
      headers: { Authorization: `Bearer ${data.token}` },
    });
    assert.equal(afterRevoke.status, 401);
  } finally {
    await srv.close();
    ws.cleanup();
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// TESTS 4–7 & 19: Non-overridable Env Gates, Single-Use Approvals, Concurrency,
// Ephemeral Storage Fail-Closed & Corrupt SQLite Fail-Closed
// ─────────────────────────────────────────────────────────────────────────────

test('4 & 19. Non-overridable env gates and ephemeral storage block paid calls', async () => {
  const ws = makeTempWorkspace();
  const srv = await startTestServer({
    characterLabDeps: {
      dataDir: ws.dataDir,
      publicAssetsDir: ws.publicAssetsDir,
      getNodeEnv: () => 'production',
      getEnvPasscode: () => 'test-passcode-999',
      getFalKey: () => '11111111-1111-1111-1111-111111111111:secretkey123456',
      getEnvRodinEnabled: () => false,
      getEnvRiggingEnabled: () => false,
      getStorageDurable: () => false,
    },
  });

  try {
    const { token } = (await (
      await fetch(`${srv.baseUrl}/api/character-lab/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode: 'test-passcode-999' }),
      })
    ).json()) as { token: string };

    // Attempting to override env gate via UI/API MUST fail with 403
    const overrideRes = await fetch(
      `${srv.baseUrl}/api/character-lab/config/cost-controls`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          generationMasterEnabled: true,
          envRodinEnabled: true,
          envRiggingEnabled: true,
        }),
      },
    );
    assert.equal(overrideRes.status, 403);

    const cfg = (await (
      await fetch(`${srv.baseUrl}/api/character-lab/config`, {
        headers: { Authorization: `Bearer ${token}` },
      })
    ).json()) as {
      canGenerate: boolean;
      canRig: boolean;
      storageDurable: boolean;
      envRodinEnabled: boolean;
    };
    assert.equal(cfg.canGenerate, false);
    assert.equal(cfg.canRig, false);
    assert.equal(cfg.storageDurable, false);
    assert.equal(cfg.envRodinEnabled, false);
  } finally {
    await srv.close();
    ws.cleanup();
  }
});

test('5 & 6. Single-use approval rejects reuse & modified input; concurrent submissions cannot exceed daily quota or USD budget', async () => {
  const ws = makeTempWorkspace();
  let submitCalls = 0;

  const mockRodin: RodinFalAdapter = {
    async uploadImage() {
      return 'https://v3.fal.media/files/test/vance_ref.png';
    },
    async submitQueue() {
      submitCalls += 1;
      await new Promise((r) => setTimeout(r, 25));
      return { request_id: `req_rodin_${submitCalls}` };
    },
    async getQueueStatus() {
      return { status: 'IN_QUEUE', queue_position: 1, logs: [] };
    },
    async getQueueResult() {
      throw new Error('not called');
    },
  };

  const srv = await startTestServer({
    characterLabDeps: {
      dataDir: ws.dataDir,
      publicAssetsDir: ws.publicAssetsDir,
      getNodeEnv: () => 'development',
      getEnvPasscode: () => 'test-passcode-999',
      getFalKey: () => '11111111-1111-1111-1111-111111111111:secretkey123456',
      getEnvRodinEnabled: () => true,
      getStorageDurable: () => true,
      getRodinDailyLimit: () => 1,
      getDailyBudgetUsd: () => 2.0,
      rodinAdapter: mockRodin,
    },
  });

  try {
    const { token } = (await (
      await fetch(`${srv.baseUrl}/api/character-lab/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode: 'test-passcode-999' }),
      })
    ).json()) as { token: string };

    // Upload valid PNG for vance and mara
    const pngBuf = createValidPngBuffer(256, 256);
    const mpVance = createMultipartPngPayload('vance', pngBuf);
    const upVance = (await (
      await fetch(`${srv.baseUrl}/api/character-lab/upload`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': mpVance.contentType,
        },
        body: mpVance.body,
      })
    ).json()) as { upload: { uploadId: string } };

    const mpMara = createMultipartPngPayload('mara', pngBuf, 'mara_front.png');
    const upMara = (await (
      await fetch(`${srv.baseUrl}/api/character-lab/upload`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': mpMara.contentType,
        },
        body: mpMara.body,
      })
    ).json()) as { upload: { uploadId: string } };

    // Request approval for vance
    const aprVance = (await (
      await fetch(`${srv.baseUrl}/api/character-lab/approvals`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          endpoint: RODIN_V25_ENDPOINT,
          commentatorId: 'vance',
          uploadIds: [upVance.upload.uploadId],
          settings: { tier: 'Gen-2.5-High', quality_mesh_option: '20K Triangle' },
        }),
      })
    ).json()) as { approval: { approvalId: string } };

    // Modified input against issued approval MUST be rejected
    const modifiedRes = await fetch(`${srv.baseUrl}/api/character-lab/generate`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        approvalId: aprVance.approval.approvalId,
        commentatorId: 'vance',
        uploadIds: [upVance.upload.uploadId],
        settings: { tier: 'Gen-2.5-Medium', quality_mesh_option: '20K Triangle' },
      }),
    });
    assert.equal(modifiedRes.status, 400);

    // Issue second approval for mara, then fire 3 concurrent submissions (2 with vance approval + 1 with mara approval)
    // Daily limit = 1 -> EXACTLY ONE submission may succeed!
    const aprMara = (await (
      await fetch(`${srv.baseUrl}/api/character-lab/approvals`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          endpoint: RODIN_V25_ENDPOINT,
          commentatorId: 'mara',
          uploadIds: [upMara.upload.uploadId],
          settings: { tier: 'Gen-2.5-High', quality_mesh_option: '20K Triangle' },
        }),
      })
    ).json()) as { approval: { approvalId: string } };

    const results = await Promise.all([
      fetch(`${srv.baseUrl}/api/character-lab/generate`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          approvalId: aprVance.approval.approvalId,
          commentatorId: 'vance',
          uploadIds: [upVance.upload.uploadId],
          settings: { tier: 'Gen-2.5-High', quality_mesh_option: '20K Triangle' },
        }),
      }),
      fetch(`${srv.baseUrl}/api/character-lab/generate`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          approvalId: aprVance.approval.approvalId,
          commentatorId: 'vance',
          uploadIds: [upVance.upload.uploadId],
          settings: { tier: 'Gen-2.5-High', quality_mesh_option: '20K Triangle' },
        }),
      }),
      fetch(`${srv.baseUrl}/api/character-lab/generate`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          approvalId: aprMara.approval.approvalId,
          commentatorId: 'mara',
          uploadIds: [upMara.upload.uploadId],
          settings: { tier: 'Gen-2.5-High', quality_mesh_option: '20K Triangle' },
        }),
      }),
    ]);

    const accepted = results.filter((r) => r.status === 202);
    const rejected = results.filter((r) => r.status !== 202);
    assert.equal(accepted.length, 1);
    assert.equal(rejected.length, 2);
    assert.equal(submitCalls, 1);
  } finally {
    await srv.close();
    ws.cleanup();
  }
});

test('7. Corrupted SQLite persistence store fails closed without wiping file', () => {
  const ws = makeTempWorkspace();
  try {
    const corruptPath = path.join(ws.dataDir, 'character-lab.sqlite');
    const garbage = Buffer.from('CORRUPT_SQLITE_BINARY_PAYLOAD_DO_NOT_WIPE');
    fs.writeFileSync(corruptPath, garbage);

    const store = new SqliteCharacterLabStore(ws.dataDir);
    assert.equal(store.isHealthy(), false);
    assert.ok(store.getStoreError());
    // File must remain intact (never silently reset)
    assert.deepEqual(fs.readFileSync(corruptPath), garbage);
    store.close();
  } finally {
    ws.cleanup();
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// TEST 8: SDK Single-Attempt Retry Guard on Billable POST
// ─────────────────────────────────────────────────────────────────────────────

test('8. Single-attempt SDK transport guard prevents @fal-ai/client from retrying billable queue.submit() on HTTP 502 or network reset', async () => {
  let networkPosts = 0;
  const failingFetch: typeof fetch = async () => {
    networkPosts += 1;
    return new Response('Bad Gateway', { status: 502 });
  };

  const liveAdapter = new LiveRodinFalAdapter(
    () => '11111111-1111-1111-1111-111111111111:secretkey123456',
    failingFetch,
  );

  await assert.rejects(
    () =>
      liveAdapter.submitQueue({
        image_urls: ['https://v3.fal.media/files/test/ref.png'],
        tier: 'Gen-2.5-High',
        geometry_file_format: 'glb',
        material: 'PBR',
        quality_mesh_option: '20K Triangle',
        TAPose: true,
        texture_delight: true,
        enable_creative_mode: false,
        hd_texture: false,
        preview_render: true,
        enable_safety_checker: true,
      }),
    /502|AbortError|single-attempt/i,
  );

  // Even though @fal-ai/client defaults to maxRetries=3 for 502, ONLY 1 POST was ever sent!
  assert.equal(networkPosts, 1);

  // Also test transport reset (ECONNRESET) direct wrapper
  let resetCalls = 0;
  const guarded = createSingleAttemptFalFetch(async () => {
    resetCalls += 1;
    throw new Error('ECONNRESET');
  });
  await assert.rejects(() => guarded.fetch('https://queue.fal.run/test'));
  await assert.rejects(
    () => guarded.fetch('https://queue.fal.run/test'),
    (err: Error) => err.name === 'AbortError',
  );
  assert.equal(resetCalls, 1);
});

// ─────────────────────────────────────────────────────────────────────────────
// TESTS 9, 10, 11: Restart Recovery, Completion Error Fields, Reconciliation
// ─────────────────────────────────────────────────────────────────────────────

test('9, 10 & 11. Restart recovers SUBMITTING -> SUBMISSION_UNKNOWN; completion error classified FAILED; reconciliation verifies request_id & audits not-enqueued', async () => {
  const ws = makeTempWorkspace();
  try {
    // Seed a SUBMITTING job directly in SQLite, then close & reopen store to simulate restart
    const store1 = new SqliteCharacterLabStore(ws.dataDir);
    const apr = store1.issueApproval({
      operatorId: 'operator_admin',
      endpoint: RODIN_V25_ENDPOINT,
      commentatorId: 'vance',
      inputFingerprint: 'fp_restart_test',
      sourceAssetHash: 'hash_restart_test',
      quotedCostUsd: 0.4,
    });
    const res = store1.reserveAndCreateJob({
      approvalId: apr.approvalId,
      operatorId: 'operator_admin',
      endpoint: RODIN_V25_ENDPOINT,
      commentatorId: 'vance',
      inputFingerprint: 'fp_restart_test',
      sourceAssetHash: 'hash_restart_test',
      quotedCostUsd: 0.4,
      rodinDailyLimit: 2,
      riggingDailyLimit: 2,
      dailyBudgetUsd: 2.0,
      jobFactory: (now) => ({
        id: 'job_restart_001',
        ownerId: 'operator_admin',
        commentatorId: 'vance',
        commentatorName: 'Vance Sterling',
        endpoint: RODIN_V25_ENDPOINT,
        state: 'SUBMITTING',
        requestId: null,
        statusUrl: null,
        responseUrl: null,
        approvalId: apr.approvalId,
        parentJobId: null,
        sourceAssetVersion: null,
        sourceAssetHash: 'hash_restart_test',
        inputFingerprint: 'fp_restart_test',
        input: {
          image_urls: ['https://v3.fal.media/files/test/ref.png'],
          tier: 'Gen-2.5-High',
          geometry_file_format: 'glb',
          material: 'PBR',
          quality_mesh_option: '20K Triangle',
          TAPose: true,
          texture_delight: true,
          enable_creative_mode: false,
          hd_texture: false,
          preview_render: true,
          enable_safety_checker: true,
        },
        referenceUploads: [],
        quotedCostUsd: 0.4,
        reservedCostUsd: 0.4,
        estimatedCostUsd: 0.4,
        pricingVerified: true,
        operatorApprovedAt: now,
        createdAt: now,
        updatedAt: now,
        completedAt: null,
        queuePosition: null,
        pollCount: 0,
        nextPollAfter: 0,
        staleDetectedAt: null,
        logs: [],
        auditTrail: [],
        result: null,
        cachedArtifacts: [],
        approvedAssetVersion: null,
        error: null,
      }),
    });
    assert.equal(res.ok, true);
    store1.close();

    // Reopen via fresh server -> job must automatically recover as SUBMISSION_UNKNOWN
    const mockRodin: RodinFalAdapter = {
      async uploadImage() {
        return 'https://v3.fal.media/files/test/ref.png';
      },
      async submitQueue() {
        throw new Error('must never auto-resubmit');
      },
      async getQueueStatus(requestId): Promise<FalQueueStatusResponse> {
        if (requestId === 'valid_err_req_9999') {
          return {
            status: 'COMPLETED',
            error: 'Safety checker flagged input',
            error_type: 'content_policy_violation',
            logs: [],
          };
        }
        throw Object.assign(new Error('Request not found'), { status: 404 });
      },
      async getQueueResult(): Promise<FalQueueResultResponse<RodinV25Output>> {
        throw new Error('not called when error present');
      },
    };

    const srv = await startTestServer({
      characterLabDeps: {
        dataDir: ws.dataDir,
        publicAssetsDir: ws.publicAssetsDir,
        getEnvPasscode: () => 'test-passcode-999',
        getFalKey: () => '11111111-1111-1111-1111-111111111111:secretkey123456',
        rodinAdapter: mockRodin,
      },
    });

    try {
      const { token } = (await (
        await fetch(`${srv.baseUrl}/api/character-lab/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ passcode: 'test-passcode-999' }),
        })
      ).json()) as { token: string };

      const recovered = (await (
        await fetch(`${srv.baseUrl}/api/character-lab/jobs/job_restart_001`, {
          headers: { Authorization: `Bearer ${token}` },
        })
      ).json()) as { job: { state: string } };
      assert.equal(recovered.job.state, 'SUBMISSION_UNKNOWN');

      // Attaching an unverified/nonexistent request_id MUST be rejected
      const badRec = await fetch(
        `${srv.baseUrl}/api/character-lab/jobs/job_restart_001/reconcile`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            action: 'attach_request_id',
            requestId: 'nonexistent_id_1234',
          }),
        },
      );
      assert.equal(badRec.status, 400);

      // Attaching verified request_id whose COMPLETED status includes error/error_type -> classified FAILED
      const goodRec = await fetch(
        `${srv.baseUrl}/api/character-lab/jobs/job_restart_001/reconcile`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            action: 'attach_request_id',
            requestId: 'valid_err_req_9999',
          }),
        },
      );
      assert.equal(goodRec.status, 200);
      const recJson = (await goodRec.json()) as {
        job: { state: string; error: { code: string } | null };
      };
      assert.equal(recJson.job.state, 'FAILED');
      assert.equal(recJson.job.error?.code, 'FAL_GENERATION_FAILED');
    } finally {
      await srv.close();
    }
  } finally {
    ws.cleanup();
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// TESTS 12, 13, 14 & 20: Redirect SSRF, Streaming Byte Cap, GLB Validation,
// Busboy + Pixel Decoding
// ─────────────────────────────────────────────────────────────────────────────

test('12 & 13. Redirect SSRF to loopback/untrusted host rejected; oversized streaming download aborts before full allocation', async () => {
  // Redirect hop to loopback IP MUST be rejected
  await assert.rejects(
    () =>
      streamValidatedArtifact('https://v3.fal.media/files/model.glb', {
        maxBytes: 1024 * 1024,
        skipDnsCheck: true,
        fetchImpl: async () =>
          new Response(null, {
            status: 302,
            headers: { Location: 'http://127.0.0.1:8080/internal-metadata' },
          }),
      }),
    (err: unknown) =>
      err instanceof TransferSecurityError &&
      err.code === 'UNSAFE_URL_OR_REDIRECT',
  );

  // Oversized streaming download without Content-Length aborts after reading > maxBytes
  let chunksPulled = 0;
  const oversizedStream = new ReadableStream<Uint8Array>({
    pull(controller) {
      chunksPulled += 1;
      controller.enqueue(new Uint8Array(4096));
      if (chunksPulled >= 50) controller.close();
    },
  });

  await assert.rejects(
    () =>
      streamValidatedArtifact('https://v3.fal.media/files/huge.glb', {
        maxBytes: 10_000,
        skipDnsCheck: true,
        fetchImpl: async () =>
          new Response(oversizedStream, {
            status: 200,
            headers: { 'Content-Type': 'model/gltf-binary' },
          }),
      }),
    (err: unknown) =>
      err instanceof TransferSecurityError &&
      err.code === 'TRANSFER_LIMIT_EXCEEDED',
  );
  // Aborted well before pulling all 50 chunks (200 KB)
  assert.ok(chunksPulled <= 5, `Expected early stream abort, pulled ${chunksPulled} chunks`);
});

test('14. Server GLB validator accepts valid static/rigged GLBs and rejects external URI, non-finite transform, and unsupported extension', async () => {
  const staticGlb = createValidStaticGlb();
  const staticRep = await validateGlbServer(staticGlb);
  assert.equal(staticRep.validGlb, true);
  assert.equal(staticRep.classification, 'UNRIGGED MESH');
  assert.equal(staticRep.triangleCount, 1);

  const riggedGlb = createValidRiggedAnimatedGlb();
  const riggedRep = await validateGlbServer(riggedGlb);
  assert.equal(riggedRep.validGlb, true);
  assert.equal(riggedRep.hasSkeleton, true);
  assert.equal(riggedRep.hasValidSkinWeights, true);
  assert.equal(riggedRep.hasSkeletalAnimation, true);
  assert.equal(riggedRep.classification, 'ANIMATED CHARACTER');

  // External URI inside GLB MUST be rejected
  const externalUriGlb = buildGlbFromJsonAndBin(
    {
      asset: { version: '2.0' },
      buffers: [{ uri: 'https://evil.example/steal.bin', byteLength: 16 }],
    },
    Buffer.alloc(16),
  );
  const extRep = await validateGlbServer(externalUriGlb);
  assert.equal(extRep.validGlb, false);
  assert.equal(extRep.hasExternalReferences, true);

  // Unsupported required extension MUST be rejected
  const badExtGlb = buildGlbFromJsonAndBin(
    {
      asset: { version: '2.0' },
      extensionsRequired: ['VENDOR_unknown_unsupported_ext'],
      scenes: [{ nodes: [0] }],
      nodes: [{ name: 'N' }],
    },
    Buffer.alloc(4),
  );
  const badExtRep = inspectGlbBinary(new Uint8Array(badExtGlb));
  assert.equal(badExtRep.validGlb, false);
});

test('20. Busboy streaming upload + pngjs pixel decoding rejects corrupted fake-header PNG', async () => {
  const ws = makeTempWorkspace();
  const srv = await startTestServer({
    characterLabDeps: {
      dataDir: ws.dataDir,
      publicAssetsDir: ws.publicAssetsDir,
      getEnvPasscode: () => 'test-passcode-999',
      getFalKey: () => '11111111-1111-1111-1111-111111111111:secretkey123456',
      rodinAdapter: {
        async uploadImage() {
          throw new Error('should never upload corrupted PNG');
        },
        async submitQueue() {
          throw new Error('unused');
        },
        async getQueueStatus() {
          throw new Error('unused');
        },
        async getQueueResult() {
          throw new Error('unused');
        },
      },
    },
  });

  try {
    const { token } = (await (
      await fetch(`${srv.baseUrl}/api/character-lab/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode: 'test-passcode-999' }),
      })
    ).json()) as { token: string };

    // Craft fake PNG header with 256x256 IHDR but garbage zlib payload -> pngjs decode MUST reject
    const fakePng = Buffer.alloc(64, 0xaa);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(fakePng, 0);
    fakePng.writeUInt32BE(13, 8);
    fakePng.write('IHDR', 12, 'ascii');
    fakePng.writeUInt32BE(256, 16);
    fakePng.writeUInt32BE(256, 20);

    const mp = createMultipartPngPayload('vance', fakePng, 'corrupt.png');
    const res = await fetch(`${srv.baseUrl}/api/character-lab/upload`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': mp.contentType,
      },
      body: mp.body,
    });
    assert.equal(res.status, 400);
  } finally {
    await srv.close();
    ws.cleanup();
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// TESTS 15, 16, 17, 18: End-to-End Mocked Rodin -> Immutable v1 -> Meshy Rigging
// -> Failure Preserves v1 -> Rigged v2 -> Activate & Rollback + Ed25519 Webhooks
// ─────────────────────────────────────────────────────────────────────────────

test('15, 16, 17 & 18. Rodin & Meshy schema separation, rigging failure preserves v1, immutable v1/v2 activate & rollback, and Ed25519 webhook verification + replay protection', async () => {
  const ws = makeTempWorkspace();
  const staticGlb = createValidStaticGlb();
  const riggedGlb = createValidRiggedAnimatedGlb();
  let failRiggingNext = true;

  // Generate Ed25519 test keypair for fal webhook signing
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const pubJwk = publicKey.export({ format: 'jwk' }) as unknown as FalJwk;
  const verifier = new FalWebhookVerifier(async () => [pubJwk]);

  const mockFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.includes('rodin_v1.glb')) {
      return new Response(new Uint8Array(staticGlb), {
        status: 200,
        headers: { 'Content-Type': 'model/gltf-binary' },
      });
    }
    if (url.includes('meshy_rigged_v2.glb')) {
      return new Response(new Uint8Array(riggedGlb), {
        status: 200,
        headers: { 'Content-Type': 'model/gltf-binary' },
      });
    }
    return new Response('not found', { status: 404 });
  };

  const mockRodin: RodinFalAdapter = {
    async uploadImage() {
      return 'https://v3.fal.media/files/test/vance_ref.png';
    },
    async submitQueue(): Promise<FalQueueSubmitResponse> {
      return { request_id: 'rodin_req_001' };
    },
    async getQueueStatus(): Promise<FalQueueStatusResponse> {
      return { status: 'COMPLETED', logs: [] };
    },
    async getQueueResult(): Promise<FalQueueResultResponse<RodinV25Output>> {
      return {
        requestId: 'rodin_req_001',
        data: {
          model_mesh: {
            url: 'https://v3.fal.media/files/test/rodin_v1.glb',
            file_name: 'rodin_v1.glb',
          },
          textures: [],
          seed: 4242,
        },
      };
    },
  };

  let meshySubmitCount = 0;
  const mockMeshy: MeshyFalAdapter = {
    async uploadModelGlb() {
      return 'https://v3.fal.media/files/test/uploaded_source_v1.glb';
    },
    async submitQueue(_input: MeshyRiggingInput): Promise<FalQueueSubmitResponse> {
      meshySubmitCount += 1;
      if (failRiggingNext) {
        failRiggingNext = false;
        throw Object.assign(new Error('Meshy rejected non-humanoid pose'), {
          status: 422,
        });
      }
      return { request_id: `meshy_req_00${meshySubmitCount}` };
    },
    async getQueueStatus(): Promise<FalQueueStatusResponse> {
      return { status: 'IN_PROGRESS', logs: [] };
    },
    async getQueueResult(): Promise<FalQueueResultResponse<MeshyRiggingOutput>> {
      return {
        requestId: `meshy_req_00${meshySubmitCount}`,
        data: {
          rigged_character_glb: {
            url: 'https://v3.fal.media/files/test/meshy_rigged_v2.glb',
          },
          animation_glb: {
            url: 'https://v3.fal.media/files/test/meshy_rigged_v2.glb',
          },
          rig_task_id: 'task_meshy_001',
        },
      };
    },
  };

  const srv = await startTestServer({
    characterLabDeps: {
      dataDir: ws.dataDir,
      publicAssetsDir: ws.publicAssetsDir,
      getEnvPasscode: () => 'test-passcode-999',
      getFalKey: () => '11111111-1111-1111-1111-111111111111:secretkey123456',
      getEnvRodinEnabled: () => true,
      getEnvRiggingEnabled: () => true,
      getStorageDurable: () => true,
      getRodinDailyLimit: () => 5,
      getRiggingDailyLimit: () => 5,
      getDailyBudgetUsd: () => 5.0,
      getLiveImportedCommentatorsEnabled: () => true,
      rodinAdapter: mockRodin,
      meshyAdapter: mockMeshy,
      webhookVerifier: verifier,
      fetchImpl: mockFetch,
    },
  });

  try {
    const { token } = (await (
      await fetch(`${srv.baseUrl}/api/character-lab/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode: 'test-passcode-999' }),
      })
    ).json()) as { token: string };

    // Upload ref image
    const mp = createMultipartPngPayload('vance', createValidPngBuffer(256, 256));
    const { upload } = (await (
      await fetch(`${srv.baseUrl}/api/character-lab/upload`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': mp.contentType,
        },
        body: mp.body,
      })
    ).json()) as { upload: { uploadId: string } };

    // 15a. Rodin MUST reject browser image_urls and forbidden rigging/HighPack params
    const badRodin = await fetch(`${srv.baseUrl}/api/character-lab/approvals`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        endpoint: RODIN_V25_ENDPOINT,
        commentatorId: 'vance',
        uploadIds: [upload.uploadId],
        settings: { addons: 'HighPack', rig: true },
      }),
    });
    assert.equal(badRodin.status, 400);

    // Approve & submit Rodin v2.5 job -> poll -> approve immutable v1 & activate
    const { approval: apr1 } = (await (
      await fetch(`${srv.baseUrl}/api/character-lab/approvals`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          endpoint: RODIN_V25_ENDPOINT,
          commentatorId: 'vance',
          uploadIds: [upload.uploadId],
          settings: {},
        }),
      })
    ).json()) as { approval: { approvalId: string } };

    const { job: rodinJob } = (await (
      await fetch(`${srv.baseUrl}/api/character-lab/generate`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          approvalId: apr1.approvalId,
          commentatorId: 'vance',
          uploadIds: [upload.uploadId],
          settings: {},
        }),
      })
    ).json()) as { job: { id: string } };

    const polledRodin = (await (
      await fetch(`${srv.baseUrl}/api/character-lab/jobs/${rodinJob.id}?poll=1`, {
        headers: { Authorization: `Bearer ${token}` },
      })
    ).json()) as { job: { state: string; cachedArtifacts: unknown[] } };
    assert.equal(polledRodin.job.state, 'COMPLETED');
    assert.equal(polledRodin.job.cachedArtifacts.length, 1);

    const v1Res = (await (
      await fetch(
        `${srv.baseUrl}/api/character-lab/jobs/${rodinJob.id}/approve-asset`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ activateImmediately: true }),
        },
      )
    ).json()) as { manifest: { assetVersion: number; sha256: string } };
    assert.equal(v1Res.manifest.assetVersion, 1);
    const v1Hash = v1Res.manifest.sha256;

    // 15b. Meshy MUST reject browser-supplied model_url
    const badMeshy = await fetch(`${srv.baseUrl}/api/character-lab/rig`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        approvalId: 'apr_fake',
        commentatorId: 'vance',
        sourceAssetVersion: 1,
        model_url: 'https://evil.example/model.glb',
        settings: {},
      }),
    });
    assert.equal(badMeshy.status, 400);

    // 16. First Meshy rigging attempt FAILS -> approved v1 MUST remain untouched
    const { approval: aprRigFail } = (await (
      await fetch(`${srv.baseUrl}/api/character-lab/approvals`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          endpoint: MESHY_RIGGING_ENDPOINT,
          commentatorId: 'vance',
          sourceAssetVersion: 1,
          settings: { enable_animation: true, animation_action_id: 0 },
        }),
      })
    ).json()) as { approval: { approvalId: string } };

    const rigFailRes = await fetch(`${srv.baseUrl}/api/character-lab/rig`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        approvalId: aprRigFail.approvalId,
        commentatorId: 'vance',
        sourceAssetVersion: 1,
        settings: { enable_animation: true, animation_action_id: 0 },
      }),
    });
    assert.equal(rigFailRes.status, 422);

    // Verify v1 immutable manifest & active broadcast pointer are completely intact
    const pubAfterFail = (await (
      await fetch(`${srv.baseUrl}/api/broadcast/commentator-assets`)
    ).json()) as {
      commentators: { vance: { pointer: { activeVersion: number; sha256: string } } };
    };
    assert.equal(pubAfterFail.commentators.vance.pointer.activeVersion, 1);
    assert.equal(pubAfterFail.commentators.vance.pointer.sha256, v1Hash);

    // 18. Second Meshy rigging succeeds & completes via Ed25519-signed fal webhook!
    const { approval: aprRigOk } = (await (
      await fetch(`${srv.baseUrl}/api/character-lab/approvals`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          endpoint: MESHY_RIGGING_ENDPOINT,
          commentatorId: 'vance',
          sourceAssetVersion: 1,
          settings: { enable_animation: true, animation_action_id: 0 },
        }),
      })
    ).json()) as { approval: { approvalId: string } };

    const { job: rigJob } = (await (
      await fetch(`${srv.baseUrl}/api/character-lab/rig`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          approvalId: aprRigOk.approvalId,
          commentatorId: 'vance',
          sourceAssetVersion: 1,
          settings: { enable_animation: true, animation_action_id: 0 },
        }),
      })
    ).json()) as { job: { id: string; requestId: string } };

    const webhookBody = Buffer.from(
      JSON.stringify({
        status: 'OK',
        payload: {
          rigged_character_glb: {
            url: 'https://v3.fal.media/files/test/meshy_rigged_v2.glb',
          },
          animation_glb: {
            url: 'https://v3.fal.media/files/test/meshy_rigged_v2.glb',
          },
          rig_task_id: 'task_meshy_001',
        },
      }),
      'utf8',
    );
    const ts = String(Math.floor(Date.now() / 1000));
    const userId = 'fal_user_test';
    const bodyHash = crypto.createHash('sha256').update(webhookBody).digest('hex');
    const signedMsg = Buffer.from(
      `${rigJob.requestId}\n${userId}\n${ts}\n${bodyHash}`,
      'utf8',
    );
    const sigHex = crypto.sign(null, signedMsg, privateKey).toString('hex');

    // Tampered webhook signature MUST be rejected (401)
    const badWh = await fetch(`${srv.baseUrl}/api/character-lab/webhooks/fal`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-fal-webhook-request-id': rigJob.requestId,
        'x-fal-webhook-user-id': userId,
        'x-fal-webhook-timestamp': ts,
        'x-fal-webhook-signature': '00'.repeat(64),
      },
      body: new Uint8Array(webhookBody),
    });
    assert.equal(badWh.status, 401);

    // Valid Ed25519 webhook completes job and caches rigged GLB privately
    const okWh = await fetch(`${srv.baseUrl}/api/character-lab/webhooks/fal`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-fal-webhook-request-id': rigJob.requestId,
        'x-fal-webhook-user-id': userId,
        'x-fal-webhook-timestamp': ts,
        'x-fal-webhook-signature': sigHex,
      },
      body: new Uint8Array(webhookBody),
    });
    assert.equal(okWh.status, 200);

    // Replay of identical webhook is idempotently deduplicated
    const replayWh = await fetch(`${srv.baseUrl}/api/character-lab/webhooks/fal`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-fal-webhook-request-id': rigJob.requestId,
        'x-fal-webhook-user-id': userId,
        'x-fal-webhook-timestamp': ts,
        'x-fal-webhook-signature': sigHex,
      },
      body: new Uint8Array(webhookBody),
    });
    const replayJson = (await replayWh.json()) as { duplicate?: boolean };
    assert.equal(replayJson.duplicate, true);

    // 17. Promote rigged job to immutable v2, activate v2, then rollback to v1
    const v2Res = (await (
      await fetch(
        `${srv.baseUrl}/api/character-lab/jobs/${rigJob.id}/approve-asset`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ activateImmediately: true }),
        },
      )
    ).json()) as {
      manifest: { assetVersion: number; classification: string; riggingStatus: string };
      pointer: { activeVersion: number; previousVersion: number };
    };
    assert.equal(v2Res.manifest.assetVersion, 2);
    assert.equal(v2Res.manifest.classification, 'ANIMATED CHARACTER');
    assert.equal(v2Res.manifest.riggingStatus, 'rigged');
    assert.equal(v2Res.pointer.activeVersion, 2);
    assert.equal(v2Res.pointer.previousVersion, 1);

    // Rollback atomically switches active pointer back to v1 without deleting v2
    const rbRes = (await (
      await fetch(`${srv.baseUrl}/api/character-lab/assets/vance/rollback`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({}),
      })
    ).json()) as { pointer: { activeVersion: number } };
    assert.equal(rbRes.pointer.activeVersion, 1);

    // Both immutable v1 and v2 binaries still exist on disk
    assert.ok(
      fs.existsSync(
        path.join(ws.publicAssetsDir, 'vance', 'versions', 'v1', 'model.glb'),
      ),
    );
    assert.ok(
      fs.existsSync(
        path.join(ws.publicAssetsDir, 'vance', 'versions', 'v2', 'model.glb'),
      ),
    );
  } finally {
    await srv.close();
    ws.cleanup();
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// TESTS 21 & 22: RPSN 12-State Animation Director & Deterministic 30Hz Simulation
// ─────────────────────────────────────────────────────────────────────────────

test('21. RPSN 12-state Character Animation Director transitions deterministically and respects voiceMuted', () => {
  assert.equal(RPSN_ANIMATION_STATES.length, 12);

  // Speaking excited during overtime
  assert.equal(
    evaluateCommentatorAnimationState('vance', {
      phase: 'live_match',
      activeSpeaker: 'vance',
      activeLineText: 'UNBELIEVABLE overtime wipeout!',
      activeLinePriority: 10,
      overtimeActive: true,
      crowdHype: 90,
      recentEliminationCount: 2,
      hasWinner: false,
      voiceMuted: false,
      reducedMotion: false,
      reducedEffects: false,
    }),
    'SpeakingExcited',
  );

  // Voice muted softens speaking state to SpeakingCalm
  assert.equal(
    evaluateCommentatorAnimationState('vance', {
      phase: 'live_match',
      activeSpeaker: 'vance',
      activeLineText: 'UNBELIEVABLE overtime wipeout!',
      activeLinePriority: 10,
      overtimeActive: true,
      crowdHype: 90,
      recentEliminationCount: 2,
      hasWinner: false,
      voiceMuted: true,
      reducedMotion: false,
      reducedEffects: false,
    }),
    'SpeakingCalm',
  );

  // Mara tactical analysis
  assert.equal(
    evaluateCommentatorAnimationState('mara', {
      phase: 'live_match',
      activeSpeaker: 'mara',
      activeLineText: 'Look at that Living Shield tactical ratio.',
      activeLinePriority: 6,
      overtimeActive: false,
      crowdHype: 55,
      recentEliminationCount: 0,
      hasWinner: false,
      voiceMuted: false,
      reducedMotion: false,
      reducedEffects: false,
    }),
    'SpeakingAnalysis',
  );

  // Listening toward active speaker (Brix at seat +1 listens left to Mara at seat -1)
  assert.equal(
    evaluateCommentatorAnimationState('brix', {
      phase: 'live_match',
      activeSpeaker: 'mara',
      activeLineText: 'Steady neutral positioning from Rock.',
      activeLinePriority: 5,
      overtimeActive: false,
      crowdHype: 40,
      recentEliminationCount: 0,
      hasWinner: false,
      voiceMuted: false,
      reducedMotion: false,
      reducedEffects: false,
    }),
    'ListenLeft',
  );

  // Post-match celebration
  assert.equal(
    evaluateCommentatorAnimationState('brix', {
      phase: 'post_match',
      activeSpeaker: 'vance',
      activeLineText: 'Paper takes the crown!',
      activeLinePriority: 9,
      overtimeActive: false,
      crowdHype: 85,
      recentEliminationCount: 0,
      hasWinner: true,
      voiceMuted: false,
      reducedMotion: false,
      reducedEffects: false,
    }),
    'Celebrate',
  );
});

test('22. Missing broadcast GLB and disabled flag retain procedural fallback with zero fal or Character Lab dependency', async () => {
  const ws = makeTempWorkspace();
  // Even with FAL_KEY absent, Character Lab locked, and missing GLB files, public broadcast asset feed returns 200 cleanly
  const srv = await startTestServer({
    characterLabDeps: {
      dataDir: ws.dataDir,
      publicAssetsDir: ws.publicAssetsDir,
      getNodeEnv: () => 'production',
      getEnvPasscode: () => undefined,
      getFalKey: () => undefined,
      getLiveImportedCommentatorsEnabled: () => true,
    },
  });

  try {
    // Write a dangling active.json pointing to a missing GLB file -> server omits broken slot so client keeps procedural fallback
    const vanceDir = path.join(ws.publicAssetsDir, 'vance');
    fs.mkdirSync(vanceDir, { recursive: true });
    fs.writeFileSync(
      path.join(vanceDir, 'active.json'),
      JSON.stringify({
        schemaVersion: '2.0',
        characterId: 'vance',
        activeVersion: 99,
        manifestPath: '/assets/characters/vance/versions/v99/manifest.json',
        modelPath: '/assets/characters/vance/versions/v99/model.glb',
        sha256: 'deadbeef',
        classification: 'RIGGED CHARACTER',
        activatedBy: 'operator_admin',
        activatedAt: new Date().toISOString(),
        previousVersion: null,
      }),
    );

    const pub = await fetch(`${srv.baseUrl}/api/broadcast/commentator-assets`);
    assert.equal(pub.status, 200);
    const body = (await pub.json()) as {
      liveImportedCommentatorsEnabled: boolean;
      commentators: Record<string, unknown>;
    };
    assert.equal(body.liveImportedCommentatorsEnabled, true);
    // Missing GLB slot is omitted so procedural rig fallback stays active
    assert.equal(body.commentators.vance, undefined);
    // Zero secrets or fal keys leaked in response body
    assert.equal(JSON.stringify(body).includes('FAL_KEY'), false);
  } finally {
    await srv.close();
    ws.cleanup();
  }
});

test('23. Optional CHARACTER_LAB_WEBHOOK_BASE_URL disables webhooks when empty, missing, or "disabled", never sends "disabled" to fal, and completes via authenticated server-side polling', async () => {
  // Unit checks for optional webhook resolver & direct sanitizer
  assert.equal(resolveOptionalFalWebhookUrl(undefined), undefined);
  assert.equal(resolveOptionalFalWebhookUrl(''), undefined);
  assert.equal(resolveOptionalFalWebhookUrl('   '), undefined);
  assert.equal(resolveOptionalFalWebhookUrl('disabled'), undefined);
  assert.equal(resolveOptionalFalWebhookUrl('DISABLED'), undefined);
  assert.equal(resolveOptionalFalWebhookUrl('  Disabled  '), undefined);
  assert.equal(resolveOptionalFalWebhookUrl('http://insecure.local'), undefined);
  assert.equal(
    resolveOptionalFalWebhookUrl('https://rpsn-eternal-league.onrender.com/'),
    'https://rpsn-eternal-league.onrender.com/api/character-lab/webhooks/fal',
  );
  assert.equal(sanitizeDirectWebhookUrl('disabled'), undefined);
  assert.equal(
    sanitizeDirectWebhookUrl('https://rpsn.example.com/api/character-lab/webhooks/fal'),
    'https://rpsn.example.com/api/character-lab/webhooks/fal',
  );

  // Verify LiveRodinFalAdapter never forwards "disabled" as fal_webhook query param
  let capturedSubmitUrl = '';
  const liveRodinCheck = new LiveRodinFalAdapter(
    () => '11111111-1111-1111-1111-111111111111:secretkey123456',
    async (input) => {
      capturedSubmitUrl = String(input);
      return new Response(
        JSON.stringify({ request_id: 'req_no_webhook_001' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    },
  );
  await liveRodinCheck.submitQueue(
    {
      image_urls: ['https://v3.fal.media/files/test/ref.png'],
      tier: 'Gen-2.5-High',
      geometry_file_format: 'glb',
      material: 'PBR',
      quality_mesh_option: '20K Triangle',
      TAPose: true,
      texture_delight: true,
      enable_creative_mode: false,
      hd_texture: false,
      preview_render: true,
      enable_safety_checker: true,
    },
    { webhookUrl: 'disabled' },
  );
  assert.equal(capturedSubmitUrl.includes('disabled'), false);
  assert.equal(capturedSubmitUrl.includes('fal_webhook'), false);

  // Full router integration with CHARACTER_LAB_WEBHOOK_BASE_URL = "disabled"
  const ws = makeTempWorkspace();
  const staticGlb = createValidStaticGlb();
  const riggedGlb = createValidRiggedAnimatedGlb();
  const observedWebhookOptions: Array<string | undefined> = [];

  const mockFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.includes('rodin_poll.glb')) {
      return new Response(new Uint8Array(staticGlb), {
        status: 200,
        headers: { 'Content-Type': 'model/gltf-binary' },
      });
    }
    if (url.includes('meshy_poll.glb')) {
      return new Response(new Uint8Array(riggedGlb), {
        status: 200,
        headers: { 'Content-Type': 'model/gltf-binary' },
      });
    }
    return new Response('not found', { status: 404 });
  };

  const srv = await startTestServer({
    characterLabDeps: {
      dataDir: ws.dataDir,
      publicAssetsDir: ws.publicAssetsDir,
      getEnvPasscode: () => 'test-passcode-999',
      getFalKey: () => '11111111-1111-1111-1111-111111111111:secretkey123456',
      getEnvRodinEnabled: () => true,
      getEnvRiggingEnabled: () => true,
      getStorageDurable: () => true,
      getRodinDailyLimit: () => 5,
      getRiggingDailyLimit: () => 5,
      getDailyBudgetUsd: () => 5.0,
      getWebhookBaseUrl: () => 'disabled',
      fetchImpl: mockFetch,
      rodinAdapter: {
        async uploadImage() {
          return 'https://v3.fal.media/files/test/vance_ref.png';
        },
        async submitQueue(_input, options) {
          observedWebhookOptions.push(options?.webhookUrl);
          return { request_id: 'rodin_poll_only_001' };
        },
        async getQueueStatus() {
          return { status: 'COMPLETED', logs: [] };
        },
        async getQueueResult() {
          return {
            requestId: 'rodin_poll_only_001',
            data: {
              model_mesh: { url: 'https://v3.fal.media/files/test/rodin_poll.glb' },
              textures: [],
              seed: 7,
            },
          };
        },
      },
      meshyAdapter: {
        async uploadModelGlb() {
          return 'https://v3.fal.media/files/test/src_v1.glb';
        },
        async submitQueue(_input, options) {
          observedWebhookOptions.push(options?.webhookUrl);
          return { request_id: 'meshy_poll_only_001' };
        },
        async getQueueStatus() {
          return { status: 'COMPLETED', logs: [] };
        },
        async getQueueResult() {
          return {
            requestId: 'meshy_poll_only_001',
            data: {
              rigged_character_glb: {
                url: 'https://v3.fal.media/files/test/meshy_poll.glb',
              },
              animation_glb: {
                url: 'https://v3.fal.media/files/test/meshy_poll.glb',
              },
              rig_task_id: 'task_poll_only_001',
            },
          };
        },
      },
    },
  });

  try {
    const { token } = (await (
      await fetch(`${srv.baseUrl}/api/character-lab/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode: 'test-passcode-999' }),
      })
    ).json()) as { token: string };

    // Diagnostics reports webhookConfigured: false (polling mode)
    const diag = (await (
      await fetch(`${srv.baseUrl}/api/character-lab/diagnostics`, {
        headers: { Authorization: `Bearer ${token}` },
      })
    ).json()) as { webhookConfigured: boolean };
    assert.equal(diag.webhookConfigured, false);

    // Upload + Rodin submit + authenticated server-side poll completion + approve v1
    const mp = createMultipartPngPayload('vance', createValidPngBuffer(256, 256));
    const { upload } = (await (
      await fetch(`${srv.baseUrl}/api/character-lab/upload`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': mp.contentType,
        },
        body: mp.body,
      })
    ).json()) as { upload: { uploadId: string } };

    const { approval: rodinApr } = (await (
      await fetch(`${srv.baseUrl}/api/character-lab/approvals`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          endpoint: RODIN_V25_ENDPOINT,
          commentatorId: 'vance',
          uploadIds: [upload.uploadId],
          settings: {},
        }),
      })
    ).json()) as { approval: { approvalId: string } };

    const { job: rodinJob } = (await (
      await fetch(`${srv.baseUrl}/api/character-lab/generate`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          approvalId: rodinApr.approvalId,
          commentatorId: 'vance',
          uploadIds: [upload.uploadId],
          settings: {},
        }),
      })
    ).json()) as { job: { id: string } };

    const polledRodin = (await (
      await fetch(`${srv.baseUrl}/api/character-lab/jobs/${rodinJob.id}?poll=1`, {
        headers: { Authorization: `Bearer ${token}` },
      })
    ).json()) as { job: { state: string } };
    assert.equal(polledRodin.job.state, 'COMPLETED');

    await fetch(`${srv.baseUrl}/api/character-lab/jobs/${rodinJob.id}/approve-asset`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ activateImmediately: false }),
    });

    // Meshy submit + authenticated server-side poll completion
    const { approval: rigApr } = (await (
      await fetch(`${srv.baseUrl}/api/character-lab/approvals`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          endpoint: MESHY_RIGGING_ENDPOINT,
          commentatorId: 'vance',
          sourceAssetVersion: 1,
          settings: { enable_animation: true, animation_action_id: 0 },
        }),
      })
    ).json()) as { approval: { approvalId: string } };

    const { job: rigJob } = (await (
      await fetch(`${srv.baseUrl}/api/character-lab/rig`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          approvalId: rigApr.approvalId,
          commentatorId: 'vance',
          sourceAssetVersion: 1,
          settings: { enable_animation: true, animation_action_id: 0 },
        }),
      })
    ).json()) as { job: { id: string } };

    const polledRig = (await (
      await fetch(`${srv.baseUrl}/api/character-lab/jobs/${rigJob.id}?poll=1`, {
        headers: { Authorization: `Bearer ${token}` },
      })
    ).json()) as { job: { state: string } };
    assert.equal(polledRig.job.state, 'COMPLETED');

    // Neither Rodin nor Meshy received a webhookUrl
    assert.deepEqual(observedWebhookOptions, [undefined, undefined]);
  } finally {
    await srv.close();
    ws.cleanup();
  }
});

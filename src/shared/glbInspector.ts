import {
  DEFAULT_RUNTIME_GLB_BUDGET,
  type CharacterAssetClassification,
  type GlbAnimationClipInfo,
  type GlbInspectionReport,
  type GlbPerformanceBudget,
  type GlbTextureDimensionInfo,
} from './characterLabTypes.ts';

const GLB_MAGIC = 0x46546c67; // ASCII "glTF" little-endian
const GLB_JSON_CHUNK_TYPE = 0x4e4f534a; // ASCII "JSON" little-endian
const GLB_BIN_CHUNK_TYPE = 0x004e4942; // ASCII "BIN\0" little-endian

const ALLOWED_GLTF_REQUIRED_EXTENSIONS = new Set<string>([
  'KHR_materials_unlit',
  'KHR_materials_emissive_strength',
  'KHR_materials_ior',
  'KHR_materials_specular',
  'KHR_materials_clearcoat',
  'KHR_materials_sheen',
  'KHR_texture_transform',
  'KHR_lights_punctual',
]);

interface GltfBufferDef {
  byteLength?: number;
  uri?: string;
}

interface GltfBufferViewDef {
  buffer?: number;
  byteOffset?: number;
  byteLength?: number;
  byteStride?: number;
}

interface GltfAccessorDef {
  bufferView?: number;
  byteOffset?: number;
  componentType?: number;
  count?: number;
  type?: string;
  min?: number[];
  max?: number[];
}

interface GltfNodeDef {
  name?: string;
  mesh?: number;
  skin?: number;
  children?: number[];
  matrix?: number[];
  translation?: number[];
  rotation?: number[];
  scale?: number[];
}

interface GltfImageDef {
  uri?: string;
  mimeType?: string;
  bufferView?: number;
}

interface GltfJsonShape {
  asset?: { version?: string; generator?: string };
  extensionsUsed?: string[];
  extensionsRequired?: string[];
  buffers?: GltfBufferDef[];
  bufferViews?: GltfBufferViewDef[];
  accessors?: GltfAccessorDef[];
  nodes?: GltfNodeDef[];
  meshes?: Array<{
    name?: string;
    primitives?: Array<{
      mode?: number;
      indices?: number;
      material?: number;
      attributes?: Record<string, number>;
      targets?: Array<Record<string, number>>;
    }>;
  }>;
  materials?: Array<{
    name?: string;
    pbrMetallicRoughness?: Record<string, unknown>;
    normalTexture?: unknown;
    occlusionTexture?: unknown;
    emissiveTexture?: unknown;
  }>;
  textures?: Array<{ source?: number; sampler?: number }>;
  images?: GltfImageDef[];
  skins?: Array<{
    name?: string;
    joints?: number[];
    inverseBindMatrices?: number;
    skeleton?: number;
  }>;
  animations?: Array<{
    name?: string;
    channels?: Array<{
      sampler?: number;
      target?: { node?: number; path?: string };
    }>;
    samplers?: Array<{
      input?: number;
      output?: number;
      interpolation?: string;
    }>;
  }>;
}

export function classifyCharacterCapabilities(params: {
  hasSkeleton: boolean;
  animationClipCount: number;
}): CharacterAssetClassification {
  if (params.animationClipCount > 0) {
    return 'ANIMATED CHARACTER';
  }
  if (params.hasSkeleton) {
    return 'RIGGED CHARACTER';
  }
  return 'UNRIGGED MESH';
}

function isUnsafeExternalUri(uri: string | undefined): boolean {
  if (!uri || typeof uri !== 'string') return false;
  const trimmed = uri.trim();
  if (trimmed.length === 0) return false;
  // Data URIs are self-contained; any external relative path or URL is forbidden in self-contained GLBs
  if (/^data:image\/(png|jpeg|webp);base64,/i.test(trimmed)) return false;
  if (/^data:application\/octet-stream;base64,/i.test(trimmed)) return false;
  return true;
}

function readEmbeddedImageDimensions(
  slice: Uint8Array,
): { mimeType: string; width: number | null; height: number | null } {
  const dv = new DataView(slice.buffer, slice.byteOffset, slice.byteLength);
  // PNG
  if (
    slice.byteLength >= 24 &&
    slice[0] === 0x89 &&
    slice[1] === 0x50 &&
    slice[2] === 0x4e &&
    slice[3] === 0x47
  ) {
    return {
      mimeType: 'image/png',
      width: dv.getUint32(16, false),
      height: dv.getUint32(20, false),
    };
  }
  // JPEG
  if (
    slice.byteLength >= 4 &&
    slice[0] === 0xff &&
    slice[1] === 0xd8 &&
    slice[2] === 0xff
  ) {
    let offset = 2;
    while (offset + 4 <= slice.byteLength) {
      if (slice[offset] !== 0xff) {
        offset += 1;
        continue;
      }
      while (offset < slice.byteLength && slice[offset] === 0xff) offset += 1;
      if (offset >= slice.byteLength) break;
      const marker = slice[offset];
      offset += 1;
      if (
        marker === 0xd8 ||
        marker === 0xd9 ||
        (marker >= 0xd0 && marker <= 0xd7)
      ) {
        continue;
      }
      if (offset + 2 > slice.byteLength) break;
      const segLen = dv.getUint16(offset, false);
      if (segLen < 2 || offset + segLen > slice.byteLength) break;
      const isSof =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf);
      if (isSof && segLen >= 7) {
        return {
          mimeType: 'image/jpeg',
          height: dv.getUint16(offset + 3, false),
          width: dv.getUint16(offset + 5, false),
        };
      }
      offset += segLen;
    }
    return { mimeType: 'image/jpeg', width: null, height: null };
  }
  // WebP
  if (
    slice.byteLength >= 30 &&
    slice[0] === 0x52 &&
    slice[1] === 0x49 &&
    slice[2] === 0x46 &&
    slice[3] === 0x46 &&
    slice[8] === 0x57 &&
    slice[9] === 0x45 &&
    slice[10] === 0x42 &&
    slice[11] === 0x50
  ) {
    const tag = String.fromCharCode(
      slice[12],
      slice[13],
      slice[14],
      slice[15],
    );
    if (tag === 'VP8X') {
      return {
        mimeType: 'image/webp',
        width: (slice[24] | (slice[25] << 8) | (slice[26] << 16)) + 1,
        height: (slice[27] | (slice[28] << 8) | (slice[29] << 16)) + 1,
      };
    }
    if (tag === 'VP8 ' && slice[23] === 0x9d && slice[24] === 0x01 && slice[25] === 0x2a) {
      return {
        mimeType: 'image/webp',
        width: dv.getUint16(26, true) & 0x3fff,
        height: dv.getUint16(28, true) & 0x3fff,
      };
    }
    if (tag === 'VP8L' && slice[20] === 0x2f) {
      const bits = dv.getUint32(21, true);
      return {
        mimeType: 'image/webp',
        width: (bits & 0x3fff) + 1,
        height: ((bits >> 14) & 0x3fff) + 1,
      };
    }
    return { mimeType: 'image/webp', width: null, height: null };
  }
  return { mimeType: 'application/octet-stream', width: null, height: null };
}

function checkNodeHierarchy(nodes: GltfNodeDef[]): {
  hasNonFiniteTransforms: boolean;
  error: string | null;
} {
  let hasNonFiniteTransforms = false;
  const parents = new Map<number, number>();

  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    const arraysToCheck = [
      node.matrix,
      node.translation,
      node.rotation,
      node.scale,
    ];
    for (const arr of arraysToCheck) {
      if (Array.isArray(arr)) {
        for (const v of arr) {
          if (typeof v !== 'number' || !Number.isFinite(v)) {
            hasNonFiniteTransforms = true;
          }
        }
      }
    }
    if (Array.isArray(node.children)) {
      for (const childIdx of node.children) {
        if (
          !Number.isInteger(childIdx) ||
          childIdx < 0 ||
          childIdx >= nodes.length
        ) {
          return {
            hasNonFiniteTransforms,
            error: `Node ${i} references out-of-range child node index ${String(childIdx)}.`,
          };
        }
        if (childIdx === i) {
          return {
            hasNonFiniteTransforms,
            error: `Node ${i} contains a self-referencing cycle.`,
          };
        }
        if (parents.has(childIdx)) {
          return {
            hasNonFiniteTransforms,
            error: `Node ${childIdx} has multiple parents in node hierarchy.`,
          };
        }
        parents.set(childIdx, i);
      }
    }
  }

  // Cycle detection via DFS
  const visitState = new Uint8Array(nodes.length); // 0=unvisited, 1=visiting, 2=done
  const dfs = (idx: number): boolean => {
    visitState[idx] = 1;
    const children = nodes[idx]?.children ?? [];
    for (const c of children) {
      if (visitState[c] === 1) return true;
      if (visitState[c] === 0 && dfs(c)) return true;
    }
    visitState[idx] = 2;
    return false;
  };
  for (let i = 0; i < nodes.length; i += 1) {
    if (visitState[i] === 0 && dfs(i)) {
      return {
        hasNonFiniteTransforms,
        error: 'Node hierarchy contains a circular parent-child cycle.',
      };
    }
  }

  return { hasNonFiniteTransforms, error: null };
}

/**
 * Inspects and structurally validates a binary GLB 2.0 buffer:
 * - Verifies GLB 2.0 header, declared length, JSON & BIN chunks, accessors, nodes, skins
 * - Rejects missing geometry, broken references, unsupported required extensions,
 *   non-finite transforms, and unsafe external URLs/paths
 * - Measures triangle/vertex counts, texture dimensions & VRAM memory, bone counts,
 *   skin weights, skeletal vs transform animation channels/durations, morph targets,
 *   and configurable runtime performance budgets.
 */
export function inspectGlbBinary(
  input: ArrayBuffer | Uint8Array,
  budget: GlbPerformanceBudget = DEFAULT_RUNTIME_GLB_BUDGET,
): GlbInspectionReport {
  const bytes =
    input instanceof Uint8Array
      ? input
      : new Uint8Array(input, 0, input.byteLength);
  try {
    return inspectGlbBinaryStrict(bytes, budget);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const hasExternalReferences = /external (buffer|image) URI/i.test(message);
    const hasNonFiniteTransforms = /non-finite/i.test(message);
    return {
      validGlb: false,
      glbVersion: 0,
      byteLength: bytes.byteLength,
      triangleCount: 0,
      vertexCount: 0,
      meshCount: 0,
      materialCount: 0,
      materialNames: [],
      textureCount: 0,
      textureDimensions: [],
      estimatedTextureMemoryMB: 0,
      hasPbrMaterials: false,
      hasSkeleton: false,
      hasValidSkinWeights: false,
      boneCount: 0,
      boneNames: [],
      animationClipCount: 0,
      animationClipNames: [],
      animationClips: [],
      hasTransformAnimation: false,
      hasSkeletalAnimation: false,
      hasMorphTargets: false,
      morphTargetCount: 0,
      extensionsRequired: [],
      extensionsUsed: [],
      hasExternalReferences,
      hasNonFiniteTransforms,
      boundingBox: null,
      classification: 'UNRIGGED MESH',
      budgetPassed: false,
      budgetViolations: [],
      validatorErrors: [message],
      warnings: [],
    };
  }
}

function inspectGlbBinaryStrict(
  bytes: Uint8Array,
  budget: GlbPerformanceBudget,
): GlbInspectionReport {
  if (bytes.byteLength < 20) {
    throw new Error(
      `Invalid GLB file: expected at least 20 bytes, received ${bytes.byteLength} bytes.`,
    );
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = view.getUint32(0, true);
  if (magic !== GLB_MAGIC) {
    throw new Error(
      'Invalid GLB file: missing binary glTF ("glTF") magic header.',
    );
  }

  const version = view.getUint32(4, true);
  if (version !== 2) {
    throw new Error(
      `Unsupported GLB version ${version}: expected glTF 2.0 binary container.`,
    );
  }

  const declaredLength = view.getUint32(8, true);
  if (declaredLength !== bytes.byteLength || declaredLength < 20) {
    throw new Error(
      `Corrupt GLB file: declared byte length (${declaredLength}) does not match actual payload (${bytes.byteLength}).`,
    );
  }

  const chunk0Length = view.getUint32(12, true);
  const chunk0Type = view.getUint32(16, true);
  if (chunk0Type !== GLB_JSON_CHUNK_TYPE) {
    throw new Error(
      'Corrupt GLB file: first chunk is not a valid glTF JSON descriptor chunk.',
    );
  }
  if (chunk0Length % 4 !== 0 || 20 + chunk0Length > bytes.byteLength) {
    throw new Error(
      'Corrupt GLB file: JSON chunk length is misaligned or exceeds file bounds.',
    );
  }

  // Locate optional BIN chunk (chunk 1) and validate chunk chain
  let binSlice: Uint8Array | null = null;
  let offset = 20 + chunk0Length;
  while (offset < bytes.byteLength) {
    if (offset + 8 > bytes.byteLength) {
      throw new Error('Corrupt GLB file: truncated trailing chunk header.');
    }
    const cLen = view.getUint32(offset, true);
    const cType = view.getUint32(offset + 4, true);
    const cStart = offset + 8;
    const cEnd = cStart + cLen;
    if (cLen % 4 !== 0 || cEnd > bytes.byteLength) {
      throw new Error(
        'Corrupt GLB file: secondary chunk length is misaligned or exceeds file bounds.',
      );
    }
    if (cType === GLB_BIN_CHUNK_TYPE && binSlice === null) {
      binSlice = bytes.subarray(cStart, cEnd);
    }
    offset = cEnd;
  }

  const jsonBytes = bytes.subarray(20, 20 + chunk0Length);
  const jsonText = new TextDecoder('utf-8')
    .decode(jsonBytes)
    .replace(/\0+$/g, '');
  let gltf: GltfJsonShape;
  try {
    gltf = JSON.parse(jsonText) as GltfJsonShape;
  } catch {
    throw new Error(
      'Corrupt GLB file: embedded glTF JSON chunk could not be parsed.',
    );
  }

  const extensionsRequired = Array.isArray(gltf.extensionsRequired)
    ? gltf.extensionsRequired.map(String)
    : [];
  const extensionsUsed = Array.isArray(gltf.extensionsUsed)
    ? gltf.extensionsUsed.map(String)
    : [];

  for (const reqExt of extensionsRequired) {
    if (!ALLOWED_GLTF_REQUIRED_EXTENSIONS.has(reqExt)) {
      throw new Error(
        `Unsupported required glTF extension "${reqExt}" is rejected for runtime safety.`,
      );
    }
  }

  const buffers = Array.isArray(gltf.buffers) ? gltf.buffers : [];
  const bufferViews = Array.isArray(gltf.bufferViews) ? gltf.bufferViews : [];
  const accessors = Array.isArray(gltf.accessors) ? gltf.accessors : [];
  const nodes = Array.isArray(gltf.nodes) ? gltf.nodes : [];
  const meshes = Array.isArray(gltf.meshes) ? gltf.meshes : [];
  const materials = Array.isArray(gltf.materials) ? gltf.materials : [];
  const textures = Array.isArray(gltf.textures) ? gltf.textures : [];
  const images = Array.isArray(gltf.images) ? gltf.images : [];
  const skins = Array.isArray(gltf.skins) ? gltf.skins : [];
  const animations = Array.isArray(gltf.animations) ? gltf.animations : [];

  // External URI security check on buffers and images
  let hasExternalReferences = false;
  for (const b of buffers) {
    if (isUnsafeExternalUri(b.uri)) {
      hasExternalReferences = true;
      throw new Error(
        `Unsafe external buffer URI "${b.uri}" detected inside GLB. All GLB resources must be self-contained.`,
      );
    }
  }
  for (const img of images) {
    if (isUnsafeExternalUri(img.uri)) {
      hasExternalReferences = true;
      throw new Error(
        `Unsafe external image URI "${img.uri}" detected inside GLB. Untrusted GLBs cannot load external URLs.`,
      );
    }
  }

  // Validate bufferViews bounds against BIN chunk
  const binLength = binSlice?.byteLength ?? 0;
  for (let i = 0; i < bufferViews.length; i += 1) {
    const bv = bufferViews[i];
    const bIdx = bv.buffer ?? 0;
    if (bIdx < 0 || bIdx >= buffers.length) {
      throw new Error(
        `Corrupt GLB: bufferView[${i}] references missing buffer ${bIdx}.`,
      );
    }
    const byteOffset = bv.byteOffset ?? 0;
    const byteLength = bv.byteLength ?? 0;
    const bufDeclaredLen = buffers[bIdx].byteLength ?? 0;
    if (byteOffset < 0 || byteLength < 0 || byteOffset + byteLength > bufDeclaredLen) {
      throw new Error(
        `Corrupt GLB: bufferView[${i}] exceeds declared buffer[${bIdx}] bounds.`,
      );
    }
    if (bIdx === 0 && !buffers[0].uri && byteOffset + byteLength > binLength) {
      throw new Error(
        `Corrupt GLB: bufferView[${i}] (${byteOffset + byteLength}B) exceeds BIN chunk size (${binLength}B).`,
      );
    }
  }

  // Validate accessor bufferView references
  for (let i = 0; i < accessors.length; i += 1) {
    const acc = accessors[i];
    if (
      acc.bufferView !== undefined &&
      (!Number.isInteger(acc.bufferView) ||
        acc.bufferView < 0 ||
        acc.bufferView >= bufferViews.length)
    ) {
      throw new Error(
        `Corrupt GLB: accessor[${i}] references invalid bufferView ${String(acc.bufferView)}.`,
      );
    }
  }

  // Validate node hierarchy and transforms
  const hierarchy = checkNodeHierarchy(nodes);
  if (hierarchy.error) {
    throw new Error(`Corrupt GLB node hierarchy: ${hierarchy.error}`);
  }
  if (hierarchy.hasNonFiniteTransforms) {
    throw new Error(
      'Invalid GLB: non-finite (NaN/Infinity) node transform detected.',
    );
  }

  // Validate meshes & compute triangle/vertex/skinning/bounding metrics
  let triangleCount = 0;
  let vertexCount = 0;
  let morphTargetCount = 0;
  let primitivesWithValidSkinWeights = 0;
  let skinnedPrimitiveCount = 0;
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  const skinnedMeshIndices = new Set<number>();
  for (const node of nodes) {
    if (node.skin !== undefined) {
      if (node.skin < 0 || node.skin >= skins.length) {
        throw new Error(
          `Corrupt GLB: node "${node.name ?? ''}" references invalid skin index ${node.skin}.`,
        );
      }
      if (node.mesh !== undefined) {
        skinnedMeshIndices.add(node.mesh);
      }
    }
    if (node.mesh !== undefined && (node.mesh < 0 || node.mesh >= meshes.length)) {
      throw new Error(
        `Corrupt GLB: node "${node.name ?? ''}" references invalid mesh index ${node.mesh}.`,
      );
    }
  }

  for (let mIdx = 0; mIdx < meshes.length; mIdx += 1) {
    const mesh = meshes[mIdx];
    const primitives = Array.isArray(mesh.primitives) ? mesh.primitives : [];
    const isSkinnedMesh = skinnedMeshIndices.has(mIdx);

    for (const prim of primitives) {
      const mode = prim.mode ?? 4;
      const attrs = prim.attributes ?? {};
      const posIdx = attrs.POSITION;
      if (posIdx === undefined || posIdx < 0 || posIdx >= accessors.length) {
        throw new Error(
          `Corrupt GLB: mesh[${mIdx}] primitive is missing a valid POSITION accessor.`,
        );
      }
      const posAcc = accessors[posIdx];
      const posCount = posAcc.count ?? 0;
      vertexCount += posCount;

      if (
        Array.isArray(posAcc.min) &&
        posAcc.min.length >= 3 &&
        Array.isArray(posAcc.max) &&
        posAcc.max.length >= 3
      ) {
        minX = Math.min(minX, posAcc.min[0]);
        minY = Math.min(minY, posAcc.min[1]);
        minZ = Math.min(minZ, posAcc.min[2]);
        maxX = Math.max(maxX, posAcc.max[0]);
        maxY = Math.max(maxY, posAcc.max[1]);
        maxZ = Math.max(maxZ, posAcc.max[2]);
      }

      if (prim.indices !== undefined) {
        if (prim.indices < 0 || prim.indices >= accessors.length) {
          throw new Error(
            `Corrupt GLB: mesh[${mIdx}] primitive references invalid indices accessor ${prim.indices}.`,
          );
        }
      }

      if (mode === 4) {
        const count =
          prim.indices !== undefined
            ? (accessors[prim.indices]?.count ?? 0)
            : posCount;
        triangleCount += Math.floor(count / 3);
      } else if (mode === 5 || mode === 6) {
        const count =
          prim.indices !== undefined
            ? (accessors[prim.indices]?.count ?? 0)
            : posCount;
        if (count >= 3) triangleCount += count - 2;
      }

      if (Array.isArray(prim.targets)) {
        morphTargetCount += prim.targets.length;
      }

      if (isSkinnedMesh) {
        skinnedPrimitiveCount += 1;
        const hasJoints =
          typeof attrs.JOINTS_0 === 'number' &&
          attrs.JOINTS_0 >= 0 &&
          attrs.JOINTS_0 < accessors.length;
        const hasWeights =
          typeof attrs.WEIGHTS_0 === 'number' &&
          attrs.WEIGHTS_0 >= 0 &&
          attrs.WEIGHTS_0 < accessors.length;
        if (hasJoints && hasWeights) {
          primitivesWithValidSkinWeights += 1;
        }
      }
    }
  }

  if (meshes.length === 0 || triangleCount === 0) {
    throw new Error(
      'Invalid GLB: file contains zero renderable mesh geometry or triangles.',
    );
  }

  // Validate skins & bone references
  const uniqueJoints = new Set<number>();
  for (let sIdx = 0; sIdx < skins.length; sIdx += 1) {
    const skin = skins[sIdx];
    if (!Array.isArray(skin.joints) || skin.joints.length === 0) {
      throw new Error(`Corrupt GLB: skin[${sIdx}] has zero joints.`);
    }
    for (const jointIdx of skin.joints) {
      if (jointIdx < 0 || jointIdx >= nodes.length) {
        throw new Error(
          `Corrupt GLB: skin[${sIdx}] references out-of-range joint node ${jointIdx}.`,
        );
      }
      uniqueJoints.add(jointIdx);
    }
    if (
      skin.inverseBindMatrices !== undefined &&
      (skin.inverseBindMatrices < 0 ||
        skin.inverseBindMatrices >= accessors.length)
    ) {
      throw new Error(
        `Corrupt GLB: skin[${sIdx}] references invalid inverseBindMatrices accessor.`,
      );
    }
  }

  const boneCount = uniqueJoints.size;
  const boneNames = [...uniqueJoints].map(
    (idx) => nodes[idx]?.name?.trim() || `Bone_${idx}`,
  );
  const hasSkeleton = skins.length > 0 && boneCount > 0;
  const hasValidSkinWeights =
    hasSkeleton &&
    (skinnedPrimitiveCount === 0 ||
      primitivesWithValidSkinWeights === skinnedPrimitiveCount);

  // Inspect textures & estimate uncompressed RGBA GPU texture VRAM (+33% mipmap overhead)
  const textureDimensions: GlbTextureDimensionInfo[] = [];
  let totalTexBytes = 0;
  let maxObservedTexDim = 0;

  for (let i = 0; i < images.length; i += 1) {
    const img = images[i];
    let width: number | null = null;
    let height: number | null = null;
    let mimeType = img.mimeType ?? 'application/octet-stream';

    if (
      binSlice &&
      typeof img.bufferView === 'number' &&
      img.bufferView >= 0 &&
      img.bufferView < bufferViews.length
    ) {
      const bv = bufferViews[img.bufferView];
      const off = bv.byteOffset ?? 0;
      const len = bv.byteLength ?? 0;
      if (off + len <= binSlice.byteLength) {
        const parsed = readEmbeddedImageDimensions(
          binSlice.subarray(off, off + len),
        );
        mimeType = img.mimeType ?? parsed.mimeType;
        width = parsed.width;
        height = parsed.height;
      }
    }

    const estBytes =
      width && height ? Math.round(width * height * 4 * 1.333) : 0;
    totalTexBytes += estBytes;
    if (width) maxObservedTexDim = Math.max(maxObservedTexDim, width);
    if (height) maxObservedTexDim = Math.max(maxObservedTexDim, height);

    textureDimensions.push({
      index: i,
      mimeType,
      width,
      height,
      estimatedMemoryBytes: estBytes,
    });
  }

  const estimatedTextureMemoryMB = Number(
    (totalTexBytes / (1024 * 1024)).toFixed(2),
  );

  // Inspect animations: distinguish skeletal vs transform vs morph channels + durations
  const animationClips: GlbAnimationClipInfo[] = [];
  let hasSkeletalAnimation = false;
  let hasTransformAnimation = false;

  for (let aIdx = 0; aIdx < animations.length; aIdx += 1) {
    const anim = animations[aIdx];
    const channels = Array.isArray(anim.channels) ? anim.channels : [];
    const samplers = Array.isArray(anim.samplers) ? anim.samplers : [];

    let durationSeconds = 0;
    let skeletalChannelCount = 0;
    let transformChannelCount = 0;
    let morphChannelCount = 0;

    for (const ch of channels) {
      const targetNode = ch.target?.node;
      const targetPath = ch.target?.path;
      if (targetPath === 'weights') {
        morphChannelCount += 1;
      } else if (
        typeof targetNode === 'number' &&
        uniqueJoints.has(targetNode)
      ) {
        skeletalChannelCount += 1;
        hasSkeletalAnimation = true;
      } else if (
        targetPath === 'translation' ||
        targetPath === 'rotation' ||
        targetPath === 'scale'
      ) {
        transformChannelCount += 1;
        hasTransformAnimation = true;
      }

      const samplerIdx = ch.sampler;
      if (
        typeof samplerIdx === 'number' &&
        samplerIdx >= 0 &&
        samplerIdx < samplers.length
      ) {
        const inputAccIdx = samplers[samplerIdx]?.input;
        if (
          typeof inputAccIdx === 'number' &&
          inputAccIdx >= 0 &&
          inputAccIdx < accessors.length
        ) {
          const maxArr = accessors[inputAccIdx]?.max;
          if (Array.isArray(maxArr) && typeof maxArr[0] === 'number') {
            durationSeconds = Math.max(durationSeconds, maxArr[0]);
          }
        }
      }
    }

    animationClips.push({
      name: anim.name?.trim() || `Clip_${aIdx + 1}`,
      durationSeconds: Number(durationSeconds.toFixed(3)),
      channelCount: channels.length,
      skeletalChannelCount,
      transformChannelCount,
      morphChannelCount,
    });
  }

  const animationClipCount = animations.length;
  const animationClipNames = animationClips.map((c) => c.name);
  const hasPbrMaterials = materials.some((m) =>
    Boolean(m.pbrMetallicRoughness),
  );
  const materialNames = materials.map(
    (m, idx) => m.name?.trim() || `Material_${idx + 1}`,
  );

  const classification = classifyCharacterCapabilities({
    hasSkeleton,
    animationClipCount,
  });

  // Evaluate configurable runtime performance budgets
  const budgetViolations: string[] = [];
  if (triangleCount > budget.maxTriangles) {
    budgetViolations.push(
      `Triangle count (${triangleCount.toLocaleString()}) exceeds runtime budget (${budget.maxTriangles.toLocaleString()}).`,
    );
  }
  if (bytes.byteLength > budget.maxFileSizeBytes) {
    budgetViolations.push(
      `GLB file size (${(bytes.byteLength / (1024 * 1024)).toFixed(2)} MB) exceeds budget (${(budget.maxFileSizeBytes / (1024 * 1024)).toFixed(0)} MB).`,
    );
  }
  if (textures.length > budget.maxTextureCount) {
    budgetViolations.push(
      `Texture count (${textures.length}) exceeds budget (${budget.maxTextureCount}).`,
    );
  }
  if (maxObservedTexDim > budget.maxTextureDimension) {
    budgetViolations.push(
      `Texture resolution (${maxObservedTexDim}px) exceeds budget (${budget.maxTextureDimension}px).`,
    );
  }
  if (estimatedTextureMemoryMB > budget.maxEstimatedTextureMemoryMB) {
    budgetViolations.push(
      `Estimated GPU texture VRAM (${estimatedTextureMemoryMB} MB) exceeds budget (${budget.maxEstimatedTextureMemoryMB} MB).`,
    );
  }
  if (boneCount > budget.maxBones) {
    budgetViolations.push(
      `Skeleton bone count (${boneCount}) exceeds runtime budget (${budget.maxBones}).`,
    );
  }

  const warnings: string[] = [];
  if (!hasSkeleton) {
    warnings.push(
      'Static mesh: no skeletal rig detected (Rodin v2.5 outputs unrigged meshes; use the Skeletal Rigging stage for humanoid rigging).',
    );
  } else if (!hasValidSkinWeights) {
    warnings.push(
      'Skeleton detected, but skinned mesh primitives are missing JOINTS_0 or WEIGHTS_0 skinning attributes.',
    );
  }
  if (textures.length === 0) {
    warnings.push('No embedded textures detected in GLB.');
  }
  if (morphTargetCount === 0) {
    warnings.push(
      'No facial morph targets detected (Meshy auto-rigging does not provide facial blendshapes or phoneme lip-sync).',
    );
  }

  const boundingBox =
    Number.isFinite(minX) && Number.isFinite(maxX)
      ? {
          width: Number(Math.max(0, maxX - minX).toFixed(4)),
          height: Number(Math.max(0, maxY - minY).toFixed(4)),
          depth: Number(Math.max(0, maxZ - minZ).toFixed(4)),
        }
      : null;

  return {
    validGlb: true,
    glbVersion: version,
    byteLength: bytes.byteLength,
    triangleCount,
    vertexCount,
    meshCount: meshes.length,
    materialCount: materials.length,
    materialNames,
    textureCount: Math.max(textures.length, images.length),
    textureDimensions,
    estimatedTextureMemoryMB,
    hasPbrMaterials,
    hasSkeleton,
    hasValidSkinWeights,
    boneCount,
    boneNames,
    animationClipCount,
    animationClipNames,
    animationClips,
    hasTransformAnimation,
    hasSkeletalAnimation,
    hasMorphTargets: morphTargetCount > 0,
    morphTargetCount,
    extensionsRequired,
    extensionsUsed,
    hasExternalReferences,
    hasNonFiniteTransforms: hierarchy.hasNonFiniteTransforms,
    boundingBox,
    classification,
    budgetPassed: budgetViolations.length === 0,
    budgetViolations,
    validatorErrors: [],
    warnings,
  };
}

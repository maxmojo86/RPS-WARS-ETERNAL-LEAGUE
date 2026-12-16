import type {
  CharacterAssetClassification,
  GlbInspectionReport,
} from './characterLabTypes.ts';

const GLB_MAGIC = 0x46546c67; // ASCII "glTF" little-endian
const GLB_JSON_CHUNK_TYPE = 0x4e4f534a; // ASCII "JSON" little-endian

interface GltfJsonShape {
  asset?: { version?: string; generator?: string };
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
  accessors?: Array<{
    count?: number;
    min?: number[];
    max?: number[];
  }>;
  materials?: Array<{
    name?: string;
    pbrMetallicRoughness?: Record<string, unknown>;
    normalTexture?: unknown;
    occlusionTexture?: unknown;
    emissiveTexture?: unknown;
  }>;
  textures?: unknown[];
  images?: unknown[];
  skins?: Array<{
    name?: string;
    joints?: number[];
  }>;
  animations?: Array<{
    name?: string;
    channels?: unknown[];
    samplers?: unknown[];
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

/**
 * Inspects a binary GLB buffer (ArrayBuffer or Uint8Array) to verify GLB 2.0
 * header integrity and extract triangle count, materials, textures, skeleton,
 * animation clips, morph targets, and rig/animation classification.
 */
export function inspectGlbBinary(
  input: ArrayBuffer | Uint8Array,
): GlbInspectionReport {
  const bytes =
    input instanceof Uint8Array
      ? input
      : new Uint8Array(input, 0, input.byteLength);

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
  if (declaredLength > bytes.byteLength || declaredLength < 20) {
    throw new Error(
      `Corrupt GLB file: declared byte length (${declaredLength}) exceeds actual payload (${bytes.byteLength}).`,
    );
  }

  const chunk0Length = view.getUint32(12, true);
  const chunk0Type = view.getUint32(16, true);
  if (chunk0Type !== GLB_JSON_CHUNK_TYPE) {
    throw new Error(
      'Corrupt GLB file: first chunk is not a valid glTF JSON descriptor chunk.',
    );
  }
  if (20 + chunk0Length > bytes.byteLength) {
    throw new Error(
      'Corrupt GLB file: JSON chunk length exceeds file bounds.',
    );
  }

  const jsonBytes = bytes.subarray(20, 20 + chunk0Length);
  const jsonText = new TextDecoder('utf-8').decode(jsonBytes).replace(/\0+$/g, '');
  let gltf: GltfJsonShape;
  try {
    gltf = JSON.parse(jsonText) as GltfJsonShape;
  } catch {
    throw new Error('Corrupt GLB file: embedded glTF JSON chunk could not be parsed.');
  }

  const accessors = Array.isArray(gltf.accessors) ? gltf.accessors : [];
  const meshes = Array.isArray(gltf.meshes) ? gltf.meshes : [];
  const materials = Array.isArray(gltf.materials) ? gltf.materials : [];
  const textures = Array.isArray(gltf.textures) ? gltf.textures : [];
  const skins = Array.isArray(gltf.skins) ? gltf.skins : [];
  const animations = Array.isArray(gltf.animations) ? gltf.animations : [];

  let triangleCount = 0;
  let vertexCount = 0;
  let morphTargetCount = 0;
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  for (const mesh of meshes) {
    const primitives = Array.isArray(mesh.primitives) ? mesh.primitives : [];
    for (const prim of primitives) {
      const mode = prim.mode ?? 4; // 4 = TRIANGLES default in glTF 2.0
      const posIdx = prim.attributes?.POSITION;
      const posAcc =
        typeof posIdx === 'number' ? accessors[posIdx] : undefined;
      const posCount = posAcc?.count ?? 0;
      vertexCount += posCount;

      if (
        Array.isArray(posAcc?.min) &&
        posAcc.min.length >= 3 &&
        Array.isArray(posAcc?.max) &&
        posAcc.max.length >= 3
      ) {
        minX = Math.min(minX, posAcc.min[0]);
        minY = Math.min(minY, posAcc.min[1]);
        minZ = Math.min(minZ, posAcc.min[2]);
        maxX = Math.max(maxX, posAcc.max[0]);
        maxY = Math.max(maxY, posAcc.max[1]);
        maxZ = Math.max(maxZ, posAcc.max[2]);
      }

      if (mode === 4) {
        if (typeof prim.indices === 'number') {
          const idxCount = accessors[prim.indices]?.count ?? 0;
          triangleCount += Math.floor(idxCount / 3);
        } else {
          triangleCount += Math.floor(posCount / 3);
        }
      } else if (mode === 5 || mode === 6) {
        // TRIANGLE_STRIP or TRIANGLE_FAN
        const count =
          typeof prim.indices === 'number'
            ? (accessors[prim.indices]?.count ?? 0)
            : posCount;
        if (count >= 3) triangleCount += count - 2;
      }

      if (Array.isArray(prim.targets)) {
        morphTargetCount += prim.targets.length;
      }
    }
  }

  let boneCount = 0;
  const uniqueJoints = new Set<number>();
  for (const skin of skins) {
    if (Array.isArray(skin.joints)) {
      for (const jointIdx of skin.joints) {
        uniqueJoints.add(jointIdx);
      }
    }
  }
  boneCount = uniqueJoints.size;
  const hasSkeleton = skins.length > 0 && boneCount > 0;
  const animationClipCount = animations.length;
  const animationClipNames = animations.map(
    (clip, idx) => clip.name?.trim() || `Clip_${idx + 1}`,
  );
  const hasPbrMaterials = materials.some(
    (m) => Boolean(m.pbrMetallicRoughness),
  );
  const materialNames = materials.map(
    (m, idx) => m.name?.trim() || `Material_${idx + 1}`,
  );

  const classification = classifyCharacterCapabilities({
    hasSkeleton,
    animationClipCount,
  });

  const warnings: string[] = [];
  if (meshes.length === 0 || triangleCount === 0) {
    warnings.push('GLB contains zero triangle geometry.');
  }
  if (!hasSkeleton) {
    warnings.push(
      'Static mesh: no skeletal rig detected (Rodin v2.5 generates unrigged meshes; rigging requires a downstream pipeline).',
    );
  }
  if (textures.length === 0) {
    warnings.push('No embedded or referenced textures detected in GLB.');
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
    textureCount: textures.length,
    hasPbrMaterials,
    hasSkeleton,
    boneCount,
    animationClipCount,
    animationClipNames,
    hasMorphTargets: morphTargetCount > 0,
    morphTargetCount,
    boundingBox,
    classification,
    warnings,
  };
}

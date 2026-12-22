import {
  DEFAULT_RUNTIME_GLB_BUDGET,
  type GlbInspectionReport,
  type GlbPerformanceBudget,
} from '../../shared/characterLabTypes.ts';
import { inspectGlbBinary } from '../../shared/glbInspector.ts';

interface GltfValidatorMessage {
  code: string;
  message: string;
  severity: number; // 0 = error, 1 = warning, 2 = info, 3 = hint
  pointer?: string;
}

interface GltfValidatorResult {
  issues?: {
    numErrors?: number;
    numWarnings?: number;
    messages?: GltfValidatorMessage[];
  };
}

let cachedValidateBytes:
  | ((
      data: Uint8Array,
      options?: {
        maxIssues?: number;
        externalResourceFunction?: (uri: string) => Promise<Uint8Array>;
      },
    ) => Promise<GltfValidatorResult>)
  | null = null;

async function getGltfValidateBytes() {
  if (cachedValidateBytes) return cachedValidateBytes;
  const mod = (await import('gltf-validator')) as unknown as {
    validateBytes?: typeof cachedValidateBytes;
    default?: { validateBytes?: typeof cachedValidateBytes };
  };
  const fn = mod.validateBytes ?? mod.default?.validateBytes ?? null;
  cachedValidateBytes = fn;
  return fn;
}

/**
 * Full server-side GLB validation pipeline:
 * 1. Fast binary structural, skinning, animation, texture VRAM, external URI,
 *    transform finiteness, and runtime budget inspection via `inspectGlbBinary`.
 * 2. Official Khronos `gltf-validator` spec validation with external resource
 *    resolution strictly blocked.
 */
export async function validateGlbServer(
  buffer: Buffer | Uint8Array,
  budget: GlbPerformanceBudget = DEFAULT_RUNTIME_GLB_BUDGET,
): Promise<GlbInspectionReport> {
  const bytes =
    buffer instanceof Uint8Array
      ? new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength)
      : new Uint8Array(buffer);

  const report = inspectGlbBinary(bytes, budget);
  if (!report.validGlb) {
    return report;
  }

  const validateBytes = await getGltfValidateBytes();
  if (!validateBytes) {
    report.warnings.push(
      'Khronos gltf-validator module unavailable; relied on structural binary inspection.',
    );
    return report;
  }

  try {
    const result = await validateBytes(bytes, {
      maxIssues: 32,
      externalResourceFunction: async (uri: string) => {
        throw new Error(`External GLB resource forbidden: ${uri}`);
      },
    });

    const messages = result.issues?.messages ?? [];
    const errors = messages.filter((m) => m.severity === 0);
    const warnings = messages.filter((m) => m.severity === 1);

    for (const err of errors) {
      report.validatorErrors.push(
        `gltf-validator [${err.code}]${err.pointer ? ` (${err.pointer})` : ''}: ${err.message}`,
      );
    }
    for (const warn of warnings.slice(0, 6)) {
      report.warnings.push(`gltf-validator [${warn.code}]: ${warn.message}`);
    }

    if (errors.length > 0) {
      report.validGlb = false;
    }
  } catch (err) {
    report.validGlb = false;
    report.validatorErrors.push(
      `gltf-validator execution failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  return report;
}

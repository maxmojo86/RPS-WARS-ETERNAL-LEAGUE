declare module 'gltf-validator' {
  export interface GltfValidationMessage {
    code: string;
    message: string;
    severity: number; // 0 = Error, 1 = Warning, 2 = Info, 3 = Hint
    pointer?: string;
  }

  export interface GltfValidationReport {
    uri?: string;
    mimeType?: string;
    validatorVersion: string;
    issues: {
      numErrors: number;
      numWarnings: number;
      numInfos: number;
      numHints: number;
      messages: GltfValidationMessage[];
      truncated: boolean;
    };
    info?: {
      version?: string;
      generator?: string;
      extensionsUsed?: string[];
      extensionsRequired?: string[];
      hasTextures?: boolean;
      hasAnimations?: boolean;
      hasSkins?: boolean;
      hasMorphTargets?: boolean;
      totalTriangleCount?: number;
      totalVertexCount?: number;
    };
  }

  export function validateBytes(
    data: Uint8Array,
    options?: {
      uri?: string;
      maxIssues?: number;
      ignoredIssues?: string[];
      externalResourceFunction?: (uri: string) => Promise<Uint8Array>;
    },
  ): Promise<GltfValidationReport>;
}

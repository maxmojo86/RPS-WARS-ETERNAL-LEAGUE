import path from 'node:path';
import { CommentatorAssetManager } from './assetManager.ts';
import { CharacterLabAuthManager } from './auth.ts';
import { CharacterLabJobStore } from './jobStore.ts';
import {
  createOfficialFalAdapter,
  type FalClientAdapter,
} from './rodinService.ts';

export interface CharacterLabAssetManagerAdapter {
  auth: CharacterLabAuthManager;
  jobStore: CharacterLabJobStore;
  assetManager: CommentatorAssetManager;
  fal: FalClientAdapter;
  extraAllowedHosts: string[];
  minPollIntervalMs: number;
}

export function createRouterDeps(
  overrides?: Partial<CharacterLabAssetManagerAdapter>,
): CharacterLabAssetManagerAdapter {
  const rootDir = process.cwd();
  const dataDir = path.resolve(rootDir, '.data');
  const publicDir = path.resolve(rootDir, 'public');

  return {
    auth:
      overrides?.auth ??
      new CharacterLabAuthManager({
        dataDir,
      }),
    jobStore:
      overrides?.jobStore ??
      new CharacterLabJobStore({
        dataDir,
      }),
    assetManager:
      overrides?.assetManager ??
      new CommentatorAssetManager({
        publicDir,
      }),
    fal: overrides?.fal ?? createOfficialFalAdapter(),
    extraAllowedHosts: overrides?.extraAllowedHosts ?? [],
    minPollIntervalMs: overrides?.minPollIntervalMs ?? 1200,
  };
}

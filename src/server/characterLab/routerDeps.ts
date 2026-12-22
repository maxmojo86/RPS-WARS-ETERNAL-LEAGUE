import type { CharacterLabAssetManager } from './assetManager.ts';
import type { CharacterLabAuthManager } from './auth.ts';
import type { ICharacterLabStore } from './durableStore.ts';
import type { MeshyFalAdapter } from './meshyService.ts';
import type { RodinFalAdapter } from './rodinService.ts';
import type { FalWebhookVerifier } from './webhookVerifier.ts';

export interface CharacterLabRouterDeps {
  dataDir?: string;
  publicAssetsDir?: string;
  privateAssetsDir?: string;
  store?: ICharacterLabStore;
  auth?: CharacterLabAuthManager;
  rodinAdapter?: RodinFalAdapter;
  meshyAdapter?: MeshyFalAdapter;
  assetManager?: CharacterLabAssetManager;
  webhookVerifier?: FalWebhookVerifier;
  getFalKey?: () => string | undefined;
  getNodeEnv?: () => string | undefined;
  getEnvPasscode?: () => string | undefined;
  getAllowLocalBootstrap?: () => boolean;
  getEnvRodinEnabled?: () => boolean;
  getEnvRiggingEnabled?: () => boolean;
  getStorageDurable?: () => boolean;
  getRodinDailyLimit?: () => number;
  getRiggingDailyLimit?: () => number;
  getDailyBudgetUsd?: () => number;
  getLiveImportedCommentatorsEnabled?: () => boolean;
  getWebhookBaseUrl?: () => string | undefined;
  extraAllowedArtifactHosts?: string[];
  allowHttpForAllowedHosts?: boolean;
  fetchImpl?: typeof fetch;
}

/** Alias preserved for server.ts imports */
export type CharacterLabAssetManagerAdapter = CharacterLabRouterDeps;

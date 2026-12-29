import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, {
  type Express,
  type NextFunction,
  type Request,
  type Response,
} from 'express';
import { createCharacterLabRuntime } from './src/server/characterLab/router.ts';
import type { CharacterLabRouterDeps } from './src/server/characterLab/routerDeps.ts';
import { redactSecrets } from './src/server/characterLab/security.ts';
import {
  createFanzoneRuntime,
  type FanzoneRuntimeDeps,
} from './src/server/fanzone/router.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface CreateServerOptions {
  characterLabDeps?: Partial<CharacterLabRouterDeps>;
  fanzoneDeps?: FanzoneRuntimeDeps;
  mode?: 'development' | 'production' | 'api_only';
  trustProxy?: boolean | number | string;
}

function resolveTrustProxySetting(
  explicit?: boolean | number | string,
): boolean | number | string {
  if (explicit !== undefined) return explicit;
  const raw = (process.env.CHARACTER_LAB_TRUST_PROXY ?? 'false').trim().toLowerCase();
  if (raw === '' || raw === 'false' || raw === '0') return false;
  if (raw === 'true') return 1;
  const num = Number.parseInt(raw, 10);
  if (Number.isInteger(num) && num >= 1 && num <= 5) return num;
  return raw;
}

export async function createServerApp(
  options: CreateServerOptions = {},
): Promise<Express> {
  const app = express();
  app.disable('x-powered-by');
  // Never blindly trust arbitrary X-Forwarded-For unless CHARACTER_LAB_TRUST_PROXY is configured
  app.set('trust proxy', resolveTrustProxySetting(options.trustProxy));

  const runtime = createCharacterLabRuntime(options.characterLabDeps);
  const fanzoneRuntime = createFanzoneRuntime(options.fanzoneDeps);

  // Public health check endpoint for Render / load balancers (ZERO secrets exposed)
  app.get('/healthz', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json({
      ok: true,
      status: 'healthy',
      service: 'rpsn-eternal-league',
      timestamp: new Date().toISOString(),
    });
  });

  // Public read-only approved broadcast commentator asset manifest feed
  // Zero fal calls, zero Character Lab authentication or secret exposure
  app.get('/api/broadcast/commentator-assets', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'public, max-age=15');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const enabled = runtime.getLiveImportedCommentatorsEnabled();
    const payload =
      runtime.assetManager.getPublicBroadcastCommentatorAssets(enabled);
    res.status(200).json(payload);
  });

  // Public read-only serving of approved immutable commentator assets (works in dev & prod)
  const publicAssetsDir = runtime.assetManager.getPublicAssetsDir();
  if (fs.existsSync(publicAssetsDir)) {
    app.use(
      '/assets/characters',
      (_req: Request, res: Response, next: NextFunction) => {
        res.setHeader('X-Content-Type-Options', 'nosniff');
        next();
      },
      express.static(publicAssetsDir, {
        fallthrough: true,
        etag: true,
        maxAge: '1d',
      }),
    );
  }

  // Private Character Lab V2 API routes (no wildcard CORS, private no-store headers)
  app.use('/api/character-lab', runtime.router);

  // Public read-only serving of explicitly approved RPSN FANZONE artwork ONLY
  if (fs.existsSync(fanzoneRuntime.publicAssetsDir)) {
    app.use(
      '/assets/fanzone',
      (_req: Request, res: Response, next: NextFunction) => {
        res.setHeader('X-Content-Type-Options', 'nosniff');
        next();
      },
      express.static(fanzoneRuntime.publicAssetsDir, {
        fallthrough: true,
        etag: true,
        maxAge: '1h',
      }),
    );
  }

  // RPSN FANZONE Public Portal & Broadcast Feed API
  app.use('/api/fanzone', fanzoneRuntime.publicRouter);

  // Private Authenticated RPSN Commercial Manager API (separate from Character Lab)
  app.use('/api/commercial-admin', fanzoneRuntime.adminRouter);

  // Express error handler (handles oversized payloads & unexpected errors with secret redaction)
  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    const type = (err as { type?: string })?.type;
    const status =
      (err as { status?: number; statusCode?: number })?.status ??
      (err as { statusCode?: number })?.statusCode ??
      500;

    if (type === 'entity.too.large' || status === 413) {
      res.status(413).json({
        error: {
          code: 'IMAGE_TOO_LARGE',
          message: 'Request payload exceeds the maximum permitted upload size.',
          remedy: 'Resize reference images under 12 MB each before uploading.',
          retryable: false,
        },
      });
      return;
    }

    if (type === 'entity.parse.failed') {
      res.status(400).json({
        error: {
          code: 'INVALID_INPUT_SCHEMA',
          message: 'Malformed JSON request body.',
          remedy: 'Send valid JSON request data.',
          retryable: false,
        },
      });
      return;
    }

    res.status(status >= 400 && status < 600 ? status : 500).json({
      error: {
        code: 'INTERNAL_ERROR',
        message: redactSecrets(
          err instanceof Error ? err.message : 'Unexpected server error.',
        ),
        remedy: 'Inspect server logs or retry the action.',
        retryable: false,
      },
    });
  });

  const distDir = path.resolve(__dirname, 'dist');
  const distIndexHtml = path.join(distDir, 'index.html');
  const isRunningViaTsx =
    process.execArgv.some((arg) => arg.includes('tsx')) ||
    Boolean(process.env.TSX_TSCONFIG_PATH);

  const resolvedMode: 'development' | 'production' | 'api_only' =
    options.mode ??
    (process.env.NODE_ENV === 'production' ||
    (!isRunningViaTsx &&
      process.env.NODE_ENV !== 'development' &&
      fs.existsSync(distIndexHtml))
      ? 'production'
      : 'development');

  if (resolvedMode === 'development') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else if (resolvedMode === 'production') {
    app.use(express.static(distDir));
    app.get('*', (req, res) => {
      if (req.path.startsWith('/api/')) {
        res.status(404).json({
          error: {
            code: 'JOB_NOT_FOUND',
            message: 'API endpoint not found.',
            remedy: 'Check the API route path.',
            retryable: false,
          },
        });
        return;
      }
      res.sendFile(distIndexHtml);
    });
  }

  return app;
}

const isDirectEntry =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectEntry) {
  const port = Number(process.env.PORT ?? 3000);
  createServerApp()
    .then((app) => {
      app.listen(port, '0.0.0.0', () => {
        const falReady = Boolean(process.env.FAL_KEY?.trim());
        const envRodin = process.env.CHARACTER_LAB_ENABLED === 'true';
        const envRig = process.env.CHARACTER_LAB_RIGGING_ENABLED === 'true';
        console.log(
          `[RPSN Server] Listening on http://0.0.0.0:${port} (FAL_KEY: ${falReady ? 'configured' : 'absent'}, Rodin: ${envRodin ? 'armed' : 'locked'}, Rigging: ${envRig ? 'armed' : 'locked'})`,
        );
      });
    })
    .catch((err) => {
      console.error(
        '[RPSN Server] Startup failed:',
        redactSecrets(err instanceof Error ? err.stack ?? err.message : String(err)),
      );
      process.exit(1);
    });
}

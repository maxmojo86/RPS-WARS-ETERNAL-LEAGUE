import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { createCharacterLabRouter } from './src/server/characterLab/router.ts';
import type { CharacterLabAssetManagerAdapter } from './src/server/characterLab/routerDeps.ts';
import { redactSecrets } from './src/server/characterLab/security.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface CreateServerOptions {
  characterLabDeps?: Partial<CharacterLabAssetManagerAdapter>;
  mode?: 'development' | 'production' | 'api_only';
}

export async function createServerApp(
  options: CreateServerOptions = {},
): Promise<Express> {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  // Private Character Lab API routes (no wildcard CORS)
  app.use(
    '/api/character-lab',
    createCharacterLabRouter(options.characterLabDeps),
  );

  // Express error handler (handles oversized payloads & unexpected errors with secret redaction)
  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    const type = (err as { type?: string })?.type;
    const status = (err as { status?: number; statusCode?: number })?.status ??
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
  const isRunningViaTsx = process.execArgv.some((arg) => arg.includes('tsx')) ||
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
    const publicDir = path.resolve(__dirname, 'public');
    if (fs.existsSync(publicDir)) {
      // Serve newly approved public/assets/characters/... even after vite build
      app.use('/assets/characters', express.static(path.join(publicDir, 'assets', 'characters')));
    }
    app.use(express.static(distDir));
    app.get('*', (req, res) => {
      if (req.path.startsWith('/api/')) {
        res.status(404).json({
          error: {
            code: 'JOB_NOT_FOUND',
            message: 'API endpoint not found.',
            remedy: 'Check the Character Lab API route path.',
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
        console.log(
          `[RPSN Server] Listening on http://0.0.0.0:${port} (Character Lab FAL_KEY: ${falReady ? 'configured' : 'absent — generation disabled'})`,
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

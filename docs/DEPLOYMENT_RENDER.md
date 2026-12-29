# Deploying RPS WARS: THE ETERNAL LEAGUE on Render

This guide covers deploying **RPS WARS: THE ETERNAL LEAGUE** (including the private **RPSN Character Lab V2** asset pipeline) as a Render Node.js Web Service while keeping paid fal API generation locked by default.

## 1. Runtime & Build Commands

- **Node.js version**: Pinned to `22.24.0` via `.node-version` and `package.json` (`engines.node: ">=22.14.0 <23.0.0"`). Node 22 provides built-in native TypeScript stripping (`node server.ts`) and built-in `node:sqlite` (`DatabaseSync`) with zero native addon compilation.
- **Build Command**: `npm ci && npm run build`
- **Start Command**: `npm start` (binds to `0.0.0.0:${PORT || 3000}`)
- **Health Check Path**: `GET /healthz` (returns HTTP 200 JSON with zero secrets)

## 2. Persistent Storage vs Render Free Ephemeral Disk

- **Render Free tier local disks are ephemeral** and are wiped on every restart, sleep/wake cycle, or redeploy.
- Because Character Lab V2 tracks daily paid quotas, USD spending caps, single-use approvals, and unresolved fal `request_id` records in SQLite WAL (`CHARACTER_LAB_DATA_DIR/character-lab.sqlite`), losing disk state would risk duplicate billing or lost jobs.
- Therefore, **paid generation fails closed in production** whenever `CHARACTER_LAB_STORAGE_DURABLE` is not explicitly `"true"`.
- **Public broadcast remains 100% operational** even if Character Lab is locked or storage is ephemeral.
- To run paid Character Lab generation on Render:
  1. Use a Render Starter (or higher) plan with a **Render Persistent Disk** mounted at `/var/data/rpsn` (or connect a hosted relational database via the `ICharacterLabStore` adapter).
  2. Set `CHARACTER_LAB_DATA_DIR=/var/data/rpsn/data`.
  3. Set `CHARACTER_LAB_PUBLIC_ASSETS_DIR=/var/data/rpsn/public-assets/characters`.
  4. Set `CHARACTER_LAB_STORAGE_DURABLE=true`.

## 3. Environment Variables Reference

| Variable | Default | Required in Prod | Purpose |
| --- | --- | --- | --- |
| `NODE_ENV` | `development` | `production` | Activates production security locks (disables bootstrap claiming, requires passcode & durable storage gate). |
| `PORT` | `3000` | Provided by Render | HTTP listen port (`0.0.0.0`). |
| `CHARACTER_LAB_TRUST_PROXY` | `false` | `"1"` on Render | Enables safe Express `req.ip` behind Render's single reverse proxy without trusting spoofed `X-Forwarded-For` hops. |
| `CHARACTER_LAB_PASSCODE` | _(unset)_ | **Yes** (locks Lab if unset) | Server-side operator passcode. Never expose to frontend. |
| `FAL_KEY` | _(unset)_ | Only for paid runs | Server-side fal API key. Never prefix with `VITE_`. |
| `CHARACTER_LAB_ENABLED` | `false` | `false` until pilot | Non-overridable server gate for `fal-ai/hyper3d/rodin/v2.5`. UI toggles cannot enable this when `false`. |
| `CHARACTER_LAB_RIGGING_ENABLED` | `false` | `false` until pilot | Non-overridable server gate for `fal-ai/meshy/rigging`. UI toggles cannot enable this when `false`. |
| `CHARACTER_LAB_DAILY_LIMIT` | `1` | `1` recommended | Max Rodin v2.5 jobs per UTC day (counts queued, processing, unresolved, completed). |
| `CHARACTER_LAB_RIGGING_DAILY_LIMIT` | `1` | `1` recommended | Max Meshy rigging jobs per UTC day. |
| `CHARACTER_LAB_DAILY_BUDGET_USD` | `2.00` | `2.00` recommended | Global daily USD spending reservation ceiling across Rodin + Meshy. |
| `CHARACTER_LAB_STORAGE_DURABLE` | `false` in prod | `true` only on persistent disk | Blocks paid submissions on ephemeral disks. |
| `CHARACTER_LAB_DATA_DIR` | `./.data` | `/var/data/rpsn/data` | Private SQLite WAL database & private candidate artifact cache. |
| `CHARACTER_LAB_PUBLIC_ASSETS_DIR` | `./public/assets/characters` | `/var/data/rpsn/public-assets/characters` | Public read-only immutable approved versions (`versions/v<N>/model.glb`, `manifest.json`, `active.json`). |
| `CHARACTER_LAB_WEBHOOK_BASE_URL` | `disabled` / _(unset)_ | Optional | Public HTTPS origin for Ed25519-signed fal webhooks (`/api/character-lab/webhooks/fal`). Leave empty, unset, or `"disabled"` to disable webhook registration and use authenticated server-side fal queue polling. |
| `CHARACTER_LAB_LIVE_IMPORTED_COMMENTATORS` | `false` | `false` until verified | Enables public broadcast booth (`vance`, `mara`, `brix`) to load active approved GLBs at safe phase boundaries (`pre_match`/`post_match`). |
| `CHARACTER_LAB_ALLOW_LOCAL_BOOTSTRAP` | `false` | **Always `false`** | Ignored in `NODE_ENV=production`; only for explicit local dev onboarding. |

## 4. Public Approved Asset Delivery

- Unapproved candidate downloads stay strictly inside `CHARACTER_LAB_DATA_DIR/private-assets/<jobId>/` and require operator authentication via `GET /api/character-lab/jobs/:id/artifact`.
- Approved immutable assets are written to `CHARACTER_LAB_PUBLIC_ASSETS_DIR/<commentatorId>/versions/v<N>/` and served read-only at `/assets/characters/...`.
- The public broadcast reads **only** `GET /api/broadcast/commentator-assets` (no auth, no fal calls, no Character Lab dependency).

## 5. Checklist for a Future Manually Approved Single-Character Pilot (Rodin + Meshy)

1. Confirm persistent storage is mounted (`CHARACTER_LAB_STORAGE_DURABLE=true`) and `GET /api/character-lab/diagnostics` reports `storeHealthy: true`.
2. Set `CHARACTER_LAB_PASSCODE` (16+ random chars) and `FAL_KEY` in Render Dashboard.
3. Keep caps tight: `CHARACTER_LAB_DAILY_LIMIT=1`, `CHARACTER_LAB_RIGGING_DAILY_LIMIT=1`, `CHARACTER_LAB_DAILY_BUDGET_USD=2.00` (covers 1 Rodin `$0.40` + 1 Meshy rigged/animated `$0.32` = `$0.72` total).
4. Set `CHARACTER_LAB_ENABLED=true` (keep `CHARACTER_LAB_RIGGING_ENABLED=false` first) and redeploy.
5. Sign in at `/character-lab`, select **Vance Sterling (`vance`)**, upload 1–3 clean single-character reference images in **Reference Studio**.
6. In **Mesh Generation**, keep pilot defaults (`Gen-2.5-High`, `20K Triangle`, `glb`, `PBR`, `TAPose=true`, `texture_delight=true`, `preview_render=true`, `hd_texture=false`, `enable_safety_checker=true`), request a single-use approval quote (`$0.40`), and submit.
7. Monitor in **Mesh Inspection**; verify Khronos `gltf-validator` pass, triangle/VRAM budgets, and clean T/A pose; approve as immutable **v1** (do not activate in live broadcast yet).
8. Set `CHARACTER_LAB_ENABLED=false` and `CHARACTER_LAB_RIGGING_ENABLED=true`, redeploy, open **Skeletal Rigging**, select `vance` **v1**, verify humanoid checklist, keep defaults (`height_meters=1.7`, standard skeleton, `include_fingers=false`, `enable_animation=true`, `animation_action_id=0`), request single-use approval (`$0.32`), and submit.
9. Compare **v1 Source Mesh vs Rigged GLB** side-by-side in **Mesh Inspection** / **Animation Preview**, verify valid skin weights & bones, approve as immutable **v2**, and activate pointer to **v2**.
10. Set `CHARACTER_LAB_RIGGING_ENABLED=false` (lock spending back off), enable `CHARACTER_LAB_LIVE_IMPORTED_COMMENTATORS=true`, verify booth swap occurs at a `pre_match`/`post_match` boundary in **Broadcast Preview** and OBS mode, and confirm rollback to **v1** or procedural fallback works cleanly.

## 6. RPSN FANZONE & Commercial Manager Production Configuration

- **Package Lock Alignment**: The repository standardizes on `npm` with a committed `package-lock.json` matching `npm ci && npm run build` in `render.yaml` (`bun.lock` removed).
- **Independent Commercial Admin Auth**: `/commercial-admin` and `/api/commercial-admin/*` use their own `CommercialAdminAuthManager` (`COMMERCIAL_ADMIN_PASSCODE`, `COMMERCIAL_ADMIN_ALLOW_LOCAL_BOOTSTRAP`), completely separate from Character Lab credentials.
- **Public vs Private Artwork Separation**: Pending FanZone uploads are stored strictly in `FANZONE_DATA_DIR/private-assets/` and require authenticated Commercial Manager Bearer access. Approved files are copied to `FANZONE_PUBLIC_ASSETS_DIR` (`/assets/fanzone/...`) and immediately unlinked on rejection, suspension, or emergency removal.
- **Additional Environment Variables**:
  - `COMMERCIAL_ADMIN_PASSCODE`: Required in production to sign into `/commercial-admin`.
  - `COMMERCIAL_ADMIN_ALLOW_LOCAL_BOOTSTRAP`: Set to `false` in production (ignored when `NODE_ENV=production`).
  - `FANZONE_DATA_DIR`: Persistent disk path for `fanzone.sqlite` and private pending uploads (e.g., `/var/data/rpsn/fanzone-data`).
  - `FANZONE_PUBLIC_ASSETS_DIR`: Persistent disk path for approved public FanZone textures (e.g., `/var/data/rpsn/public-assets/fanzone`).
- **Payments & Database Upgrade Path**:
  - Checkout currently runs via `SandboxPaymentProvider` (no real payment charges). The `IPaymentProvider` interface (`src/server/fanzone/paymentProvider.ts`) is structured to plug in live **Stripe Checkout** (`STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`) with server-side webhook verification once live billing is desired.
  - The relational schema (`packages`, `fans`, `sponsors`, `assets`, `campaigns`, `placements`, `payments`, `adopted_supporters`, `exposure_events`, `audit_logs`) is structured for direct migration from local Node 22 SQLite WAL to hosted **Neon PostgreSQL**.


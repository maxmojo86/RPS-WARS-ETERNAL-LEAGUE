import fs from 'node:fs';
import express, { type NextFunction, type Request, type Response, type Router } from 'express';
import Busboy from 'busboy';
import type {
  CampaignStatus,
  ExposureConfirmation,
  ExposureEventType,
  ModerationState,
  PlacementCategory,
} from '../../shared/fanzoneTypes.ts';
import type { RpsnProgrammeId } from '../../types/league.ts';
import {
  CommercialAssetValidationError,
  FANZONE_MAX_IMAGE_BYTES,
} from './assetValidation.ts';
import { CommercialAdminAuthManager } from './auth.ts';
import {
  FanzoneConflictError,
  FanzoneDatabase,
  type CreateCampaignInput,
  type RecordExposureInput,
  type UpsertAdoptedSupporterInput,
} from './database.ts';
import { SandboxPaymentProvider, type IPaymentProvider } from './paymentProvider.ts';

export interface FanzoneRuntimeDeps {
  dataDir?: string;
  publicAssetsDir?: string;
  skipSeed?: boolean;
  adminPasscode?: string;
  productionMode?: boolean;
  allowLocalBootstrap?: boolean;
  paymentProvider?: IPaymentProvider;
}

export interface FanzoneRuntime {
  db: FanzoneDatabase;
  auth: CommercialAdminAuthManager;
  paymentProvider: IPaymentProvider;
  publicRouter: Router;
  adminRouter: Router;
  publicAssetsDir: string;
}

const VALID_EXPOSURE_TYPES = new Set<ExposureEventType>([
  'fixtures_displayed',
  'visibility_duration_sec',
  'camera_closeup_exposure',
  'banner_appearance',
  'jumbotron_appearance',
  'programme_acknowledgement',
]);

const VALID_CONFIRMATIONS = new Set<ExposureConfirmation>([
  'scheduled',
  'confirmed_rendered',
]);

function handleError(res: Response, err: unknown): void {
  if (err instanceof CommercialAssetValidationError) {
    res.status(err.statusCode).json({ error: { code: err.code, message: err.message } });
    return;
  }
  if (err instanceof FanzoneConflictError) {
    res.status(err.statusCode).json({ error: { code: err.code, message: err.message } });
    return;
  }
  const msg = err instanceof Error ? err.message : 'Unexpected FanZone server error.';
  res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: msg } });
}

function parseSingleImageUpload(
  req: Request,
): Promise<{
  buffer: Buffer;
  filename: string;
  fields: Record<string, string>;
}> {
  return new Promise((resolve, reject) => {
    const contentType = req.headers['content-type'] ?? '';
    if (!contentType.includes('multipart/form-data')) {
      reject(
        new CommercialAssetValidationError(
          'INVALID_CONTENT_TYPE',
          'Upload must use multipart/form-data.',
          400,
        ),
      );
      return;
    }

    const bb = Busboy({
      headers: req.headers,
      limits: {
        fileSize: FANZONE_MAX_IMAGE_BYTES + 1024,
        files: 1,
        fields: 12,
      },
    });

    const fields: Record<string, string> = {};
    let fileBuffer: Buffer | null = null;
    let filename = 'artwork.png';
    let truncated = false;
    let settled = false;

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    bb.on('field', (name, value) => {
      fields[name] = value.slice(0, 200);
    });

    bb.on('file', (_fieldname, stream, info) => {
      filename = info.filename || 'artwork.png';
      const chunks: Buffer[] = [];
      let total = 0;

      stream.on('data', (chunk: Buffer) => {
        total += chunk.length;
        if (total > FANZONE_MAX_IMAGE_BYTES) {
          truncated = true;
          stream.resume();
          return;
        }
        chunks.push(chunk);
      });

      stream.on('limit', () => {
        truncated = true;
      });

      stream.on('end', () => {
        if (!truncated) {
          fileBuffer = Buffer.concat(chunks);
        }
      });

      stream.on('error', (err) => fail(err));
    });

    bb.on('error', (err) => fail(err as Error));

    bb.on('finish', () => {
      if (settled) return;
      if (truncated) {
        fail(
          new CommercialAssetValidationError(
            'IMAGE_TOO_LARGE',
            `Image exceeds the ${Math.round(FANZONE_MAX_IMAGE_BYTES / (1024 * 1024))} MB upload limit.`,
            413,
          ),
        );
        return;
      }
      if (!fileBuffer || fileBuffer.length === 0) {
        fail(
          new CommercialAssetValidationError(
            'MISSING_IMAGE_FILE',
            'No image file was attached to the upload.',
            400,
          ),
        );
        return;
      }
      settled = true;
      resolve({ buffer: fileBuffer, filename, fields });
    });

    req.pipe(bb);
  });
}

export function createFanzoneRuntime(deps: FanzoneRuntimeDeps = {}): FanzoneRuntime {
  const db = new FanzoneDatabase({
    dataDir: deps.dataDir,
    publicAssetsDir: deps.publicAssetsDir,
    skipSeed: deps.skipSeed,
  });
  const auth = new CommercialAdminAuthManager({
    passcode: deps.adminPasscode,
    productionMode: deps.productionMode,
    allowLocalBootstrap: deps.allowLocalBootstrap,
  });
  const paymentProvider = deps.paymentProvider ?? new SandboxPaymentProvider();

  // =========================================================================
  // PUBLIC FANZONE ROUTER (/api/fanzone)
  // =========================================================================
  const publicRouter = express.Router();
  publicRouter.use(express.json({ limit: '512kb' }));

  publicRouter.get('/bootstrap', (req: Request, res: Response) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const season = req.query.season ? Number(req.query.season) : undefined;
      const fixture = req.query.fixture ? Number(req.query.fixture) : undefined;
      res.json({
        packages: db.listPackages(false),
        paymentProvider: paymentProvider.describeProvider(),
        broadcastFeed: db.getActiveBroadcastFeed({ season, fixture }),
      });
    } catch (err) {
      handleError(res, err);
    }
  });

  // Strict public broadcast feed — ONLY approved, paid, active/scheduled visuals
  publicRouter.get('/broadcast-feed', (req: Request, res: Response) => {
    try {
      res.setHeader('Cache-Control', 'public, max-age=5');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      const season = req.query.season ? Number(req.query.season) : undefined;
      const fixture = req.query.fixture ? Number(req.query.fixture) : undefined;
      res.json(db.getActiveBroadcastFeed({ season, fixture }));
    } catch (err) {
      handleError(res, err);
    }
  });

  publicRouter.get('/packages', (_req: Request, res: Response) => {
    try {
      res.json({ packages: db.listPackages(false) });
    } catch (err) {
      handleError(res, err);
    }
  });

  publicRouter.post('/availability', (req: Request, res: Response) => {
    try {
      const slotKeys = Array.isArray(req.body?.slotKeys)
        ? req.body.slotKeys.filter((s: unknown): s is string => typeof s === 'string').slice(0, 200)
        : [];
      const season = Math.max(1, Number(req.body?.season ?? 1) || 1);
      res.json({ availability: db.getSlotAvailability(slotKeys, season) });
    } catch (err) {
      handleError(res, err);
    }
  });

  // Upload artwork for pending moderation (saved strictly into private-assets, NOT publicly broadcast)
  publicRouter.post('/assets/upload', async (req: Request, res: Response) => {
    try {
      const { buffer, filename, fields } = await parseSingleImageUpload(req);
      const requireAlpha = fields.requireAlpha === 'true';
      const asset = db.storeUploadedAsset({
        buffer,
        originalFilename: filename,
        ownerName: fields.ownerName || 'RPSN Fan',
        ownerEmail: fields.ownerEmail || 'fan@rpsn.local',
        requireAlpha,
      });
      res.status(201).json({
        asset,
        notice:
          'Artwork uploaded and validated. It remains private until approved by the RPSN Commercial Manager.',
      });
    } catch (err) {
      handleError(res, err);
    }
  });

  // Create campaign draft (atomically checks exclusive inventory conflicts)
  publicRouter.post('/campaigns', (req: Request, res: Response) => {
    try {
      const body = req.body ?? {};
      const input: CreateCampaignInput = {
        packageId: String(body.packageId ?? ''),
        brandName: String(body.brandName ?? ''),
        tagline: typeof body.tagline === 'string' ? body.tagline : '',
        headlineText: typeof body.headlineText === 'string' ? body.headlineText : '',
        accentHex: typeof body.accentHex === 'string' ? body.accentHex : '#38BDF8',
        contactName: String(body.contactName ?? body.brandName ?? ''),
        contactEmail: String(body.contactEmail ?? ''),
        assetId: typeof body.assetId === 'string' ? body.assetId : null,
        targetAthleteId: typeof body.targetAthleteId === 'string' ? body.targetAthleteId : null,
        targetFaction: body.targetFaction ?? null,
        jerseySlot: body.jerseySlot ?? null,
        bannerType: body.bannerType ?? null,
        stadiumPlacement: body.stadiumPlacement ?? null,
        programmeId: body.programmeId ?? null,
        grandstandSection:
          typeof body.grandstandSection === 'string' ? body.grandstandSection : null,
        startSeason: body.startSeason !== undefined ? Number(body.startSeason) : 1,
        startFixture: body.startFixture !== undefined ? Number(body.startFixture) : 1,
        endSeason: body.endSeason !== undefined ? Number(body.endSeason) : undefined,
        endFixture: body.endFixture !== undefined ? Number(body.endFixture) : undefined,
        createdByAdmin: false,
        waivePayment: false,
        autoApproveAndActivate: false,
      };
      const campaign = db.createCampaign(input);
      res.status(201).json({ campaign });
    } catch (err) {
      handleError(res, err);
    }
  });

  publicRouter.get('/campaigns/:id', (req: Request, res: Response) => {
    try {
      const campaign = db.getCampaign(String(req.params.id));
      if (!campaign) {
        res.status(404).json({ error: { code: 'CAMPAIGN_NOT_FOUND', message: 'Campaign not found.' } });
        return;
      }
      const exposure = db.getExposureSummary(campaign.id);
      res.json({ campaign, exposure });
    } catch (err) {
      handleError(res, err);
    }
  });

  // Sandbox checkout creation (no real charge)
  publicRouter.post('/checkout/sandbox', async (req: Request, res: Response) => {
    try {
      const campaignId = String(req.body?.campaignId ?? '');
      const campaign = db.getCampaign(campaignId);
      if (!campaign) {
        res.status(404).json({ error: { code: 'CAMPAIGN_NOT_FOUND', message: 'Campaign not found.' } });
        return;
      }
      const pkg = db.getPackage(campaign.packageId);
      if (!pkg) {
        res.status(404).json({ error: { code: 'PACKAGE_NOT_FOUND', message: 'Package not found.' } });
        return;
      }

      const session = await paymentProvider.createCheckoutSession({
        campaignId: campaign.id,
        packageName: pkg.name,
        amountMyr: pkg.priceMyr,
        currency: 'MYR',
        customerEmail: campaign.contactEmail,
      });

      const payment = db.createPaymentRecord({
        campaignId: campaign.id,
        provider: session.provider,
        mode: session.mode,
        amountMyr: pkg.priceMyr,
        providerSessionId: session.providerSessionId,
      });

      res.status(201).json({
        payment,
        checkoutNotice: session.checkoutNotice,
        provider: paymentProvider.describeProvider(),
      });
    } catch (err) {
      handleError(res, err);
    }
  });

  // Sandbox payment confirmation (transitions campaign DRAFT -> SUBMITTED; NEVER auto-approves)
  publicRouter.post('/checkout/sandbox/:paymentId/confirm', async (req: Request, res: Response) => {
    try {
      const paymentId = String(req.params.paymentId);
      const payment = db.getPayment(paymentId);
      if (!payment) {
        res.status(404).json({ error: { code: 'PAYMENT_NOT_FOUND', message: 'Sandbox payment not found.' } });
        return;
      }
      const confirmed = await paymentProvider.confirmSandboxPayment(payment.providerSessionId);
      const result = db.confirmSandboxPaymentAndSubmit(
        paymentId,
        confirmed.providerReceiptRef,
        confirmed.confirmedAt,
      );
      res.json({
        payment: result.payment,
        campaign: result.campaign,
        notice:
          'Sandbox payment confirmed. Your campaign has been submitted for Commercial Manager moderation before broadcast activation.',
      });
    } catch (err) {
      handleError(res, err);
    }
  });

  // Adopted Virtual Supporters
  publicRouter.get('/supporters', (_req: Request, res: Response) => {
    try {
      res.json({ supporters: db.listAdoptedSupporters(true) });
    } catch (err) {
      handleError(res, err);
    }
  });

  publicRouter.post('/supporters/adopt', (req: Request, res: Response) => {
    try {
      const body = req.body ?? {};
      const input: UpsertAdoptedSupporterInput = {
        id: typeof body.id === 'string' ? body.id : undefined,
        basePersistentFanId:
          typeof body.basePersistentFanId === 'string' ? body.basePersistentFanId : null,
        ownerEmail: String(body.ownerEmail ?? ''),
        displayName: String(body.displayName ?? ''),
        faction: body.faction,
        favoriteAthleteId: String(body.favoriteAthleteId ?? 'rock_0'),
        grandstandSection: String(
          body.grandstandSection ?? 'North Gate · Section 101 (Rock Terrace)',
        ),
        outfitStyle: body.outfitStyle ?? 'faction_jersey',
        avatarAssetId: typeof body.avatarAssetId === 'string' ? body.avatarAssetId : null,
        bannerAssetId: typeof body.bannerAssetId === 'string' ? body.bannerAssetId : null,
        bannerCaption: typeof body.bannerCaption === 'string' ? body.bannerCaption : '',
        fictionalTagline: typeof body.fictionalTagline === 'string' ? body.fictionalTagline : '',
        // Text-only supporter profiles without unmoderated image uploads can be listed after approval;
        // always default to PENDING for moderation so unapproved supporter artwork never appears in broadcast.
        autoApprove: false,
      };
      if (!input.ownerEmail || !['rock', 'paper', 'scissors'].includes(input.faction)) {
        res.status(400).json({
          error: {
            code: 'INVALID_SUPPORTER_INPUT',
            message: 'Owner email, display name, and valid faction are required.',
          },
        });
        return;
      }
      const supporter = db.upsertAdoptedSupporter(input);
      res.status(201).json({
        supporter,
        notice:
          'Supporter profile saved and queued for Commercial Manager approval before appearing on the live RPSN broadcast.',
      });
    } catch (err) {
      handleError(res, err);
    }
  });

  // Verifiable Exposure Telemetry Batch Endpoint (client BroadcastEngine reports confirmed renders)
  publicRouter.post('/exposure/batch', (req: Request, res: Response) => {
    try {
      const rawEvents = Array.isArray(req.body?.events) ? req.body.events.slice(0, 60) : [];
      let recorded = 0;
      for (const item of rawEvents) {
        if (!item || typeof item.campaignId !== 'string') continue;
        if (!VALID_EXPOSURE_TYPES.has(item.eventType)) continue;
        const confirmation: ExposureConfirmation = VALID_CONFIRMATIONS.has(item.confirmation)
          ? item.confirmation
          : 'confirmed_rendered';
        const ev: RecordExposureInput = {
          campaignId: item.campaignId,
          placementId: typeof item.placementId === 'string' ? item.placementId : null,
          fixtureId: typeof item.fixtureId === 'string' ? item.fixtureId : 'live-fixture',
          season: Number(item.season) || 1,
          eventType: item.eventType,
          confirmation,
          valueNum: Number(item.valueNum) || 1,
          cameraShot: typeof item.cameraShot === 'string' ? item.cameraShot : null,
          programmeId:
            typeof item.programmeId === 'string'
              ? (item.programmeId as RpsnProgrammeId)
              : null,
        };
        if (db.recordExposureEvent(ev)) recorded += 1;
      }
      res.status(202).json({ ok: true, recorded });
    } catch (err) {
      handleError(res, err);
    }
  });

  // =========================================================================
  // PRIVATE AUTHENTICATED COMMERCIAL MANAGER ROUTER (/api/commercial-admin)
  // =========================================================================
  const adminRouter = express.Router();
  adminRouter.use(express.json({ limit: '512kb' }));
  adminRouter.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    next();
  });

  adminRouter.get('/auth/status', (req: Request, res: Response) => {
    res.json(auth.getStatus(req));
  });

  adminRouter.post('/auth/login', (req: Request, res: Response) => {
    const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode : '';
    const actor = typeof req.body?.actor === 'string' ? req.body.actor : 'commercial-operator';
    const result = auth.loginWithPasscode(req, passcode, actor);
    if (!result.ok) {
      res.status(result.status).json({ error: { code: 'AUTH_FAILED', message: result.message } });
      return;
    }
    res.json(result);
  });

  adminRouter.post('/auth/bootstrap', (req: Request, res: Response) => {
    const actor =
      typeof req.body?.actor === 'string' ? req.body.actor : 'local-commercial-operator';
    const result = auth.claimLocalBootstrap(actor);
    if (!result.ok) {
      res.status(result.status).json({ error: { code: 'BOOTSTRAP_DENIED', message: result.message } });
      return;
    }
    res.json(result);
  });

  adminRouter.post('/auth/logout', (req: Request, res: Response) => {
    auth.revokeRequest(req);
    res.json({ ok: true });
  });

  // Require valid Commercial Manager Bearer session for every route below
  const requireAdminAuth = (req: Request, res: Response, next: NextFunction) => {
    const session = auth.validateRequest(req);
    if (!session) {
      res.status(401).json({
        error: {
          code: 'UNAUTHORIZED',
          message: 'Commercial Manager authentication required.',
        },
      });
      return;
    }
    (req as Request & { commercialActor?: string }).commercialActor = session.actor;
    next();
  };

  adminRouter.use(requireAdminAuth);

  adminRouter.get('/overview', (_req: Request, res: Response) => {
    try {
      const campaigns = db.listCampaigns();
      const packages = db.listPackages(true);
      const supporters = db.listAdoptedSupporters(false);
      const auditLogs = db.listAuditLogs(60);
      const exposures: Record<string, ReturnType<FanzoneDatabase['getExposureSummary']>> = {};
      for (const c of campaigns) {
        exposures[c.id] = db.getExposureSummary(c.id);
      }
      res.json({
        campaigns,
        packages,
        supporters,
        exposures,
        auditLogs,
        paymentProvider: paymentProvider.describeProvider(),
      });
    } catch (err) {
      handleError(res, err);
    }
  });

  // Serve private pending artwork previews strictly to authenticated Commercial Manager operators
  adminRouter.get('/assets/:assetId/preview', (req: Request, res: Response) => {
    try {
      const info = db.getPrivateAssetFileInfo(String(req.params.assetId));
      if (!info) {
        res.status(404).json({ error: { code: 'ASSET_NOT_FOUND', message: 'Asset file not found.' } });
        return;
      }
      res.setHeader('Content-Type', info.mimeType);
      res.setHeader('Cache-Control', 'no-store');
      fs.createReadStream(info.filePath).pipe(res);
    } catch (err) {
      handleError(res, err);
    }
  });

  // Admin asset upload
  adminRouter.post('/assets/upload', async (req: Request, res: Response) => {
    try {
      const { buffer, filename, fields } = await parseSingleImageUpload(req);
      const actor = (req as Request & { commercialActor?: string }).commercialActor ?? 'admin';
      const asset = db.storeUploadedAsset({
        buffer,
        originalFilename: filename,
        ownerName: fields.ownerName || actor,
        ownerEmail: fields.ownerEmail || 'commercial@rpsn.local',
      });
      res.status(201).json({ asset });
    } catch (err) {
      handleError(res, err);
    }
  });

  // Manual campaign creation by Commercial Manager
  adminRouter.post('/campaigns', (req: Request, res: Response) => {
    try {
      const actor = (req as Request & { commercialActor?: string }).commercialActor ?? 'admin';
      const body = req.body ?? {};
      const campaign = db.createCampaign({
        packageId: String(body.packageId ?? ''),
        brandName: String(body.brandName ?? ''),
        tagline: typeof body.tagline === 'string' ? body.tagline : '',
        headlineText: typeof body.headlineText === 'string' ? body.headlineText : '',
        accentHex: typeof body.accentHex === 'string' ? body.accentHex : '#38BDF8',
        contactName: String(body.contactName ?? body.brandName ?? actor),
        contactEmail: String(body.contactEmail ?? 'commercial@rpsn.local'),
        assetId: typeof body.assetId === 'string' ? body.assetId : null,
        targetAthleteId: typeof body.targetAthleteId === 'string' ? body.targetAthleteId : null,
        targetFaction: body.targetFaction ?? null,
        jerseySlot: body.jerseySlot ?? null,
        bannerType: body.bannerType ?? null,
        stadiumPlacement: body.stadiumPlacement ?? null,
        programmeId: body.programmeId ?? null,
        grandstandSection:
          typeof body.grandstandSection === 'string' ? body.grandstandSection : null,
        startSeason: body.startSeason !== undefined ? Number(body.startSeason) : 1,
        startFixture: body.startFixture !== undefined ? Number(body.startFixture) : 1,
        endSeason: body.endSeason !== undefined ? Number(body.endSeason) : undefined,
        endFixture: body.endFixture !== undefined ? Number(body.endFixture) : undefined,
        createdByAdmin: true,
        waivePayment: body.waivePayment !== false,
        autoApproveAndActivate: body.autoApproveAndActivate === true,
        actor,
      });
      res.status(201).json({ campaign });
    } catch (err) {
      handleError(res, err);
    }
  });

  // Campaign moderation / lifecycle transition
  adminRouter.post('/campaigns/:id/transition', (req: Request, res: Response) => {
    try {
      const actor = (req as Request & { commercialActor?: string }).commercialActor ?? 'admin';
      const nextStatus = String(req.body?.nextStatus ?? '') as CampaignStatus;
      const notes = typeof req.body?.notes === 'string' ? req.body.notes : undefined;
      const emergencyRemove = req.body?.emergencyRemove === true;
      const campaign = db.transitionCampaignStatus({
        campaignId: String(req.params.id),
        nextStatus,
        actor,
        notes,
        emergencyRemove,
      });
      res.json({ campaign });
    } catch (err) {
      handleError(res, err);
    }
  });

  // Emergency removal (immediately suspends campaign & revokes public artwork file)
  adminRouter.post('/campaigns/:id/emergency-remove', (req: Request, res: Response) => {
    try {
      const actor = (req as Request & { commercialActor?: string }).commercialActor ?? 'admin';
      const reason =
        typeof req.body?.reason === 'string' && req.body.reason.trim()
          ? req.body.reason.trim()
          : 'Emergency moderation removal';
      const campaign = db.transitionCampaignStatus({
        campaignId: String(req.params.id),
        nextStatus: 'SUSPENDED',
        actor,
        notes: reason,
        emergencyRemove: true,
      });
      res.json({ campaign });
    } catch (err) {
      handleError(res, err);
    }
  });

  // Supporter moderation
  adminRouter.post('/supporters/:id/moderate', (req: Request, res: Response) => {
    try {
      const actor = (req as Request & { commercialActor?: string }).commercialActor ?? 'admin';
      const state = String(req.body?.state ?? 'APPROVED') as ModerationState;
      const reason = typeof req.body?.reason === 'string' ? req.body.reason : undefined;
      const supporter = db.moderateAdoptedSupporter(String(req.params.id), state, actor, reason);
      res.json({ supporter });
    } catch (err) {
      handleError(res, err);
    }
  });

  // Editable packages
  adminRouter.patch('/packages/:id', (req: Request, res: Response) => {
    try {
      const actor = (req as Request & { commercialActor?: string }).commercialActor ?? 'admin';
      const updated = db.updatePackage(
        String(req.params.id),
        {
          name: typeof req.body?.name === 'string' ? req.body.name : undefined,
          description:
            typeof req.body?.description === 'string' ? req.body.description : undefined,
          priceMyr: req.body?.priceMyr !== undefined ? Number(req.body.priceMyr) : undefined,
          durationValue:
            req.body?.durationValue !== undefined ? Number(req.body.durationValue) : undefined,
          exclusive: typeof req.body?.exclusive === 'boolean' ? req.body.exclusive : undefined,
          active: typeof req.body?.active === 'boolean' ? req.body.active : undefined,
        },
        actor,
      );
      res.json({ package: updated });
    } catch (err) {
      handleError(res, err);
    }
  });

  // Verifiable Sponsor Campaign Report
  adminRouter.get('/reports/:campaignId', (req: Request, res: Response) => {
    try {
      const report = db.buildCampaignReport(String(req.params.campaignId));
      if (!report) {
        res.status(404).json({ error: { code: 'CAMPAIGN_NOT_FOUND', message: 'Campaign not found.' } });
        return;
      }
      res.json({ report });
    } catch (err) {
      handleError(res, err);
    }
  });

  adminRouter.get('/audit-logs', (req: Request, res: Response) => {
    try {
      const limit = req.query.limit ? Number(req.query.limit) : 80;
      res.json({ auditLogs: db.listAuditLogs(limit) });
    } catch (err) {
      handleError(res, err);
    }
  });

  return {
    db,
    auth,
    paymentProvider,
    publicRouter,
    adminRouter,
    publicAssetsDir: db.publicAssetsDir,
  };
}

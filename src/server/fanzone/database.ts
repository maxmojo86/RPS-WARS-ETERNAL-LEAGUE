import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { FactionId, RpsnProgrammeId } from '../../types/league.ts';
import type {
  ActiveBroadcastCommercialFeed,
  ActiveFanWallBannerVisual,
  ActiveJerseySponsorVisual,
  ActiveStadiumSignageVisual,
  AdoptedSupporterRecord,
  AuditLogRecord,
  CampaignRecord,
  CampaignStatus,
  CommercialAsset,
  ExposureConfirmation,
  ExposureEventType,
  ExposureSummary,
  FanWallBannerType,
  JerseySlot,
  ModerationState,
  PaymentRecord,
  PaymentStatus,
  PlacementCategory,
  PlacementRecord,
  SlotAvailabilityItem,
  SponsorCampaignReport,
  SponsorPackage,
  StadiumPlacementType,
  SupporterOutfitStyle,
} from '../../shared/fanzoneTypes.ts';
import {
  ensureDirSync,
  generateSeedDemoPng,
  resolveSafeChildPath,
  validateCommercialImageBuffer,
} from './assetValidation.ts';

export class FanzoneConflictError extends Error {
  public readonly code: string;
  public readonly statusCode: number;

  constructor(code: string, message: string, statusCode = 409) {
    super(message);
    this.name = 'FanzoneConflictError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export interface CreateCampaignInput {
  packageId: string;
  brandName: string;
  tagline?: string;
  headlineText?: string;
  accentHex?: string;
  contactName: string;
  contactEmail: string;
  assetId?: string | null;
  targetAthleteId?: string | null;
  targetFaction?: FactionId | null;
  jerseySlot?: JerseySlot | null;
  bannerType?: FanWallBannerType | null;
  stadiumPlacement?: StadiumPlacementType | null;
  programmeId?: RpsnProgrammeId | null;
  grandstandSection?: string | null;
  startSeason?: number;
  startFixture?: number;
  endSeason?: number;
  endFixture?: number;
  startsAt?: string | null;
  endsAt?: string | null;
  createdByAdmin?: boolean;
  waivePayment?: boolean;
  autoApproveAndActivate?: boolean;
  actor?: string;
}

export interface UpsertAdoptedSupporterInput {
  id?: string;
  basePersistentFanId?: string | null;
  ownerEmail: string;
  displayName: string;
  faction: FactionId;
  favoriteAthleteId: string;
  grandstandSection: string;
  outfitStyle: SupporterOutfitStyle;
  avatarAssetId?: string | null;
  bannerAssetId?: string | null;
  bannerCaption?: string;
  fictionalTagline?: string;
  autoApprove?: boolean;
}

export interface RecordExposureInput {
  campaignId: string;
  placementId?: string | null;
  fixtureId: string;
  season: number;
  eventType: ExposureEventType;
  confirmation: ExposureConfirmation;
  valueNum: number;
  cameraShot?: string | null;
  programmeId?: RpsnProgrammeId | null;
}

const EXCLUSIVE_LOCKING_STATUSES: CampaignStatus[] = [
  'SUBMITTED',
  'UNDER_REVIEW',
  'APPROVED',
  'SCHEDULED',
  'ACTIVE',
];

const BROADCAST_ELIGIBLE_STATUSES: CampaignStatus[] = ['ACTIVE', 'SCHEDULED'];

const ALLOWED_TRANSITIONS: Record<CampaignStatus, CampaignStatus[]> = {
  DRAFT: ['SUBMITTED', 'CANCELLED'],
  SUBMITTED: ['UNDER_REVIEW', 'APPROVED', 'REJECTED', 'CANCELLED'],
  UNDER_REVIEW: ['APPROVED', 'REJECTED', 'SUSPENDED', 'CANCELLED'],
  APPROVED: ['SCHEDULED', 'ACTIVE', 'SUSPENDED', 'CANCELLED'],
  SCHEDULED: ['ACTIVE', 'SUSPENDED', 'COMPLETED', 'CANCELLED'],
  ACTIVE: ['COMPLETED', 'SUSPENDED', 'CANCELLED'],
  COMPLETED: [],
  REJECTED: ['UNDER_REVIEW', 'CANCELLED'],
  SUSPENDED: ['UNDER_REVIEW', 'APPROVED', 'ACTIVE', 'CANCELLED'],
  CANCELLED: [],
};

function sanitizeText(value: unknown, maxLen: number, fallback = ''): string {
  if (typeof value !== 'string') return fallback;
  return value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, maxLen) || fallback;
}

function sanitizeHex(value: unknown, fallback = '#38BDF8'): string {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  return /^#[0-9a-fA-F]{6}$/.test(trimmed) ? trimmed : fallback;
}

function fixtureIndex(season: number, fixture: number): number {
  return season * 1000 + fixture;
}

export function buildCanonicalSlotKey(opts: {
  category: PlacementCategory;
  targetAthleteId?: string | null;
  targetFaction?: FactionId | null;
  jerseySlot?: JerseySlot | null;
  bannerType?: FanWallBannerType | null;
  stadiumPlacement?: StadiumPlacementType | null;
  programmeId?: RpsnProgrammeId | null;
  grandstandSection?: string | null;
}): string {
  if (opts.category === 'athlete_jersey') {
    return `athlete:${opts.targetAthleteId || 'unknown'}:${opts.jerseySlot || 'jersey_front'}`;
  }
  if (opts.category === 'faction_jersey') {
    return `faction:${opts.targetFaction || 'rock'}:${opts.jerseySlot || 'jersey_front'}`;
  }
  if (opts.category === 'broadcast_programme') {
    return `programme:${opts.programmeId || 'matchday'}:title`;
  }
  if (opts.category === 'stadium_signage') {
    return `stadium:${opts.stadiumPlacement || 'pitchside_led'}`;
  }
  return `fan_wall:${opts.bannerType || 'handheld_placard'}:${opts.grandstandSection || 'general'}`;
}

export class FanzoneDatabase {
  private readonly db: DatabaseSync;
  public readonly dataDir: string;
  public readonly privateAssetsDir: string;
  public readonly publicAssetsDir: string;
  public readonly dbPath: string;

  constructor(opts?: { dataDir?: string; publicAssetsDir?: string; skipSeed?: boolean }) {
    this.dataDir = path.resolve(
      opts?.dataDir ?? process.env.FANZONE_DATA_DIR ?? path.join(process.cwd(), '.data', 'fanzone'),
    );
    this.privateAssetsDir = path.join(this.dataDir, 'private-assets');
    this.publicAssetsDir = path.resolve(
      opts?.publicAssetsDir ??
        process.env.FANZONE_PUBLIC_ASSETS_DIR ??
        path.join(process.cwd(), 'public', 'assets', 'fanzone'),
    );
    this.dbPath = path.join(this.dataDir, 'fanzone.sqlite');

    ensureDirSync(this.dataDir);
    ensureDirSync(this.privateAssetsDir);
    ensureDirSync(this.publicAssetsDir);

    this.db = new DatabaseSync(this.dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.initSchema();
    this.seedPackagesIfEmpty();
    if (!opts?.skipSeed) {
      this.seedDemoCampaignsIfEmpty();
    }
  }

  public close(): void {
    this.db.close();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS packages (
        id TEXT PRIMARY KEY,
        slug TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        category TEXT NOT NULL,
        description TEXT NOT NULL,
        price_myr REAL NOT NULL,
        currency TEXT NOT NULL DEFAULT 'MYR',
        duration_type TEXT NOT NULL,
        duration_value INTEGER NOT NULL,
        exclusive INTEGER NOT NULL DEFAULT 0,
        default_banner_type TEXT,
        default_stadium_placement TEXT,
        default_jersey_slot TEXT,
        active INTEGER NOT NULL DEFAULT 1,
        sort_order INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS fans (
        id TEXT PRIMARY KEY,
        display_name TEXT NOT NULL,
        email TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sponsors (
        id TEXT PRIMARY KEY,
        brand_name TEXT NOT NULL,
        contact_name TEXT NOT NULL,
        contact_email TEXT NOT NULL,
        accent_hex TEXT NOT NULL DEFAULT '#38BDF8',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS assets (
        id TEXT PRIMARY KEY,
        owner_name TEXT NOT NULL,
        owner_email TEXT NOT NULL,
        original_filename TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        extension TEXT NOT NULL,
        byte_size INTEGER NOT NULL,
        width INTEGER NOT NULL,
        height INTEGER NOT NULL,
        has_alpha INTEGER NOT NULL DEFAULT 0,
        sha256 TEXT NOT NULL,
        storage_kind TEXT NOT NULL DEFAULT 'private_pending',
        private_filename TEXT NOT NULL,
        public_filename TEXT,
        moderation_state TEXT NOT NULL DEFAULT 'PENDING',
        rejection_reason TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS campaigns (
        id TEXT PRIMARY KEY,
        package_id TEXT NOT NULL REFERENCES packages(id),
        sponsor_id TEXT REFERENCES sponsors(id),
        fan_id TEXT REFERENCES fans(id),
        brand_name TEXT NOT NULL,
        tagline TEXT NOT NULL DEFAULT '',
        headline_text TEXT NOT NULL DEFAULT '',
        accent_hex TEXT NOT NULL DEFAULT '#38BDF8',
        contact_name TEXT NOT NULL,
        contact_email TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'DRAFT',
        payment_required INTEGER NOT NULL DEFAULT 1,
        payment_status TEXT NOT NULL DEFAULT 'PENDING',
        asset_id TEXT REFERENCES assets(id),
        moderation_notes TEXT,
        approved_by TEXT,
        approved_at TEXT,
        created_by_admin INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS placements (
        id TEXT PRIMARY KEY,
        campaign_id TEXT NOT NULL UNIQUE REFERENCES campaigns(id) ON DELETE CASCADE,
        category TEXT NOT NULL,
        exclusive INTEGER NOT NULL DEFAULT 0,
        slot_key TEXT NOT NULL,
        target_athlete_id TEXT,
        target_faction TEXT,
        jersey_slot TEXT,
        banner_type TEXT,
        stadium_placement TEXT,
        programme_id TEXT,
        grandstand_section TEXT,
        start_season INTEGER NOT NULL DEFAULT 1,
        start_fixture INTEGER NOT NULL DEFAULT 1,
        end_season INTEGER NOT NULL DEFAULT 99,
        end_fixture INTEGER NOT NULL DEFAULT 999,
        starts_at TEXT,
        ends_at TEXT,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_placements_slot_key ON placements(slot_key);

      CREATE TABLE IF NOT EXISTS payments (
        id TEXT PRIMARY KEY,
        campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
        provider TEXT NOT NULL DEFAULT 'sandbox',
        mode TEXT NOT NULL DEFAULT 'sandbox',
        status TEXT NOT NULL DEFAULT 'PENDING',
        amount_myr REAL NOT NULL,
        currency TEXT NOT NULL DEFAULT 'MYR',
        provider_session_id TEXT NOT NULL UNIQUE,
        provider_receipt_ref TEXT,
        created_at TEXT NOT NULL,
        confirmed_at TEXT
      );

      CREATE TABLE IF NOT EXISTS adopted_supporters (
        id TEXT PRIMARY KEY,
        base_persistent_fan_id TEXT,
        fan_id TEXT NOT NULL REFERENCES fans(id),
        display_name TEXT NOT NULL,
        faction TEXT NOT NULL,
        favorite_athlete_id TEXT NOT NULL,
        grandstand_section TEXT NOT NULL,
        outfit_style TEXT NOT NULL,
        avatar_asset_id TEXT REFERENCES assets(id),
        banner_asset_id TEXT REFERENCES assets(id),
        banner_caption TEXT NOT NULL DEFAULT '',
        fictional_tagline TEXT NOT NULL DEFAULT '',
        attendance_count INTEGER NOT NULL DEFAULT 1,
        moderation_state TEXT NOT NULL DEFAULT 'PENDING',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS exposure_events (
        id TEXT PRIMARY KEY,
        campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
        placement_id TEXT REFERENCES placements(id) ON DELETE SET NULL,
        fixture_id TEXT NOT NULL,
        season INTEGER NOT NULL DEFAULT 1,
        event_type TEXT NOT NULL,
        confirmation TEXT NOT NULL DEFAULT 'confirmed_rendered',
        value_num REAL NOT NULL DEFAULT 1,
        camera_shot TEXT,
        programme_id TEXT,
        recorded_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_exposure_campaign ON exposure_events(campaign_id);

      CREATE TABLE IF NOT EXISTS audit_logs (
        id TEXT PRIMARY KEY,
        actor TEXT NOT NULL,
        action TEXT NOT NULL,
        target_type TEXT NOT NULL,
        target_id TEXT NOT NULL,
        summary TEXT NOT NULL,
        metadata_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL
      );
    `);
  }

  private seedPackagesIfEmpty(): void {
    const row = this.db.prepare('SELECT COUNT(*) as cnt FROM packages').get() as { cnt: number };
    if (row.cnt > 0) return;

    const now = new Date().toISOString();
    const starters: Array<Omit<SponsorPackage, 'updatedAt'>> = [
      {
        id: 'pkg_fan_placard',
        slug: 'fan-placard',
        name: 'Fan Placard',
        category: 'fan_wall',
        description: 'Handheld supporter placard raised in the Tesseract crowd for 1 live match.',
        priceMyr: 3,
        currency: 'MYR',
        durationType: 'matches',
        durationValue: 1,
        exclusive: false,
        defaultBannerType: 'handheld_placard',
        defaultStadiumPlacement: null,
        defaultJerseySlot: null,
        active: true,
        sortOrder: 1,
      },
      {
        id: 'pkg_superfan_banner',
        slug: 'superfan-banner',
        name: 'Superfan Banner',
        category: 'fan_wall',
        description: 'Stadium concourse railing banner displayed across 5 consecutive league matches.',
        priceMyr: 10,
        currency: 'MYR',
        durationType: 'matches',
        durationValue: 5,
        exclusive: false,
        defaultBannerType: 'stadium_railing_banner',
        defaultStadiumPlacement: null,
        defaultJerseySlot: null,
        active: true,
        sortOrder: 2,
      },
      {
        id: 'pkg_fan_club_flag',
        slug: 'fan-club-flag',
        name: 'Fan Club Flag',
        category: 'fan_wall',
        description: 'Animated waving supporter flag mounted in your chosen section for 20 matches.',
        priceMyr: 25,
        currency: 'MYR',
        durationType: 'matches',
        durationValue: 20,
        exclusive: false,
        defaultBannerType: 'supporter_flag',
        defaultStadiumPlacement: null,
        defaultJerseySlot: null,
        active: true,
        sortOrder: 3,
      },
      {
        id: 'pkg_jumbotron_shoutout',
        slug: 'jumbotron-shoutout',
        name: 'Jumbotron Shoutout',
        category: 'fan_wall',
        description: 'Scheduled full-panel fan graphic featured on the suspended Hypercube Jumbotron.',
        priceMyr: 15,
        currency: 'MYR',
        durationType: 'broadcast_appearances',
        durationValue: 1,
        exclusive: false,
        defaultBannerType: 'jumbotron_shoutout',
        defaultStadiumPlacement: null,
        defaultJerseySlot: null,
        active: true,
        sortOrder: 4,
      },
      {
        id: 'pkg_eternal_supporter',
        slug: 'eternal-supporter',
        name: 'Eternal Supporter',
        category: 'fan_wall',
        description: 'Large upper-gallery grandstand banner with rotating full-season stadium exposure.',
        priceMyr: 49,
        currency: 'MYR',
        durationType: 'season',
        durationValue: 1,
        exclusive: false,
        defaultBannerType: 'large_grandstand_banner',
        defaultStadiumPlacement: null,
        defaultJerseySlot: null,
        active: true,
        sortOrder: 5,
      },
      {
        id: 'pkg_individual_athlete_sponsor',
        slug: 'individual-athlete-sponsor',
        name: 'Individual Athlete Sponsor',
        category: 'athlete_jersey',
        description: 'Exclusive full-season jersey placement on any of the 33 Eternal League athletes.',
        priceMyr: 99,
        currency: 'MYR',
        durationType: 'season',
        durationValue: 1,
        exclusive: true,
        defaultBannerType: null,
        defaultStadiumPlacement: null,
        defaultJerseySlot: 'jersey_back',
        active: true,
        sortOrder: 6,
      },
      {
        id: 'pkg_faction_shirt_sponsor',
        slug: 'faction-shirt-sponsor',
        name: 'Faction Shirt Sponsor',
        category: 'faction_jersey',
        description: 'Exclusive squad-wide kit sponsorship applied across all 11 athletes of a faction for 1 season.',
        priceMyr: 499,
        currency: 'MYR',
        durationType: 'season',
        durationValue: 1,
        exclusive: true,
        defaultBannerType: null,
        defaultStadiumPlacement: null,
        defaultJerseySlot: 'jersey_front',
        active: true,
        sortOrder: 7,
      },
      {
        id: 'pkg_pitchside_led_sponsor',
        slug: 'pitchside-led-sponsor',
        name: 'Pitchside LED Sponsor',
        category: 'stadium_signage',
        description: 'Season-long brand rotation on The Tesseract hexagonal pitchside LED ribbon boards and stadium signage.',
        priceMyr: 149,
        currency: 'MYR',
        durationType: 'season',
        durationValue: 1,
        exclusive: false,
        defaultBannerType: null,
        defaultStadiumPlacement: 'pitchside_led',
        defaultJerseySlot: null,
        active: true,
        sortOrder: 8,
      },
      {
        id: 'pkg_rpsn_programme_sponsor',
        slug: 'rpsn-programme-sponsor',
        name: 'RPSN Programme Sponsor',
        category: 'broadcast_programme',
        description: 'Exclusive title sponsorship for an RPSN television programme including lockups and transition acknowledgements.',
        priceMyr: 799,
        currency: 'MYR',
        durationType: 'season',
        durationValue: 1,
        exclusive: true,
        defaultBannerType: null,
        defaultStadiumPlacement: 'programme_title',
        defaultJerseySlot: null,
        active: true,
        sortOrder: 9,
      },
    ];

    const stmt = this.db.prepare(`
      INSERT INTO packages (
        id, slug, name, category, description, price_myr, currency,
        duration_type, duration_value, exclusive,
        default_banner_type, default_stadium_placement, default_jersey_slot,
        active, sort_order, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (const p of starters) {
      stmt.run(
        p.id,
        p.slug,
        p.name,
        p.category,
        p.description,
        p.priceMyr,
        p.currency,
        p.durationType,
        p.durationValue,
        p.exclusive ? 1 : 0,
        p.defaultBannerType,
        p.defaultStadiumPlacement,
        p.defaultJerseySlot,
        p.active ? 1 : 0,
        p.sortOrder,
        now,
      );
    }
  }

  private seedDemoCampaignsIfEmpty(): void {
    const row = this.db.prepare('SELECT COUNT(*) as cnt FROM campaigns').get() as { cnt: number };
    if (row.cnt > 0) return;

    const createSeedAsset = (
      filename: string,
      opts: Parameters<typeof generateSeedDemoPng>[0],
      ownerName: string,
      ownerEmail: string,
    ): CommercialAsset => {
      const buf = generateSeedDemoPng(opts);
      const asset = this.storeUploadedAsset({
        buffer: buf,
        originalFilename: filename,
        ownerName,
        ownerEmail,
      });
      return this.publishAssetToPublic(asset.id, 'system-seed');
    };

    const aetherLogo = createSeedAsset(
      'aether-dynamics-logo.png',
      { width: 320, height: 160, primaryHex: '#F59E0B', secondaryHex: '#FDE68A', transparentBg: true, motif: 'hexagon' },
      'Aether Dynamics',
      'partners@aetherdynamics.rpsn.example',
    );
    const vortexLogo = createSeedAsset(
      'vortex-hydration-logo.png',
      { width: 320, height: 160, primaryHex: '#38BDF8', secondaryHex: '#E0F2FE', transparentBg: true, motif: 'chevron' },
      'Vortex Hydration',
      'brand@vortexhydration.rpsn.example',
    );
    const kineticLogo = createSeedAsset(
      'kinetic-forge-logo.png',
      { width: 320, height: 160, primaryHex: '#F43F5E', secondaryHex: '#FECDD3', transparentBg: true, motif: 'shield' },
      'Kinetic Forge',
      'media@kineticforge.rpsn.example',
    );
    const hypercubeLogo = createSeedAsset(
      'hypercube-labs-logo.png',
      { width: 256, height: 128, primaryHex: '#A855F7', secondaryHex: '#E9D5FF', transparentBg: true, motif: 'burst' },
      'Hypercube Labs',
      'sponsors@hypercubelabs.rpsn.example',
    );
    const solarisLogo = createSeedAsset(
      'solaris-chrono-logo.png',
      { width: 320, height: 160, primaryHex: '#10B981', secondaryHex: '#A7F3D0', transparentBg: true, motif: 'crown' },
      'Solaris Chrono',
      'desk@solarischrono.rpsn.example',
    );

    const placardArt = createSeedAsset(
      'ironclad-placard.png',
      { width: 320, height: 240, primaryHex: '#F59E0B', secondaryHex: '#FEF3C7', transparentBg: false, motif: 'shield' },
      'Kairo Tan',
      'kairo@fans.rpsn.example',
    );
    const flagArt = createSeedAsset(
      'paper-ultras-flag.png',
      { width: 360, height: 240, primaryHex: '#38BDF8', secondaryHex: '#BAE6FD', transparentBg: false, motif: 'stripes' },
      'Nadia Lim',
      'nadia@fans.rpsn.example',
    );
    const railingArt = createSeedAsset(
      'blades-railing-banner.png',
      { width: 512, height: 128, primaryHex: '#F43F5E', secondaryHex: '#FDA4AF', transparentBg: false, motif: 'chevron' },
      'Blade Syndicate Club',
      'blades@fans.rpsn.example',
    );
    const grandstandArt = createSeedAsset(
      'eternal-tifo-grandstand.png',
      { width: 512, height: 180, primaryHex: '#38BDF8', secondaryHex: '#F59E0B', transparentBg: false, motif: 'hexagon' },
      'Tesseract Founders Guild',
      'founders@fans.rpsn.example',
    );
    const jumbotronArt = createSeedAsset(
      'matchday-shoutout-jumbo.png',
      { width: 480, height: 270, primaryHex: '#10B981', secondaryHex: '#FDE68A', transparentBg: false, motif: 'burst' },
      'Hana & Friends',
      'hana@fans.rpsn.example',
    );

    const seedCampaigns: CreateCampaignInput[] = [
      {
        packageId: 'pkg_faction_shirt_sponsor',
        brandName: 'AETHER DYNAMICS',
        tagline: 'Precision Kinetic Systems',
        headlineText: 'AETHER DYNAMICS · OFFICIAL ROCK KIT PARTNER',
        accentHex: '#F59E0B',
        contactName: 'Devon Sato',
        contactEmail: 'partners@aetherdynamics.rpsn.example',
        assetId: aetherLogo.id,
        targetFaction: 'rock',
        jerseySlot: 'jersey_front',
        createdByAdmin: true,
        waivePayment: true,
        autoApproveAndActivate: true,
        actor: 'system-seed',
      },
      {
        packageId: 'pkg_faction_shirt_sponsor',
        brandName: 'VORTEX HYDRATION',
        tagline: 'Zero-G Electrolyte Fuel',
        headlineText: 'VORTEX HYDRATION · OFFICIAL PAPER KIT PARTNER',
        accentHex: '#38BDF8',
        contactName: 'claire.vortex',
        contactEmail: 'brand@vortexhydration.rpsn.example',
        assetId: vortexLogo.id,
        targetFaction: 'paper',
        jerseySlot: 'jersey_front',
        createdByAdmin: true,
        waivePayment: true,
        autoApproveAndActivate: true,
        actor: 'system-seed',
      },
      {
        packageId: 'pkg_faction_shirt_sponsor',
        brandName: 'KINETIC FORGE',
        tagline: 'Edge-Grade Alloy Works',
        headlineText: 'KINETIC FORGE · OFFICIAL SCISSORS KIT PARTNER',
        accentHex: '#F43F5E',
        contactName: 'M. Kovacs',
        contactEmail: 'media@kineticforge.rpsn.example',
        assetId: kineticLogo.id,
        targetFaction: 'scissors',
        jerseySlot: 'jersey_front',
        createdByAdmin: true,
        waivePayment: true,
        autoApproveAndActivate: true,
        actor: 'system-seed',
      },
      {
        packageId: 'pkg_individual_athlete_sponsor',
        brandName: 'HYPERCUBE LABS',
        tagline: '4D Telemetry Engineering',
        headlineText: 'HYPERCUBE LABS',
        accentHex: '#A855F7',
        contactName: 'Dr. L. Ng',
        contactEmail: 'sponsors@hypercubelabs.rpsn.example',
        assetId: hypercubeLogo.id,
        targetAthleteId: 'rock_0',
        jerseySlot: 'jersey_back',
        createdByAdmin: true,
        waivePayment: true,
        autoApproveAndActivate: true,
        actor: 'system-seed',
      },
      {
        packageId: 'pkg_pitchside_led_sponsor',
        brandName: 'AETHER DYNAMICS',
        tagline: 'BUILT FOR THE HEXAGON',
        headlineText: 'AETHER DYNAMICS · ENGINEERED FOR THE TESSERACT',
        accentHex: '#F59E0B',
        contactName: 'Devon Sato',
        contactEmail: 'partners@aetherdynamics.rpsn.example',
        assetId: aetherLogo.id,
        stadiumPlacement: 'pitchside_led',
        createdByAdmin: true,
        waivePayment: true,
        autoApproveAndActivate: true,
        actor: 'system-seed',
      },
      {
        packageId: 'pkg_pitchside_led_sponsor',
        brandName: 'SOLARIS CHRONO',
        tagline: 'OFFICIAL MATCH CLOCK',
        headlineText: 'SOLARIS CHRONO · 42 SECONDS TO GLORY',
        accentHex: '#10B981',
        contactName: 'R. Tan',
        contactEmail: 'desk@solarischrono.rpsn.example',
        assetId: solarisLogo.id,
        stadiumPlacement: 'jumbotron_intermission',
        createdByAdmin: true,
        waivePayment: true,
        autoApproveAndActivate: true,
        actor: 'system-seed',
      },
      {
        packageId: 'pkg_pitchside_led_sponsor',
        brandName: 'HYPERCUBE LABS',
        tagline: 'LIVE TELEMETRY PARTNER',
        headlineText: 'HYPERCUBE LABS · BROADCAST DESK',
        accentHex: '#A855F7',
        contactName: 'Dr. L. Ng',
        contactEmail: 'sponsors@hypercubelabs.rpsn.example',
        assetId: hypercubeLogo.id,
        stadiumPlacement: 'booth_backdrop',
        createdByAdmin: true,
        waivePayment: true,
        autoApproveAndActivate: true,
        actor: 'system-seed',
      },
      {
        packageId: 'pkg_pitchside_led_sponsor',
        brandName: 'KINETIC FORGE',
        tagline: 'OFFICIAL ARENA PARTNER',
        headlineText: 'KINETIC FORGE',
        accentHex: '#F43F5E',
        contactName: 'M. Kovacs',
        contactEmail: 'media@kineticforge.rpsn.example',
        assetId: kineticLogo.id,
        stadiumPlacement: 'lower_third',
        createdByAdmin: true,
        waivePayment: true,
        autoApproveAndActivate: true,
        actor: 'system-seed',
      },
      {
        packageId: 'pkg_rpsn_programme_sponsor',
        brandName: 'VORTEX HYDRATION',
        tagline: 'Stay Charged Through Overtime',
        headlineText: 'VORTEX HYDRATION',
        accentHex: '#38BDF8',
        contactName: 'claire.vortex',
        contactEmail: 'brand@vortexhydration.rpsn.example',
        assetId: vortexLogo.id,
        stadiumPlacement: 'programme_title',
        programmeId: 'matchday',
        createdByAdmin: true,
        waivePayment: true,
        autoApproveAndActivate: true,
        actor: 'system-seed',
      },
      {
        packageId: 'pkg_rpsn_programme_sponsor',
        brandName: 'KINETIC FORGE',
        tagline: 'Sharpest Analysis in the League',
        headlineText: 'KINETIC FORGE',
        accentHex: '#F43F5E',
        contactName: 'M. Kovacs',
        contactEmail: 'media@kineticforge.rpsn.example',
        assetId: kineticLogo.id,
        stadiumPlacement: 'programme_title',
        programmeId: 'the_final_cut',
        createdByAdmin: true,
        waivePayment: true,
        autoApproveAndActivate: true,
        actor: 'system-seed',
      },
      {
        packageId: 'pkg_rpsn_programme_sponsor',
        brandName: 'SOLARIS CHRONO',
        tagline: 'Every Moment From The Stands',
        headlineText: 'SOLARIS CHRONO',
        accentHex: '#10B981',
        contactName: 'R. Tan',
        contactEmail: 'desk@solarischrono.rpsn.example',
        assetId: solarisLogo.id,
        stadiumPlacement: 'programme_title',
        programmeId: 'from_the_stands',
        createdByAdmin: true,
        waivePayment: true,
        autoApproveAndActivate: true,
        actor: 'system-seed',
      },
      {
        packageId: 'pkg_fan_placard',
        brandName: 'Kairo Tan',
        tagline: 'Section 101 Supporter',
        headlineText: 'HOLD THE LINE IRONCLAD!',
        accentHex: '#F59E0B',
        contactName: 'Kairo Tan',
        contactEmail: 'kairo@fans.rpsn.example',
        assetId: placardArt.id,
        targetFaction: 'rock',
        bannerType: 'handheld_placard',
        grandstandSection: 'North Gate · Section 101 (Rock Terrace)',
        createdByAdmin: true,
        waivePayment: true,
        autoApproveAndActivate: true,
        actor: 'system-seed',
      },
      {
        packageId: 'pkg_fan_club_flag',
        brandName: 'Paper Ultras KL',
        tagline: 'East Arch Flag Crew',
        headlineText: 'FOLD THE COMPETITION',
        accentHex: '#38BDF8',
        contactName: 'Nadia Lim',
        contactEmail: 'nadia@fans.rpsn.example',
        assetId: flagArt.id,
        targetFaction: 'paper',
        bannerType: 'supporter_flag',
        grandstandSection: 'East Arch · Section 104 (Paper Gallery)',
        createdByAdmin: true,
        waivePayment: true,
        autoApproveAndActivate: true,
        actor: 'system-seed',
      },
      {
        packageId: 'pkg_superfan_banner',
        brandName: 'Blade Syndicate',
        tagline: 'South Spire Terrace',
        headlineText: 'SCISSORS NEVER BLUNT · SECTION 107',
        accentHex: '#F43F5E',
        contactName: 'Blade Syndicate Club',
        contactEmail: 'blades@fans.rpsn.example',
        assetId: railingArt.id,
        targetFaction: 'scissors',
        bannerType: 'stadium_railing_banner',
        grandstandSection: 'South Spire · Section 107 (Scissors Curve)',
        createdByAdmin: true,
        waivePayment: true,
        autoApproveAndActivate: true,
        actor: 'system-seed',
      },
      {
        packageId: 'pkg_eternal_supporter',
        brandName: 'Tesseract Founders',
        tagline: 'Upper Hypercube Guild',
        headlineText: 'THE ETERNAL LEAGUE · FOUR DIMENSIONS OF GLORY',
        accentHex: '#38BDF8',
        contactName: 'Tesseract Founders Guild',
        contactEmail: 'founders@fans.rpsn.example',
        assetId: grandstandArt.id,
        targetFaction: null,
        bannerType: 'large_grandstand_banner',
        grandstandSection: 'Upper Hypercube · Section 201 (Skyline Tier)',
        createdByAdmin: true,
        waivePayment: true,
        autoApproveAndActivate: true,
        actor: 'system-seed',
      },
      {
        packageId: 'pkg_jumbotron_shoutout',
        brandName: 'Hana & Section 204',
        tagline: 'Live From Broadcast Row',
        headlineText: 'HAPPY MATCHDAY FROM KUALA LUMPUR!',
        accentHex: '#10B981',
        contactName: 'Hana Wong',
        contactEmail: 'hana@fans.rpsn.example',
        assetId: jumbotronArt.id,
        targetFaction: null,
        bannerType: 'jumbotron_shoutout',
        grandstandSection: 'Broadcast Row · Section 204 (Booth Side)',
        createdByAdmin: true,
        waivePayment: true,
        autoApproveAndActivate: true,
        actor: 'system-seed',
      },
    ];

    for (const item of seedCampaigns) {
      this.createCampaign(item);
    }

    // Seed one approved adopted virtual supporter so Mike Check & Fan Cam demonstrate it immediately
    this.upsertAdoptedSupporter({
      basePersistentFanId: 'fan_001',
      ownerEmail: 'kairo@fans.rpsn.example',
      displayName: 'Kairo "Granite" Tan',
      faction: 'rock',
      favoriteAthleteId: 'rock_0',
      grandstandSection: 'North Gate · Section 101 (Rock Terrace)',
      outfitStyle: 'faction_jersey',
      bannerAssetId: placardArt.id,
      bannerCaption: 'HOLD THE LINE IRONCLAD!',
      fictionalTagline: 'Never misses a Season opening whistle from Section 101.',
      autoApprove: true,
    });
  }

  // ==================== PACKAGES ====================

  public listPackages(includeInactive = false): SponsorPackage[] {
    const sql = includeInactive
      ? 'SELECT * FROM packages ORDER BY sort_order ASC, name ASC'
      : 'SELECT * FROM packages WHERE active = 1 ORDER BY sort_order ASC, name ASC';
    const rows = this.db.prepare(sql).all() as Record<string, unknown>[];
    return rows.map((r) => this.mapPackage(r));
  }

  public getPackage(id: string): SponsorPackage | null {
    const row = this.db
      .prepare('SELECT * FROM packages WHERE id = ? OR slug = ?')
      .get(id, id) as Record<string, unknown> | undefined;
    return row ? this.mapPackage(row) : null;
  }

  public updatePackage(
    id: string,
    patch: Partial<{
      name: string;
      description: string;
      priceMyr: number;
      durationValue: number;
      exclusive: boolean;
      active: boolean;
    }>,
    actor: string,
  ): SponsorPackage {
    const existing = this.getPackage(id);
    if (!existing) {
      throw new FanzoneConflictError('PACKAGE_NOT_FOUND', 'Package not found.', 404);
    }
    const nextName = patch.name !== undefined ? sanitizeText(patch.name, 80, existing.name) : existing.name;
    const nextDesc =
      patch.description !== undefined
        ? sanitizeText(patch.description, 280, existing.description)
        : existing.description;
    const nextPrice =
      patch.priceMyr !== undefined && Number.isFinite(patch.priceMyr) && patch.priceMyr >= 0
        ? Math.round(patch.priceMyr * 100) / 100
        : existing.priceMyr;
    const nextDuration =
      patch.durationValue !== undefined &&
      Number.isInteger(patch.durationValue) &&
      patch.durationValue >= 1
        ? patch.durationValue
        : existing.durationValue;
    const nextExclusive = patch.exclusive !== undefined ? patch.exclusive : existing.exclusive;
    const nextActive = patch.active !== undefined ? patch.active : existing.active;
    const now = new Date().toISOString();

    this.db
      .prepare(
        `UPDATE packages
         SET name = ?, description = ?, price_myr = ?, duration_value = ?, exclusive = ?, active = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        nextName,
        nextDesc,
        nextPrice,
        nextDuration,
        nextExclusive ? 1 : 0,
        nextActive ? 1 : 0,
        now,
        existing.id,
      );

    this.writeAuditLog(
      actor,
      'PACKAGE_UPDATED',
      'package',
      existing.id,
      `Updated ${nextName} (RM${nextPrice} MYR, duration ${nextDuration})`,
      { priceMyr: nextPrice, durationValue: nextDuration, exclusive: nextExclusive, active: nextActive },
    );

    return this.getPackage(existing.id)!;
  }

  // ==================== ASSETS ====================

  public storeUploadedAsset(input: {
    buffer: Buffer;
    originalFilename: string;
    ownerName: string;
    ownerEmail: string;
    requireAlpha?: boolean;
  }): CommercialAsset {
    const validated = validateCommercialImageBuffer(input.buffer, {
      requireAlpha: input.requireAlpha,
    });
    const id = `ast_${crypto.randomUUID()}`;
    const privateFilename = `${id}.${validated.extension}`;
    const targetPath = resolveSafeChildPath(this.privateAssetsDir, [privateFilename]);
    fs.writeFileSync(targetPath, input.buffer);

    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO assets (
          id, owner_name, owner_email, original_filename, mime_type, extension,
          byte_size, width, height, has_alpha, sha256,
          storage_kind, private_filename, public_filename,
          moderation_state, rejection_reason, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'private_pending', ?, NULL, 'PENDING', NULL, ?, ?)`,
      )
      .run(
        id,
        sanitizeText(input.ownerName, 80, 'RPSN Fan'),
        sanitizeText(input.ownerEmail, 120, 'fan@rpsn.local'),
        sanitizeText(input.originalFilename, 140, `upload.${validated.extension}`),
        validated.mimeType,
        validated.extension,
        validated.byteSize,
        validated.width,
        validated.height,
        validated.hasAlpha ? 1 : 0,
        validated.sha256,
        privateFilename,
        now,
        now,
      );

    return this.getAsset(id)!;
  }

  public getAsset(id: string): CommercialAsset | null {
    const row = this.db.prepare('SELECT * FROM assets WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapAsset(row) : null;
  }

  public getPrivateAssetFileInfo(
    id: string,
  ): { filePath: string; mimeType: string; originalFilename: string } | null {
    const row = this.db
      .prepare('SELECT private_filename, mime_type, original_filename FROM assets WHERE id = ?')
      .get(id) as
      | { private_filename: string; mime_type: string; original_filename: string }
      | undefined;
    if (!row) return null;
    const filePath = resolveSafeChildPath(this.privateAssetsDir, [row.private_filename]);
    if (!fs.existsSync(filePath)) return null;
    return {
      filePath,
      mimeType: row.mime_type,
      originalFilename: row.original_filename,
    };
  }

  public publishAssetToPublic(assetId: string, actor: string): CommercialAsset {
    const row = this.db.prepare('SELECT * FROM assets WHERE id = ?').get(assetId) as
      | Record<string, unknown>
      | undefined;
    if (!row) {
      throw new FanzoneConflictError('ASSET_NOT_FOUND', 'Asset not found.', 404);
    }
    const privateFilename = String(row.private_filename);
    const ext = String(row.extension);
    const publicFilename = `${assetId}.${ext}`;
    const srcPath = resolveSafeChildPath(this.privateAssetsDir, [privateFilename]);
    const destPath = resolveSafeChildPath(this.publicAssetsDir, [publicFilename]);

    if (fs.existsSync(srcPath)) {
      fs.copyFileSync(srcPath, destPath);
    }

    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE assets
         SET storage_kind = 'public_approved', public_filename = ?, moderation_state = 'APPROVED',
             rejection_reason = NULL, updated_at = ?
         WHERE id = ?`,
      )
      .run(publicFilename, now, assetId);

    this.writeAuditLog(
      actor,
      'ASSET_APPROVED',
      'asset',
      assetId,
      `Published approved artwork ${publicFilename} to public broadcast directory`,
      { publicFilename },
    );

    return this.getAsset(assetId)!;
  }

  public revokePublicAsset(
    assetId: string,
    moderationState: 'REJECTED' | 'REMOVED',
    reason: string,
    actor: string,
  ): CommercialAsset | null {
    const row = this.db.prepare('SELECT * FROM assets WHERE id = ?').get(assetId) as
      | Record<string, unknown>
      | undefined;
    if (!row) return null;

    if (row.public_filename) {
      try {
        const pubPath = resolveSafeChildPath(this.publicAssetsDir, [String(row.public_filename)]);
        if (fs.existsSync(pubPath)) fs.unlinkSync(pubPath);
      } catch {
        // Ignore cleanup failure
      }
    }

    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE assets
         SET storage_kind = 'private_pending', public_filename = NULL,
             moderation_state = ?, rejection_reason = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(moderationState, sanitizeText(reason, 240, 'Removed by moderation'), now, assetId);

    this.writeAuditLog(
      actor,
      moderationState === 'REMOVED' ? 'ASSET_EMERGENCY_REMOVED' : 'ASSET_REJECTED',
      'asset',
      assetId,
      `${moderationState}: ${reason}`,
      { reason },
    );

    return this.getAsset(assetId);
  }

  // ==================== CAMPAIGNS & EXCLUSIVITY ====================

  private ensureFan(displayName: string, email: string): string {
    const cleanEmail = sanitizeText(email, 120, 'fan@rpsn.local').toLowerCase();
    const cleanName = sanitizeText(displayName, 80, 'RPSN Fan');
    const existing = this.db
      .prepare('SELECT id FROM fans WHERE email = ?')
      .get(cleanEmail) as { id: string } | undefined;
    if (existing) return existing.id;
    const id = `fan_${crypto.randomUUID()}`;
    const now = new Date().toISOString();
    this.db
      .prepare('INSERT INTO fans (id, display_name, email, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, cleanName, cleanEmail, now, now);
    return id;
  }

  private ensureSponsor(brandName: string, contactName: string, contactEmail: string, accentHex: string): string {
    const cleanBrand = sanitizeText(brandName, 80, 'RPSN Partner');
    const cleanEmail = sanitizeText(contactEmail, 120, 'sponsor@rpsn.local').toLowerCase();
    const existing = this.db
      .prepare('SELECT id FROM sponsors WHERE brand_name = ? AND contact_email = ?')
      .get(cleanBrand, cleanEmail) as { id: string } | undefined;
    if (existing) return existing.id;
    const id = `spn_${crypto.randomUUID()}`;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO sponsors (id, brand_name, contact_name, contact_email, accent_hex, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, cleanBrand, sanitizeText(contactName, 80, cleanBrand), cleanEmail, accentHex, now, now);
    return id;
  }

  private assertNoExclusiveOverlap(opts: {
    slotKey: string;
    startSeason: number;
    startFixture: number;
    endSeason: number;
    endFixture: number;
    excludeCampaignId?: string;
  }): void {
    const placeholders = EXCLUSIVE_LOCKING_STATUSES.map(() => '?').join(', ');
    const rows = this.db
      .prepare(
        `SELECT p.campaign_id, p.start_season, p.start_fixture, p.end_season, p.end_fixture, c.brand_name, c.status
         FROM placements p
         JOIN campaigns c ON c.id = p.campaign_id
         WHERE p.exclusive = 1
           AND p.slot_key = ?
           AND c.status IN (${placeholders})`,
      )
      .all(opts.slotKey, ...EXCLUSIVE_LOCKING_STATUSES) as Array<{
      campaign_id: string;
      start_season: number;
      start_fixture: number;
      end_season: number;
      end_fixture: number;
      brand_name: string;
      status: string;
    }>;

    const reqStart = fixtureIndex(opts.startSeason, opts.startFixture);
    const reqEnd = fixtureIndex(opts.endSeason, opts.endFixture);

    for (const r of rows) {
      if (opts.excludeCampaignId && r.campaign_id === opts.excludeCampaignId) continue;
      const exStart = fixtureIndex(r.start_season, r.start_fixture);
      const exEnd = fixtureIndex(r.end_season, r.end_fixture);
      if (reqStart <= exEnd && exStart <= reqEnd) {
        throw new FanzoneConflictError(
          'EXCLUSIVE_SLOT_CONFLICT',
          `Exclusive slot "${opts.slotKey}" is already reserved by ${r.brand_name} (${r.status}) for Season ${r.start_season}–${r.end_season}.`,
          409,
        );
      }
    }
  }

  public createCampaign(input: CreateCampaignInput): CampaignRecord {
    const pkg = this.getPackage(input.packageId);
    if (!pkg || !pkg.active) {
      throw new FanzoneConflictError('PACKAGE_UNAVAILABLE', 'Selected sponsorship package is unavailable.', 404);
    }

    const brandName = sanitizeText(input.brandName, 70);
    const contactName = sanitizeText(input.contactName, 70, brandName);
    const contactEmail = sanitizeText(input.contactEmail, 120);
    if (!brandName || !contactEmail) {
      throw new FanzoneConflictError(
        'INVALID_CAMPAIGN_INPUT',
        'Brand/supporter name and contact email are required.',
        400,
      );
    }

    const category = pkg.category;
    const jerseySlot =
      category === 'athlete_jersey' || category === 'faction_jersey'
        ? input.jerseySlot ?? pkg.defaultJerseySlot ?? 'jersey_front'
        : null;
    const bannerType =
      category === 'fan_wall'
        ? input.bannerType ?? pkg.defaultBannerType ?? 'handheld_placard'
        : null;
    const stadiumPlacement =
      category === 'stadium_signage'
        ? input.stadiumPlacement ?? pkg.defaultStadiumPlacement ?? 'pitchside_led'
        : category === 'broadcast_programme'
          ? 'programme_title'
          : null;
    const programmeId =
      category === 'broadcast_programme' ? input.programmeId ?? 'matchday' : null;

    if (category === 'athlete_jersey' && !input.targetAthleteId) {
      throw new FanzoneConflictError('ATHLETE_REQUIRED', 'Please choose an athlete to sponsor.', 400);
    }
    if (category === 'faction_jersey' && !input.targetFaction) {
      throw new FanzoneConflictError('FACTION_REQUIRED', 'Please choose a faction to sponsor.', 400);
    }

    const startSeason = Math.max(1, Number(input.startSeason ?? 1) || 1);
    const startFixture = Math.max(1, Number(input.startFixture ?? 1) || 1);
    const endSeason =
      input.endSeason !== undefined
        ? Math.max(startSeason, Number(input.endSeason) || startSeason)
        : pkg.durationType === 'season'
          ? startSeason + Math.max(0, pkg.durationValue - 1)
          : startSeason;
    const endFixture =
      input.endFixture !== undefined
        ? Math.max(1, Number(input.endFixture) || 999)
        : pkg.durationType === 'matches'
          ? startFixture + Math.max(0, pkg.durationValue - 1)
          : 999;

    const slotKey = buildCanonicalSlotKey({
      category,
      targetAthleteId: input.targetAthleteId ?? null,
      targetFaction: input.targetFaction ?? null,
      jerseySlot,
      bannerType,
      stadiumPlacement,
      programmeId,
      grandstandSection: input.grandstandSection ?? null,
    });

    const accentHex = sanitizeHex(input.accentHex, '#38BDF8');
    const campaignId = `cmp_${crypto.randomUUID()}`;
    const placementId = `plc_${crypto.randomUUID()}`;
    const now = new Date().toISOString();

    const isAdmin = Boolean(input.createdByAdmin);
    const waivePayment = isAdmin && Boolean(input.waivePayment);
    const paymentRequired = !waivePayment;
    const paymentStatus: PaymentStatus = waivePayment ? 'WAIVED_ADMIN' : 'PENDING';
    const initialStatus: CampaignStatus =
      isAdmin && input.autoApproveAndActivate && waivePayment ? 'ACTIVE' : 'DRAFT';

    // Atomic transaction to prevent concurrent overlapping exclusive reservations
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (pkg.exclusive) {
        this.assertNoExclusiveOverlap({
          slotKey,
          startSeason,
          startFixture,
          endSeason,
          endFixture,
        });
      }

      const fanId =
        category === 'fan_wall' ? this.ensureFan(contactName, contactEmail) : null;
      const sponsorId =
        category !== 'fan_wall'
          ? this.ensureSponsor(brandName, contactName, contactEmail, accentHex)
          : null;

      this.db
        .prepare(
          `INSERT INTO campaigns (
            id, package_id, sponsor_id, fan_id, brand_name, tagline, headline_text, accent_hex,
            contact_name, contact_email, status, payment_required, payment_status, asset_id,
            moderation_notes, approved_by, approved_at, created_by_admin, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          campaignId,
          pkg.id,
          sponsorId,
          fanId,
          brandName,
          sanitizeText(input.tagline, 100),
          sanitizeText(input.headlineText, 120, brandName),
          accentHex,
          contactName,
          contactEmail.toLowerCase(),
          initialStatus,
          paymentRequired ? 1 : 0,
          paymentStatus,
          input.assetId ?? null,
          initialStatus === 'ACTIVE' ? 'Approved and activated by Commercial Manager.' : null,
          initialStatus === 'ACTIVE' ? input.actor ?? 'admin' : null,
          initialStatus === 'ACTIVE' ? now : null,
          isAdmin ? 1 : 0,
          now,
          now,
        );

      this.db
        .prepare(
          `INSERT INTO placements (
            id, campaign_id, category, exclusive, slot_key,
            target_athlete_id, target_faction, jersey_slot, banner_type,
            stadium_placement, programme_id, grandstand_section,
            start_season, start_fixture, end_season, end_fixture,
            starts_at, ends_at, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          placementId,
          campaignId,
          category,
          pkg.exclusive ? 1 : 0,
          slotKey,
          input.targetAthleteId ?? null,
          input.targetFaction ?? null,
          jerseySlot,
          bannerType,
          stadiumPlacement,
          programmeId,
          input.grandstandSection ? sanitizeText(input.grandstandSection, 90) : null,
          startSeason,
          startFixture,
          endSeason,
          endFixture,
          input.startsAt ?? now,
          input.endsAt ?? null,
          now,
        );

      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    if (initialStatus === 'ACTIVE' && input.assetId) {
      this.publishAssetToPublic(input.assetId, input.actor ?? 'admin');
    }

    this.writeAuditLog(
      input.actor ?? contactEmail,
      'CAMPAIGN_CREATED',
      'campaign',
      campaignId,
      `Created ${pkg.name} campaign for ${brandName} (${initialStatus})`,
      { slotKey, exclusive: pkg.exclusive, status: initialStatus },
    );

    // Record initial scheduled exposure marker when active/scheduled
    if (initialStatus === 'ACTIVE') {
      this.recordExposureEvent({
        campaignId,
        placementId,
        fixtureId: `S${startSeason}-F${startFixture}`,
        season: startSeason,
        eventType: 'fixtures_displayed',
        confirmation: 'scheduled',
        valueNum: pkg.durationValue,
      });
    }

    return this.getCampaign(campaignId)!;
  }

  public getCampaign(id: string): CampaignRecord | null {
    const row = this.db
      .prepare(
        `SELECT c.*, p.name as package_name
         FROM campaigns c
         JOIN packages p ON p.id = c.package_id
         WHERE c.id = ?`,
      )
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.hydrateCampaign(row) : null;
  }

  public listCampaigns(filter?: {
    status?: CampaignStatus;
    category?: PlacementCategory;
  }): CampaignRecord[] {
    const conditions: string[] = [];
    const params: (string | number)[] = [];
    if (filter?.status) {
      conditions.push('c.status = ?');
      params.push(filter.status);
    }
    if (filter?.category) {
      conditions.push('pl.category = ?');
      params.push(filter.category);
    }
    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows = this.db
      .prepare(
        `SELECT c.*, p.name as package_name
         FROM campaigns c
         JOIN packages p ON p.id = c.package_id
         LEFT JOIN placements pl ON pl.campaign_id = c.id
         ${where}
         ORDER BY c.created_at DESC`,
      )
      .all(...params) as Record<string, unknown>[];
    return rows.map((r) => this.hydrateCampaign(r));
  }

  // ==================== SANDBOX PAYMENTS ====================

  public createPaymentRecord(input: {
    campaignId: string;
    provider: 'sandbox' | 'stripe';
    mode: 'sandbox' | 'live';
    amountMyr: number;
    providerSessionId: string;
  }): PaymentRecord {
    const id = `pay_${crypto.randomUUID()}`;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO payments (
          id, campaign_id, provider, mode, status, amount_myr, currency,
          provider_session_id, provider_receipt_ref, created_at, confirmed_at
        ) VALUES (?, ?, ?, ?, 'PENDING', ?, 'MYR', ?, NULL, ?, NULL)`,
      )
      .run(
        id,
        input.campaignId,
        input.provider,
        input.mode,
        input.amountMyr,
        input.providerSessionId,
        now,
      );
    return this.getPayment(id)!;
  }

  public getPayment(id: string): PaymentRecord | null {
    const row = this.db.prepare('SELECT * FROM payments WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapPayment(row) : null;
  }

  public confirmSandboxPaymentAndSubmit(
    paymentId: string,
    receiptRef: string,
    confirmedAt: string,
  ): { payment: PaymentRecord; campaign: CampaignRecord } {
    const payment = this.getPayment(paymentId);
    if (!payment) {
      throw new FanzoneConflictError('PAYMENT_NOT_FOUND', 'Sandbox payment session not found.', 404);
    }
    const campaign = this.getCampaign(payment.campaignId);
    if (!campaign || !campaign.placement) {
      throw new FanzoneConflictError('CAMPAIGN_NOT_FOUND', 'Campaign not found.', 404);
    }

    this.db.exec('BEGIN IMMEDIATE');
    try {
      // Re-validate exclusive slot atomically before locking slot into SUBMITTED
      if (campaign.placement.exclusive) {
        this.assertNoExclusiveOverlap({
          slotKey: campaign.placement.slotKey,
          startSeason: campaign.placement.startSeason,
          startFixture: campaign.placement.startFixture,
          endSeason: campaign.placement.endSeason,
          endFixture: campaign.placement.endFixture,
          excludeCampaignId: campaign.id,
        });
      }

      const now = new Date().toISOString();
      this.db
        .prepare(
          `UPDATE payments SET status = 'PAID_SANDBOX', provider_receipt_ref = ?, confirmed_at = ? WHERE id = ?`,
        )
        .run(receiptRef, confirmedAt, paymentId);

      // Payment confirmation transitions DRAFT -> SUBMITTED (awaiting moderation; NEVER straight to ACTIVE)
      const nextStatus: CampaignStatus =
        campaign.status === 'DRAFT' ? 'SUBMITTED' : campaign.status;
      this.db
        .prepare(
          `UPDATE campaigns SET payment_status = 'PAID_SANDBOX', status = ?, updated_at = ? WHERE id = ?`,
        )
        .run(nextStatus, now, campaign.id);

      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    this.writeAuditLog(
      campaign.contactEmail,
      'PAYMENT_SANDBOX_CONFIRMED',
      'campaign',
      campaign.id,
      `Sandbox payment confirmed (${receiptRef}) for RM${payment.amountMyr} MYR. Campaign queued for moderation.`,
      { paymentId, receiptRef, amountMyr: payment.amountMyr },
    );

    return {
      payment: this.getPayment(paymentId)!,
      campaign: this.getCampaign(campaign.id)!,
    };
  }

  // ==================== MODERATION & LIFECYCLE ====================

  public transitionCampaignStatus(opts: {
    campaignId: string;
    nextStatus: CampaignStatus;
    actor: string;
    notes?: string;
    emergencyRemove?: boolean;
  }): CampaignRecord {
    const campaign = this.getCampaign(opts.campaignId);
    if (!campaign) {
      throw new FanzoneConflictError('CAMPAIGN_NOT_FOUND', 'Campaign not found.', 404);
    }

    const allowed = ALLOWED_TRANSITIONS[campaign.status] ?? [];
    if (!opts.emergencyRemove && campaign.status !== opts.nextStatus && !allowed.includes(opts.nextStatus)) {
      throw new FanzoneConflictError(
        'INVALID_STATUS_TRANSITION',
        `Cannot transition campaign from ${campaign.status} to ${opts.nextStatus}.`,
        400,
      );
    }

    // Payment gate: payment-required campaigns cannot become SCHEDULED or ACTIVE until paid
    if (
      (opts.nextStatus === 'SCHEDULED' || opts.nextStatus === 'ACTIVE') &&
      campaign.paymentRequired &&
      campaign.paymentStatus !== 'PAID_SANDBOX' &&
      campaign.paymentStatus !== 'WAIVED_ADMIN'
    ) {
      throw new FanzoneConflictError(
        'PAYMENT_REQUIRED',
        'Campaign cannot be scheduled or activated until server-side payment confirmation is complete.',
        402,
      );
    }

    const now = new Date().toISOString();
    const notes = sanitizeText(opts.notes, 280, campaign.moderationNotes ?? '');

    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (
        campaign.placement?.exclusive &&
        EXCLUSIVE_LOCKING_STATUSES.includes(opts.nextStatus)
      ) {
        this.assertNoExclusiveOverlap({
          slotKey: campaign.placement.slotKey,
          startSeason: campaign.placement.startSeason,
          startFixture: campaign.placement.startFixture,
          endSeason: campaign.placement.endSeason,
          endFixture: campaign.placement.endFixture,
          excludeCampaignId: campaign.id,
        });
      }

      const approving =
        opts.nextStatus === 'APPROVED' ||
        opts.nextStatus === 'SCHEDULED' ||
        opts.nextStatus === 'ACTIVE';

      this.db
        .prepare(
          `UPDATE campaigns
           SET status = ?, moderation_notes = ?,
               approved_by = CASE WHEN ? = 1 THEN ? ELSE approved_by END,
               approved_at = CASE WHEN ? = 1 THEN COALESCE(approved_at, ?) ELSE approved_at END,
               updated_at = ?
           WHERE id = ?`,
        )
        .run(
          opts.nextStatus,
          notes || null,
          approving ? 1 : 0,
          opts.actor,
          approving ? 1 : 0,
          now,
          now,
          campaign.id,
        );

      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    // Publish or revoke artwork cleanly
    if (campaign.assetId) {
      if (
        opts.nextStatus === 'APPROVED' ||
        opts.nextStatus === 'SCHEDULED' ||
        opts.nextStatus === 'ACTIVE'
      ) {
        this.publishAssetToPublic(campaign.assetId, opts.actor);
      } else if (
        opts.emergencyRemove ||
        opts.nextStatus === 'REJECTED' ||
        opts.nextStatus === 'SUSPENDED' ||
        opts.nextStatus === 'CANCELLED'
      ) {
        this.revokePublicAsset(
          campaign.assetId,
          opts.emergencyRemove ? 'REMOVED' : 'REJECTED',
          notes || `Campaign ${opts.nextStatus}`,
          opts.actor,
        );
      }
    }

    if (
      (opts.nextStatus === 'SCHEDULED' || opts.nextStatus === 'ACTIVE') &&
      campaign.placement
    ) {
      const pkg = this.getPackage(campaign.packageId);
      this.recordExposureEvent({
        campaignId: campaign.id,
        placementId: campaign.placement.id,
        fixtureId: `S${campaign.placement.startSeason}-F${campaign.placement.startFixture}`,
        season: campaign.placement.startSeason,
        eventType: 'fixtures_displayed',
        confirmation: 'scheduled',
        valueNum: pkg?.durationValue ?? 1,
      });
    }

    this.writeAuditLog(
      opts.actor,
      opts.emergencyRemove ? 'EMERGENCY_REMOVAL' : `CAMPAIGN_${opts.nextStatus}`,
      'campaign',
      campaign.id,
      `${campaign.brandName}: ${campaign.status} -> ${opts.nextStatus}${notes ? ` (${notes})` : ''}`,
      { from: campaign.status, to: opts.nextStatus, emergencyRemove: Boolean(opts.emergencyRemove) },
    );

    return this.getCampaign(campaign.id)!;
  }

  // ==================== ADOPTED VIRTUAL SUPPORTERS ====================

  public upsertAdoptedSupporter(input: UpsertAdoptedSupporterInput): AdoptedSupporterRecord {
    const fanId = this.ensureFan(input.displayName, input.ownerEmail);
    const now = new Date().toISOString();
    const displayName = sanitizeText(input.displayName, 48);
    if (!displayName) {
      throw new FanzoneConflictError('DISPLAY_NAME_REQUIRED', 'Supporter display name is required.', 400);
    }

    const moderationState: ModerationState = input.autoApprove ? 'APPROVED' : 'PENDING';
    const id = input.id ?? `sup_${crypto.randomUUID()}`;
    const existing = this.getAdoptedSupporter(id);

    if (existing) {
      this.db
        .prepare(
          `UPDATE adopted_supporters
           SET display_name = ?, faction = ?, favorite_athlete_id = ?, grandstand_section = ?,
               outfit_style = ?, avatar_asset_id = ?, banner_asset_id = ?,
               banner_caption = ?, fictional_tagline = ?, moderation_state = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          displayName,
          input.faction,
          sanitizeText(input.favoriteAthleteId, 40, 'rock_0'),
          sanitizeText(input.grandstandSection, 90, 'North Gate · Section 101 (Rock Terrace)'),
          input.outfitStyle,
          input.avatarAssetId ?? existing.avatarAssetId,
          input.bannerAssetId ?? existing.bannerAssetId,
          sanitizeText(input.bannerCaption, 80),
          sanitizeText(input.fictionalTagline, 140),
          moderationState,
          now,
          id,
        );
    } else {
      this.db
        .prepare(
          `INSERT INTO adopted_supporters (
            id, base_persistent_fan_id, fan_id, display_name, faction,
            favorite_athlete_id, grandstand_section, outfit_style,
            avatar_asset_id, banner_asset_id, banner_caption, fictional_tagline,
            attendance_count, moderation_state, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
        )
        .run(
          id,
          input.basePersistentFanId ?? null,
          fanId,
          displayName,
          input.faction,
          sanitizeText(input.favoriteAthleteId, 40, 'rock_0'),
          sanitizeText(input.grandstandSection, 90, 'North Gate · Section 101 (Rock Terrace)'),
          input.outfitStyle,
          input.avatarAssetId ?? null,
          input.bannerAssetId ?? null,
          sanitizeText(input.bannerCaption, 80),
          sanitizeText(input.fictionalTagline, 140),
          moderationState,
          now,
          now,
        );
    }

    if (input.autoApprove) {
      if (input.avatarAssetId) this.publishAssetToPublic(input.avatarAssetId, 'system-seed');
      if (input.bannerAssetId) this.publishAssetToPublic(input.bannerAssetId, 'system-seed');
    }

    this.writeAuditLog(
      input.ownerEmail,
      existing ? 'SUPPORTER_UPDATED' : 'SUPPORTER_ADOPTED',
      'adopted_supporter',
      id,
      `Supporter "${displayName}" (${input.faction.toUpperCase()}) saved (${moderationState})`,
      { faction: input.faction, favoriteAthleteId: input.favoriteAthleteId },
    );

    return this.getAdoptedSupporter(id)!;
  }

  public moderateAdoptedSupporter(
    id: string,
    state: ModerationState,
    actor: string,
    reason?: string,
  ): AdoptedSupporterRecord {
    const existing = this.getAdoptedSupporter(id);
    if (!existing) {
      throw new FanzoneConflictError('SUPPORTER_NOT_FOUND', 'Adopted supporter not found.', 404);
    }
    const now = new Date().toISOString();
    this.db
      .prepare('UPDATE adopted_supporters SET moderation_state = ?, updated_at = ? WHERE id = ?')
      .run(state, now, id);

    if (state === 'APPROVED') {
      if (existing.avatarAssetId) this.publishAssetToPublic(existing.avatarAssetId, actor);
      if (existing.bannerAssetId) this.publishAssetToPublic(existing.bannerAssetId, actor);
    } else if (state === 'REJECTED' || state === 'REMOVED') {
      if (existing.avatarAssetId) {
        this.revokePublicAsset(existing.avatarAssetId, state, reason ?? 'Supporter moderation', actor);
      }
      if (existing.bannerAssetId) {
        this.revokePublicAsset(existing.bannerAssetId, state, reason ?? 'Supporter moderation', actor);
      }
    }

    this.writeAuditLog(
      actor,
      `SUPPORTER_${state}`,
      'adopted_supporter',
      id,
      `Supporter "${existing.displayName}" marked ${state}`,
      { reason: reason ?? null },
    );

    return this.getAdoptedSupporter(id)!;
  }

  public incrementSupporterAttendance(id: string): void {
    this.db
      .prepare('UPDATE adopted_supporters SET attendance_count = attendance_count + 1, updated_at = ? WHERE id = ?')
      .run(new Date().toISOString(), id);
  }

  public getAdoptedSupporter(id: string): AdoptedSupporterRecord | null {
    const row = this.db
      .prepare(
        `SELECT s.*,
                av.public_filename as avatar_public_filename,
                bn.public_filename as banner_public_filename
         FROM adopted_supporters s
         LEFT JOIN assets av ON av.id = s.avatar_asset_id AND av.moderation_state = 'APPROVED'
         LEFT JOIN assets bn ON bn.id = s.banner_asset_id AND bn.moderation_state = 'APPROVED'
         WHERE s.id = ?`,
      )
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.mapAdoptedSupporter(row) : null;
  }

  public listAdoptedSupporters(onlyApproved = true): AdoptedSupporterRecord[] {
    const where = onlyApproved ? `WHERE s.moderation_state = 'APPROVED'` : '';
    const rows = this.db
      .prepare(
        `SELECT s.*,
                av.public_filename as avatar_public_filename,
                bn.public_filename as banner_public_filename
         FROM adopted_supporters s
         LEFT JOIN assets av ON av.id = s.avatar_asset_id AND av.moderation_state = 'APPROVED'
         LEFT JOIN assets bn ON bn.id = s.banner_asset_id AND bn.moderation_state = 'APPROVED'
         ${where}
         ORDER BY s.updated_at DESC`,
      )
      .all() as Record<string, unknown>[];
    return rows.map((r) => this.mapAdoptedSupporter(r));
  }

  // ==================== AVAILABILITY & BROADCAST FEED ====================

  public getSlotAvailability(slotKeys: string[], season = 1): SlotAvailabilityItem[] {
    const placeholders = EXCLUSIVE_LOCKING_STATUSES.map(() => '?').join(', ');
    const results: SlotAvailabilityItem[] = [];

    for (const slotKey of slotKeys) {
      const row = this.db
        .prepare(
          `SELECT c.brand_name, c.status, p.start_season, p.end_season
           FROM placements p
           JOIN campaigns c ON c.id = p.campaign_id
           WHERE p.exclusive = 1
             AND p.slot_key = ?
             AND c.status IN (${placeholders})
             AND p.start_season <= ?
             AND p.end_season >= ?
           LIMIT 1`,
        )
        .get(slotKey, ...EXCLUSIVE_LOCKING_STATUSES, season, season) as
        | { brand_name: string; status: CampaignStatus; start_season: number; end_season: number }
        | undefined;

      results.push({
        slotKey,
        available: !row,
        reservedByBrand: row?.brand_name ?? null,
        campaignStatus: row?.status ?? null,
        startSeason: row?.start_season ?? null,
        endSeason: row?.end_season ?? null,
      });
    }

    return results;
  }

  /**
   * Returns ONLY approved, payment-verified, active/scheduled commercial visuals
   * safe for public broadcast rendering. Unapproved, draft, rejected, or suspended
   * assets are NEVER returned here.
   */
  public getActiveBroadcastFeed(opts?: { season?: number; fixture?: number }): ActiveBroadcastCommercialFeed {
    const season = opts?.season;
    const fixture = opts?.fixture;
    const statusPlaceholders = BROADCAST_ELIGIBLE_STATUSES.map(() => '?').join(', ');

    const rows = this.db
      .prepare(
        `SELECT c.id as campaign_id, c.brand_name, c.tagline, c.headline_text, c.accent_hex,
                c.payment_required, c.payment_status, c.status,
                p.id as placement_id, p.category, p.target_athlete_id, p.target_faction,
                p.jersey_slot, p.banner_type, p.stadium_placement, p.programme_id,
                p.grandstand_section, p.start_season, p.start_fixture, p.end_season, p.end_fixture,
                a.public_filename, a.moderation_state as asset_moderation_state
         FROM campaigns c
         JOIN placements p ON p.campaign_id = c.id
         JOIN assets a ON a.id = c.asset_id
         WHERE c.status IN (${statusPlaceholders})
           AND a.moderation_state = 'APPROVED'
           AND a.storage_kind = 'public_approved'
           AND a.public_filename IS NOT NULL
           AND (c.payment_required = 0 OR c.payment_status IN ('PAID_SANDBOX', 'WAIVED_ADMIN'))
         ORDER BY c.created_at ASC`,
      )
      .all(...BROADCAST_ELIGIBLE_STATUSES) as Record<string, unknown>[];

    const athleteSponsors: ActiveJerseySponsorVisual[] = [];
    const factionSponsors: ActiveJerseySponsorVisual[] = [];
    const fanWallBanners: ActiveFanWallBannerVisual[] = [];
    const stadiumSignage: ActiveStadiumSignageVisual[] = [];
    const programmeSponsors: Partial<Record<RpsnProgrammeId, ActiveStadiumSignageVisual>> = {};

    for (const r of rows) {
      if (season !== undefined && fixture !== undefined) {
        const cur = fixtureIndex(season, fixture);
        const start = fixtureIndex(Number(r.start_season), Number(r.start_fixture));
        const end = fixtureIndex(Number(r.end_season), Number(r.end_fixture));
        if (cur < start || cur > end) continue;
      }

      const assetUrl = `/assets/fanzone/${String(r.public_filename)}`;
      const category = String(r.category) as PlacementCategory;

      if (category === 'athlete_jersey' && r.jersey_slot) {
        athleteSponsors.push({
          campaignId: String(r.campaign_id),
          placementId: String(r.placement_id),
          brandName: String(r.brand_name),
          tagline: String(r.tagline ?? ''),
          accentHex: String(r.accent_hex ?? '#38BDF8'),
          slot: String(r.jersey_slot) as JerseySlot,
          assetUrl,
          targetAthleteId: r.target_athlete_id ? String(r.target_athlete_id) : null,
          targetFaction: null,
        });
      } else if (category === 'faction_jersey' && r.jersey_slot) {
        factionSponsors.push({
          campaignId: String(r.campaign_id),
          placementId: String(r.placement_id),
          brandName: String(r.brand_name),
          tagline: String(r.tagline ?? ''),
          accentHex: String(r.accent_hex ?? '#38BDF8'),
          slot: String(r.jersey_slot) as JerseySlot,
          assetUrl,
          targetAthleteId: null,
          targetFaction: r.target_faction ? (String(r.target_faction) as FactionId) : null,
        });
      } else if (category === 'fan_wall' && r.banner_type) {
        fanWallBanners.push({
          campaignId: String(r.campaign_id),
          placementId: String(r.placement_id),
          brandName: String(r.brand_name),
          headlineText: String(r.headline_text ?? r.brand_name),
          accentHex: String(r.accent_hex ?? '#38BDF8'),
          bannerType: String(r.banner_type) as FanWallBannerType,
          assetUrl,
          grandstandSection: r.grandstand_section ? String(r.grandstand_section) : null,
          targetFaction: r.target_faction ? (String(r.target_faction) as FactionId) : null,
        });
      } else if (category === 'stadium_signage' && r.stadium_placement) {
        stadiumSignage.push({
          campaignId: String(r.campaign_id),
          placementId: String(r.placement_id),
          brandName: String(r.brand_name),
          tagline: String(r.tagline ?? ''),
          headlineText: String(r.headline_text ?? r.brand_name),
          accentHex: String(r.accent_hex ?? '#38BDF8'),
          stadiumPlacement: String(r.stadium_placement) as StadiumPlacementType,
          assetUrl,
          programmeId: null,
        });
      } else if (category === 'broadcast_programme' && r.programme_id) {
        const progId = String(r.programme_id) as RpsnProgrammeId;
        const entry: ActiveStadiumSignageVisual = {
          campaignId: String(r.campaign_id),
          placementId: String(r.placement_id),
          brandName: String(r.brand_name),
          tagline: String(r.tagline ?? ''),
          headlineText: String(r.headline_text ?? r.brand_name),
          accentHex: String(r.accent_hex ?? '#38BDF8'),
          stadiumPlacement: 'programme_title',
          assetUrl,
          programmeId: progId,
        };
        programmeSponsors[progId] = entry;
      }
    }

    return {
      generatedAt: new Date().toISOString(),
      athleteSponsors,
      factionSponsors,
      fanWallBanners,
      stadiumSignage,
      programmeSponsors,
      adoptedSupporters: this.listAdoptedSupporters(true),
    };
  }

  // ==================== EXPOSURE ANALYTICS & REPORTS ====================

  public recordExposureEvent(input: RecordExposureInput): boolean {
    // Only record against existing campaigns
    const exists = this.db
      .prepare('SELECT id FROM campaigns WHERE id = ?')
      .get(input.campaignId) as { id: string } | undefined;
    if (!exists) return false;

    const val = Number.isFinite(input.valueNum) && input.valueNum >= 0 ? input.valueNum : 1;
    this.db
      .prepare(
        `INSERT INTO exposure_events (
          id, campaign_id, placement_id, fixture_id, season,
          event_type, confirmation, value_num, camera_shot, programme_id, recorded_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        `exp_${crypto.randomUUID()}`,
        input.campaignId,
        input.placementId ?? null,
        sanitizeText(input.fixtureId, 64, 'unknown'),
        Math.max(1, Number(input.season) || 1),
        input.eventType,
        input.confirmation,
        val,
        input.cameraShot ? sanitizeText(input.cameraShot, 48) : null,
        input.programmeId ?? null,
        new Date().toISOString(),
      );
    return true;
  }

  public getExposureSummary(campaignId: string): ExposureSummary {
    const emptyBucket = () => ({
      fixturesDisplayed: 0,
      visibilityDurationSec: 0,
      cameraCloseupExposures: 0,
      bannerAppearances: 0,
      jumbotronAppearances: 0,
      programmeAcknowledgements: 0,
    });
    const scheduled = emptyBucket();
    const confirmedRendered = emptyBucket();

    const rows = this.db
      .prepare(
        `SELECT confirmation, event_type, SUM(value_num) as total_val
         FROM exposure_events
         WHERE campaign_id = ?
         GROUP BY confirmation, event_type`,
      )
      .all(campaignId) as Array<{
      confirmation: ExposureConfirmation;
      event_type: ExposureEventType;
      total_val: number;
    }>;

    for (const r of rows) {
      const target = r.confirmation === 'scheduled' ? scheduled : confirmedRendered;
      const val = Number(r.total_val ?? 0);
      if (r.event_type === 'fixtures_displayed') target.fixturesDisplayed += Math.round(val);
      else if (r.event_type === 'visibility_duration_sec')
        target.visibilityDurationSec += Math.round(val * 10) / 10;
      else if (r.event_type === 'camera_closeup_exposure')
        target.cameraCloseupExposures += Math.round(val);
      else if (r.event_type === 'banner_appearance') target.bannerAppearances += Math.round(val);
      else if (r.event_type === 'jumbotron_appearance')
        target.jumbotronAppearances += Math.round(val);
      else if (r.event_type === 'programme_acknowledgement')
        target.programmeAcknowledgements += Math.round(val);
    }

    const distinctRow = this.db
      .prepare(
        `SELECT COUNT(DISTINCT fixture_id) as cnt, MAX(recorded_at) as last_at
         FROM exposure_events
         WHERE campaign_id = ? AND confirmation = 'confirmed_rendered'`,
      )
      .get(campaignId) as { cnt: number; last_at: string | null };

    return {
      campaignId,
      scheduled,
      confirmedRendered,
      distinctFixturesConfirmed: Number(distinctRow?.cnt ?? 0),
      lastRecordedAt: distinctRow?.last_at ?? null,
    };
  }

  public buildCampaignReport(campaignId: string): SponsorCampaignReport | null {
    const campaign = this.getCampaign(campaignId);
    if (!campaign) return null;
    const exposure = this.getExposureSummary(campaignId);
    return {
      generatedAt: new Date().toISOString(),
      campaign,
      exposure,
      disclaimer:
        'Verifiable RPSN broadcast telemetry only. Metrics strictly distinguish scheduled placements from confirmed rendered on-screen events and never estimate or fabricate audience viewer counts or impressions.',
    };
  }

  // ==================== AUDIT LOGS ====================

  public writeAuditLog(
    actor: string,
    action: string,
    targetType: string,
    targetId: string,
    summary: string,
    metadata: Record<string, unknown> = {},
  ): void {
    this.db
      .prepare(
        `INSERT INTO audit_logs (id, actor, action, target_type, target_id, summary, metadata_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        `aud_${crypto.randomUUID()}`,
        sanitizeText(actor, 100, 'system'),
        sanitizeText(action, 64),
        sanitizeText(targetType, 48),
        sanitizeText(targetId, 80),
        sanitizeText(summary, 280),
        JSON.stringify(metadata),
        new Date().toISOString(),
      );
  }

  public listAuditLogs(limit = 80): AuditLogRecord[] {
    const safeLimit = Math.min(250, Math.max(1, limit));
    const rows = this.db
      .prepare('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT ?')
      .all(safeLimit) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      actor: String(r.actor),
      action: String(r.action),
      targetType: String(r.target_type),
      targetId: String(r.target_id),
      summary: String(r.summary),
      metadataJson: String(r.metadata_json),
      createdAt: String(r.created_at),
    }));
  }

  // ==================== ROW MAPPERS ====================

  private mapPackage(r: Record<string, unknown>): SponsorPackage {
    return {
      id: String(r.id),
      slug: String(r.slug),
      name: String(r.name),
      category: String(r.category) as PlacementCategory,
      description: String(r.description),
      priceMyr: Number(r.price_myr),
      currency: 'MYR',
      durationType: String(r.duration_type) as SponsorPackage['durationType'],
      durationValue: Number(r.duration_value),
      exclusive: Number(r.exclusive) === 1,
      defaultBannerType: r.default_banner_type ? (String(r.default_banner_type) as FanWallBannerType) : null,
      defaultStadiumPlacement: r.default_stadium_placement
        ? (String(r.default_stadium_placement) as StadiumPlacementType)
        : null,
      defaultJerseySlot: r.default_jersey_slot ? (String(r.default_jersey_slot) as JerseySlot) : null,
      active: Number(r.active) === 1,
      sortOrder: Number(r.sort_order),
      updatedAt: String(r.updated_at),
    };
  }

  private mapAsset(r: Record<string, unknown>): CommercialAsset {
    const pubFile = r.public_filename ? String(r.public_filename) : null;
    return {
      id: String(r.id),
      ownerName: String(r.owner_name),
      ownerEmail: String(r.owner_email),
      originalFilename: String(r.original_filename),
      mimeType: String(r.mime_type),
      byteSize: Number(r.byte_size),
      width: Number(r.width),
      height: Number(r.height),
      hasAlpha: Number(r.has_alpha) === 1,
      sha256: String(r.sha256),
      storageKind: String(r.storage_kind) as CommercialAsset['storageKind'],
      publicUrl:
        r.storage_kind === 'public_approved' && pubFile ? `/assets/fanzone/${pubFile}` : null,
      moderationState: String(r.moderation_state) as ModerationState,
      rejectionReason: r.rejection_reason ? String(r.rejection_reason) : null,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  private mapPayment(r: Record<string, unknown>): PaymentRecord {
    return {
      id: String(r.id),
      campaignId: String(r.campaign_id),
      provider: String(r.provider) as PaymentRecord['provider'],
      mode: String(r.mode) as PaymentRecord['mode'],
      status: String(r.status) as PaymentStatus,
      amountMyr: Number(r.amount_myr),
      currency: 'MYR',
      providerSessionId: String(r.provider_session_id),
      providerReceiptRef: r.provider_receipt_ref ? String(r.provider_receipt_ref) : null,
      createdAt: String(r.created_at),
      confirmedAt: r.confirmed_at ? String(r.confirmed_at) : null,
    };
  }

  private mapAdoptedSupporter(r: Record<string, unknown>): AdoptedSupporterRecord {
    return {
      id: String(r.id),
      basePersistentFanId: r.base_persistent_fan_id ? String(r.base_persistent_fan_id) : null,
      fanId: String(r.fan_id),
      displayName: String(r.display_name),
      faction: String(r.faction) as FactionId,
      favoriteAthleteId: String(r.favorite_athlete_id),
      grandstandSection: String(r.grandstand_section),
      outfitStyle: String(r.outfit_style) as SupporterOutfitStyle,
      avatarAssetId: r.avatar_asset_id ? String(r.avatar_asset_id) : null,
      avatarPublicUrl: r.avatar_public_filename
        ? `/assets/fanzone/${String(r.avatar_public_filename)}`
        : null,
      bannerAssetId: r.banner_asset_id ? String(r.banner_asset_id) : null,
      bannerPublicUrl: r.banner_public_filename
        ? `/assets/fanzone/${String(r.banner_public_filename)}`
        : null,
      bannerCaption: String(r.banner_caption ?? ''),
      fictionalTagline: String(r.fictional_tagline ?? ''),
      attendanceCount: Number(r.attendance_count ?? 1),
      moderationState: String(r.moderation_state) as ModerationState,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  private hydrateCampaign(r: Record<string, unknown>): CampaignRecord {
    const campaignId = String(r.id);
    const placementRow = this.db
      .prepare('SELECT * FROM placements WHERE campaign_id = ?')
      .get(campaignId) as Record<string, unknown> | undefined;
    const paymentRow = this.db
      .prepare('SELECT * FROM payments WHERE campaign_id = ? ORDER BY created_at DESC LIMIT 1')
      .get(campaignId) as Record<string, unknown> | undefined;
    const asset = r.asset_id ? this.getAsset(String(r.asset_id)) : null;

    const placement: PlacementRecord | null = placementRow
      ? {
          id: String(placementRow.id),
          campaignId,
          category: String(placementRow.category) as PlacementCategory,
          exclusive: Number(placementRow.exclusive) === 1,
          slotKey: String(placementRow.slot_key),
          targetAthleteId: placementRow.target_athlete_id
            ? String(placementRow.target_athlete_id)
            : null,
          targetFaction: placementRow.target_faction
            ? (String(placementRow.target_faction) as FactionId)
            : null,
          jerseySlot: placementRow.jersey_slot
            ? (String(placementRow.jersey_slot) as JerseySlot)
            : null,
          bannerType: placementRow.banner_type
            ? (String(placementRow.banner_type) as FanWallBannerType)
            : null,
          stadiumPlacement: placementRow.stadium_placement
            ? (String(placementRow.stadium_placement) as StadiumPlacementType)
            : null,
          programmeId: placementRow.programme_id
            ? (String(placementRow.programme_id) as RpsnProgrammeId)
            : null,
          grandstandSection: placementRow.grandstand_section
            ? String(placementRow.grandstand_section)
            : null,
          startSeason: Number(placementRow.start_season),
          startFixture: Number(placementRow.start_fixture),
          endSeason: Number(placementRow.end_season),
          endFixture: Number(placementRow.end_fixture),
          startsAt: placementRow.starts_at ? String(placementRow.starts_at) : null,
          endsAt: placementRow.ends_at ? String(placementRow.ends_at) : null,
          createdAt: String(placementRow.created_at),
        }
      : null;

    return {
      id: campaignId,
      packageId: String(r.package_id),
      packageName: String(r.package_name ?? ''),
      sponsorId: r.sponsor_id ? String(r.sponsor_id) : null,
      fanId: r.fan_id ? String(r.fan_id) : null,
      brandName: String(r.brand_name),
      tagline: String(r.tagline ?? ''),
      headlineText: String(r.headline_text ?? ''),
      accentHex: String(r.accent_hex ?? '#38BDF8'),
      contactName: String(r.contact_name),
      contactEmail: String(r.contact_email),
      status: String(r.status) as CampaignStatus,
      paymentRequired: Number(r.payment_required) === 1,
      paymentStatus: String(r.payment_status) as PaymentStatus,
      assetId: r.asset_id ? String(r.asset_id) : null,
      asset,
      placement,
      payment: paymentRow ? this.mapPayment(paymentRow) : null,
      moderationNotes: r.moderation_notes ? String(r.moderation_notes) : null,
      approvedBy: r.approved_by ? String(r.approved_by) : null,
      approvedAt: r.approved_at ? String(r.approved_at) : null,
      createdByAdmin: Number(r.created_by_admin) === 1,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }
}

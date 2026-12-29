import type { FactionId, RpsnProgrammeId } from '../types/league.ts';

export type CampaignStatus =
  | 'DRAFT'
  | 'SUBMITTED'
  | 'UNDER_REVIEW'
  | 'APPROVED'
  | 'SCHEDULED'
  | 'ACTIVE'
  | 'COMPLETED'
  | 'REJECTED'
  | 'SUSPENDED'
  | 'CANCELLED';

export type PaymentStatus =
  | 'PENDING'
  | 'PAID_SANDBOX'
  | 'REFUNDED'
  | 'FAILED'
  | 'WAIVED_ADMIN';

export type JerseySlot =
  | 'jersey_front'
  | 'jersey_back'
  | 'left_sleeve'
  | 'right_sleeve'
  | 'shorts';

export type FanWallBannerType =
  | 'handheld_placard'
  | 'supporter_flag'
  | 'stadium_railing_banner'
  | 'large_grandstand_banner'
  | 'jumbotron_shoutout';

export type StadiumPlacementType =
  | 'pitchside_led'
  | 'grandstand_signage'
  | 'jumbotron_intermission'
  | 'booth_backdrop'
  | 'lower_third'
  | 'programme_title';

export type PlacementCategory =
  | 'athlete_jersey'
  | 'faction_jersey'
  | 'fan_wall'
  | 'stadium_signage'
  | 'broadcast_programme';

export type SupporterOutfitStyle =
  | 'faction_jersey'
  | 'tesseract_hoodie'
  | 'vintage_scarf'
  | 'neon_tracksuit'
  | 'vip_blazer';

export type ExposureEventType =
  | 'fixtures_displayed'
  | 'visibility_duration_sec'
  | 'camera_closeup_exposure'
  | 'banner_appearance'
  | 'jumbotron_appearance'
  | 'programme_acknowledgement';

export type ExposureConfirmation = 'scheduled' | 'confirmed_rendered';

export type ModerationState = 'PENDING' | 'APPROVED' | 'REJECTED' | 'REMOVED';

export const JERSEY_SLOTS: readonly {
  id: JerseySlot;
  label: string;
  shortLabel: string;
  aspectHint: string;
}[] = [
  { id: 'jersey_front', label: 'Front of Jersey', shortLabel: 'Front', aspectHint: '2:1 horizontal crest/wordmark' },
  { id: 'jersey_back', label: 'Back of Jersey (Below Number)', shortLabel: 'Back', aspectHint: '2.4:1 wide wordmark below squad number' },
  { id: 'left_sleeve', label: 'Left Sleeve', shortLabel: 'L. Sleeve', aspectHint: '1:1 or 4:3 compact emblem' },
  { id: 'right_sleeve', label: 'Right Sleeve', shortLabel: 'R. Sleeve', aspectHint: '1:1 or 4:3 compact emblem' },
  { id: 'shorts', label: 'Shorts', shortLabel: 'Shorts', aspectHint: '2:1 compact thigh mark' },
] as const;

export const FAN_WALL_BANNER_TYPES: readonly {
  id: FanWallBannerType;
  label: string;
  description: string;
  aspectHint: string;
}[] = [
  {
    id: 'handheld_placard',
    label: 'Handheld Fan Placard',
    description: 'Raised by seated supporters during rallies, goals, and Fan Cam sweeps.',
    aspectHint: '4:3 poster sign',
  },
  {
    id: 'supporter_flag',
    label: 'Supporter Flag',
    description: 'Mounted on a curved grandstand pole with gentle stadium breeze wave motion.',
    aspectHint: '3:2 pennant or flag',
  },
  {
    id: 'stadium_railing_banner',
    label: 'Stadium Railing Banner',
    description: 'Flush-mounted along The Tesseract lower tier glass concourse railing.',
    aspectHint: '4:1 horizontal rail banner',
  },
  {
    id: 'large_grandstand_banner',
    label: 'Large Grandstand Banner',
    description: 'Monumental upper-gallery fascia banner visible across wide broadcast shots.',
    aspectHint: '3:1 wide gallery banner',
  },
  {
    id: 'jumbotron_shoutout',
    label: 'Jumbotron Shoutout',
    description: 'Scheduled full-face appearance on the suspended Hypercube Jumbotron between matches.',
    aspectHint: '16:9 broadcast graphic',
  },
] as const;

export const STADIUM_PLACEMENT_TYPES: readonly {
  id: StadiumPlacementType;
  label: string;
  description: string;
}[] = [
  {
    id: 'pitchside_led',
    label: 'Pitchside LED Ribbon Board',
    description: 'Rotating hexagonal perimeter LED ribbon wrapping the competitive pitch.',
  },
  {
    id: 'grandstand_signage',
    label: 'Grandstand Fascia Signage',
    description: 'Illuminated architectural signage integrated into The Tesseract tier walls.',
  },
  {
    id: 'jumbotron_intermission',
    label: 'Jumbotron Intermission Slate',
    description: 'Full-screen commercial card displayed between fixtures on the Hypercube Jumbotron.',
  },
  {
    id: 'booth_backdrop',
    label: 'Broadcast Booth & Interview Backdrop',
    description: 'Step-and-repeat branding behind the commentary desk and Mike Check stand interviews.',
  },
  {
    id: 'lower_third',
    label: 'Broadcast Lower-Third Bug',
    description: 'Clean corner lockup inside live RPSN broadcast lower-third graphics.',
  },
  {
    id: 'programme_title',
    label: 'RPSN Programme Title Sponsorship',
    description: 'Official programme lockup ("Presented by", "Brought to you by", "Supported by") with segment transition callouts.',
  },
] as const;

export const SUPPORTER_OUTFIT_STYLES: readonly {
  id: SupporterOutfitStyle;
  label: string;
  accentNote: string;
}[] = [
  { id: 'faction_jersey', label: 'Official Faction Jersey', accentNote: 'Primary faction match kit' },
  { id: 'tesseract_hoodie', label: 'Tesseract Hypercube Hoodie', accentNote: 'Dark architectural fleece' },
  { id: 'vintage_scarf', label: 'Eternal League Scarf & Coat', accentNote: 'Classic terrace matchday look' },
  { id: 'neon_tracksuit', label: 'Arena Perimeter Tracksuit', accentNote: 'High-contrast broadcast trim' },
  { id: 'vip_blazer', label: 'Gallery Suite Blazer', accentNote: 'Upper-deck hospitality attire' },
] as const;

export const GRANDSTAND_SECTIONS: readonly string[] = [
  'North Gate · Section 101 (Rock Terrace)',
  'East Arch · Section 104 (Paper Gallery)',
  'South Spire · Section 107 (Scissors Curve)',
  'West Concourse · Section 110 (Neutral Deck)',
  'Upper Hypercube · Section 201 (Skyline Tier)',
  'Broadcast Row · Section 204 (Booth Side)',
] as const;

export const PROGRAMME_SPONSOR_PREPOSITIONS: Record<RpsnProgrammeId, string> = {
  matchday: 'Presented by',
  the_final_cut: 'Brought to you by',
  from_the_stands: 'Supported by',
  sportscenter: 'Powered by',
  legends: 'In association with',
};

export interface SponsorPackage {
  id: string;
  slug: string;
  name: string;
  category: PlacementCategory;
  description: string;
  priceMyr: number;
  currency: 'MYR';
  durationType: 'matches' | 'season' | 'broadcast_appearances';
  durationValue: number;
  exclusive: boolean;
  defaultBannerType: FanWallBannerType | null;
  defaultStadiumPlacement: StadiumPlacementType | null;
  defaultJerseySlot: JerseySlot | null;
  active: boolean;
  sortOrder: number;
  updatedAt: string;
}

export interface CommercialAsset {
  id: string;
  ownerName: string;
  ownerEmail: string;
  originalFilename: string;
  mimeType: string;
  byteSize: number;
  width: number;
  height: number;
  hasAlpha: boolean;
  sha256: string;
  storageKind: 'private_pending' | 'public_approved';
  publicUrl: string | null;
  moderationState: ModerationState;
  rejectionReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PlacementRecord {
  id: string;
  campaignId: string;
  category: PlacementCategory;
  exclusive: boolean;
  slotKey: string;
  targetAthleteId: string | null;
  targetFaction: FactionId | null;
  jerseySlot: JerseySlot | null;
  bannerType: FanWallBannerType | null;
  stadiumPlacement: StadiumPlacementType | null;
  programmeId: RpsnProgrammeId | null;
  grandstandSection: string | null;
  startSeason: number;
  startFixture: number;
  endSeason: number;
  endFixture: number;
  startsAt: string | null;
  endsAt: string | null;
  createdAt: string;
}

export interface PaymentRecord {
  id: string;
  campaignId: string;
  provider: 'sandbox' | 'stripe';
  mode: 'sandbox' | 'live';
  status: PaymentStatus;
  amountMyr: number;
  currency: 'MYR';
  providerSessionId: string;
  providerReceiptRef: string | null;
  createdAt: string;
  confirmedAt: string | null;
}

export interface CampaignRecord {
  id: string;
  packageId: string;
  packageName: string;
  sponsorId: string | null;
  fanId: string | null;
  brandName: string;
  tagline: string;
  headlineText: string;
  accentHex: string;
  contactName: string;
  contactEmail: string;
  status: CampaignStatus;
  paymentRequired: boolean;
  paymentStatus: PaymentStatus;
  assetId: string | null;
  asset: CommercialAsset | null;
  placement: PlacementRecord | null;
  payment: PaymentRecord | null;
  moderationNotes: string | null;
  approvedBy: string | null;
  approvedAt: string | null;
  createdByAdmin: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AdoptedSupporterRecord {
  id: string;
  basePersistentFanId: string | null;
  fanId: string;
  displayName: string;
  faction: FactionId;
  favoriteAthleteId: string;
  grandstandSection: string;
  outfitStyle: SupporterOutfitStyle;
  avatarAssetId: string | null;
  avatarPublicUrl: string | null;
  bannerAssetId: string | null;
  bannerPublicUrl: string | null;
  bannerCaption: string;
  fictionalTagline: string;
  attendanceCount: number;
  moderationState: ModerationState;
  createdAt: string;
  updatedAt: string;
}

export interface ExposureEventRecord {
  id: string;
  campaignId: string;
  placementId: string | null;
  fixtureId: string;
  season: number;
  eventType: ExposureEventType;
  confirmation: ExposureConfirmation;
  valueNum: number;
  cameraShot: string | null;
  programmeId: RpsnProgrammeId | null;
  recordedAt: string;
}

export interface ExposureSummary {
  campaignId: string;
  scheduled: {
    fixturesDisplayed: number;
    visibilityDurationSec: number;
    cameraCloseupExposures: number;
    bannerAppearances: number;
    jumbotronAppearances: number;
    programmeAcknowledgements: number;
  };
  confirmedRendered: {
    fixturesDisplayed: number;
    visibilityDurationSec: number;
    cameraCloseupExposures: number;
    bannerAppearances: number;
    jumbotronAppearances: number;
    programmeAcknowledgements: number;
  };
  distinctFixturesConfirmed: number;
  lastRecordedAt: string | null;
}

export interface SponsorCampaignReport {
  generatedAt: string;
  campaign: CampaignRecord;
  exposure: ExposureSummary;
  disclaimer: string;
}

export interface AuditLogRecord {
  id: string;
  actor: string;
  action: string;
  targetType: string;
  targetId: string;
  summary: string;
  metadataJson: string;
  createdAt: string;
}

export interface ActiveJerseySponsorVisual {
  campaignId: string;
  placementId: string;
  brandName: string;
  tagline: string;
  accentHex: string;
  slot: JerseySlot;
  assetUrl: string;
  targetAthleteId: string | null;
  targetFaction: FactionId | null;
}

export interface ActiveFanWallBannerVisual {
  campaignId: string;
  placementId: string;
  brandName: string;
  headlineText: string;
  accentHex: string;
  bannerType: FanWallBannerType;
  assetUrl: string;
  grandstandSection: string | null;
  targetFaction: FactionId | null;
}

export interface ActiveStadiumSignageVisual {
  campaignId: string;
  placementId: string;
  brandName: string;
  tagline: string;
  headlineText: string;
  accentHex: string;
  stadiumPlacement: StadiumPlacementType;
  assetUrl: string;
  programmeId: RpsnProgrammeId | null;
}

export interface ActiveBroadcastCommercialFeed {
  generatedAt: string;
  athleteSponsors: ActiveJerseySponsorVisual[];
  factionSponsors: ActiveJerseySponsorVisual[];
  fanWallBanners: ActiveFanWallBannerVisual[];
  stadiumSignage: ActiveStadiumSignageVisual[];
  programmeSponsors: Partial<Record<RpsnProgrammeId, ActiveStadiumSignageVisual>>;
  adoptedSupporters: AdoptedSupporterRecord[];
}

export interface SlotAvailabilityItem {
  slotKey: string;
  available: boolean;
  reservedByBrand: string | null;
  campaignStatus: CampaignStatus | null;
  startSeason: number | null;
  endSeason: number | null;
}

export interface CommercialAdminAuthStatus {
  authenticated: boolean;
  productionMode: boolean;
  passcodeConfigured: boolean;
  bootstrapAvailable: boolean;
  actor: string | null;
  message: string;
}

export function isFanZoneRoute(
  loc: { pathname: string; search: string } = typeof window !== 'undefined'
    ? window.location
    : { pathname: '/', search: '' },
): boolean {
  const path = loc.pathname.replace(/\/+$/, '') || '/';
  if (path === '/fanzone' || path.startsWith('/fanzone/')) return true;
  const params = new URLSearchParams(loc.search);
  return params.get('fanzone') === '1' || params.get('view') === 'fanzone';
}

export function isCommercialAdminRoute(
  loc: { pathname: string; search: string } = typeof window !== 'undefined'
    ? window.location
    : { pathname: '/', search: '' },
): boolean {
  const path = loc.pathname.replace(/\/+$/, '') || '/';
  if (path === '/commercial-admin' || path.startsWith('/commercial-admin/')) return true;
  const params = new URLSearchParams(loc.search);
  return params.get('commercial-admin') === '1' || params.get('view') === 'commercial-admin';
}

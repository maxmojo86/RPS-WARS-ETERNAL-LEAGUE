import { useCallback, useEffect, useMemo, useState, type ChangeEvent } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  BarChart3,
  CheckCircle2,
  ClipboardList,
  Download,
  Eye,
  Lock,
  LogOut,
  Package,
  Plus,
  RefreshCw,
  ShieldAlert,
  Users,
  XCircle,
} from 'lucide-react';
import type { FactionId, RpsnProgrammeId } from '../types/league';
import {
  FAN_WALL_BANNER_TYPES,
  GRANDSTAND_SECTIONS,
  JERSEY_SLOTS,
  STADIUM_PLACEMENT_TYPES,
  type AdoptedSupporterRecord,
  type AuditLogRecord,
  type CampaignRecord,
  type CampaignStatus,
  type CommercialAdminAuthStatus,
  type ExposureSummary,
  type FanWallBannerType,
  type JerseySlot,
  type ModerationState,
  type SponsorPackage,
  type StadiumPlacementType,
} from '../shared/fanzoneTypes';
import { createInitialAthletes, FACTION_LIST, FACTIONS } from '../engine/simulation/leagueData';
import { JerseyPreview3D } from './JerseyPreview3D';
import { FanWallPreview3D } from './FanWallPreview3D';

type AdminTab = 'campaigns' | 'create' | 'packages' | 'supporters' | 'reports' | 'audit';

interface CommercialAdminAppProps {
  onReturnToBroadcast: () => void;
  onOpenFanZone: () => void;
}

const STATUS_BADGE_CLASSES: Record<CampaignStatus, string> = {
  DRAFT: 'bg-slate-800 text-slate-300',
  SUBMITTED: 'bg-amber-500/20 text-amber-300 border border-amber-500/50',
  UNDER_REVIEW: 'bg-sky-500/20 text-sky-300 border border-sky-500/50',
  APPROVED: 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/50',
  SCHEDULED: 'bg-indigo-500/20 text-indigo-300 border border-indigo-500/50',
  ACTIVE: 'bg-emerald-500 text-slate-950 font-black',
  COMPLETED: 'bg-slate-700 text-slate-200',
  REJECTED: 'bg-rose-500/20 text-rose-300 border border-rose-500/50',
  SUSPENDED: 'bg-rose-600 text-white font-bold',
  CANCELLED: 'bg-slate-800 text-slate-400',
};

export default function CommercialAdminApp({
  onReturnToBroadcast,
  onOpenFanZone,
}: CommercialAdminAppProps) {
  // Bearer token kept strictly in React memory — NEVER localStorage
  const [token, setToken] = useState<string | null>(null);
  const [authStatus, setAuthStatus] = useState<CommercialAdminAuthStatus | null>(null);
  const [passcode, setPasscode] = useState('');
  const [actorName, setActorName] = useState('commercial-operator');
  const [authError, setAuthError] = useState<string | null>(null);
  const [authBusy, setAuthBusy] = useState(false);

  // Dashboard state
  const [tab, setTab] = useState<AdminTab>('campaigns');
  const [statusFilter, setStatusFilter] = useState<CampaignStatus | 'ALL'>('ALL');
  const [campaigns, setCampaigns] = useState<CampaignRecord[]>([]);
  const [packages, setPackages] = useState<SponsorPackage[]>([]);
  const [supporters, setSupporters] = useState<AdoptedSupporterRecord[]>([]);
  const [exposures, setExposures] = useState<Record<string, ExposureSummary>>({});
  const [auditLogs, setAuditLogs] = useState<AuditLogRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [bannerNotice, setBannerNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Selected campaign for authenticated preview & 3D inspection
  const [inspectCampaign, setInspectCampaign] = useState<CampaignRecord | null>(null);
  const [privatePreviewUrl, setPrivatePreviewUrl] = useState<string | null>(null);
  const [moderationNotes, setModerationNotes] = useState('');

  // Manual campaign creator form
  const athletes = useMemo(() => createInitialAthletes(), []);
  const [manualPkgId, setManualPkgId] = useState('pkg_individual_athlete_sponsor');
  const [manualBrand, setManualBrand] = useState('');
  const [manualTagline, setManualTagline] = useState('');
  const [manualHeadline, setManualHeadline] = useState('');
  const [manualAccent, setManualAccent] = useState('#38BDF8');
  const [manualAthleteId, setManualAthleteId] = useState('rock_0');
  const [manualFaction, setManualFaction] = useState<FactionId>('rock');
  const [manualJerseySlot, setManualJerseySlot] = useState<JerseySlot>('jersey_front');
  const [manualBannerType, setManualBannerType] = useState<FanWallBannerType>('stadium_railing_banner');
  const [manualStadiumPlace, setManualStadiumPlace] = useState<StadiumPlacementType>('pitchside_led');
  const [manualProgId, setManualProgId] = useState<RpsnProgrammeId>('matchday');
  const [manualSection, setManualSection] = useState<string>(GRANDSTAND_SECTIONS[0]);
  const [manualAssetId, setManualAssetId] = useState<string | null>(null);
  const [manualAutoActivate, setManualAutoActivate] = useState(true);

  const authHeaders = useCallback(
    (extra: Record<string, string> = {}): Record<string, string> => ({
      ...extra,
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    }),
    [token],
  );

  // Check initial auth status
  useEffect(() => {
    fetch('/api/commercial-admin/auth/status', { headers: authHeaders() })
      .then((r) => r.json())
      .then((d) => setAuthStatus(d))
      .catch(() => {
        setAuthError('Unable to reach Commercial Manager backend.');
      });
  }, [authHeaders]);

  const loadOverview = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/commercial-admin/overview', {
        headers: authHeaders(),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error?.message || 'Failed to load overview.');
      setCampaigns(data.campaigns ?? []);
      setPackages(data.packages ?? []);
      setSupporters(data.supporters ?? []);
      setExposures(data.exposures ?? {});
      setAuditLogs(data.auditLogs ?? []);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to refresh dashboard.');
    } finally {
      setLoading(false);
    }
  }, [token, authHeaders]);

  useEffect(() => {
    if (token) loadOverview();
  }, [token, loadOverview]);

  // Fetch private pending artwork securely via Bearer token when inspecting a campaign
  useEffect(() => {
    let revokedUrl: string | null = null;
    setPrivatePreviewUrl(null);
    if (!inspectCampaign?.asset || !token) return;

    if (inspectCampaign.asset.publicUrl) {
      setPrivatePreviewUrl(inspectCampaign.asset.publicUrl);
      return;
    }

    let cancelled = false;
    fetch(`/api/commercial-admin/assets/${inspectCampaign.asset.id}/preview`, {
      headers: authHeaders(),
    })
      .then((res) => {
        if (!res.ok) throw new Error('Unable to load private preview');
        return res.blob();
      })
      .then((blob) => {
        if (cancelled) return;
        const url = URL.createObjectURL(blob);
        revokedUrl = url;
        setPrivatePreviewUrl(url);
      })
      .catch(() => {
        // leave null
      });

    return () => {
      cancelled = true;
      if (revokedUrl) URL.revokeObjectURL(revokedUrl);
    };
  }, [inspectCampaign, token, authHeaders]);

  const handlePasscodeLogin = async () => {
    setAuthBusy(true);
    setAuthError(null);
    try {
      const res = await fetch('/api/commercial-admin/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode, actor: actorName }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error?.message || 'Authentication failed.');
      setToken(data.token);
      setPasscode('');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Login failed.');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleBootstrapLogin = async () => {
    setAuthBusy(true);
    setAuthError(null);
    try {
      const res = await fetch('/api/commercial-admin/auth/bootstrap', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ actor: actorName }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error?.message || 'Bootstrap unavailable.');
      setToken(data.token);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Bootstrap failed.');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleLogout = async () => {
    if (token) {
      await fetch('/api/commercial-admin/auth/logout', {
        method: 'POST',
        headers: authHeaders(),
      }).catch(() => {});
    }
    setToken(null);
    setInspectCampaign(null);
  };

  const handleTransition = async (
    campaignId: string,
    nextStatus: CampaignStatus,
    notes?: string,
  ) => {
    setErrorMsg(null);
    setBannerNotice(null);
    try {
      const res = await fetch(`/api/commercial-admin/campaigns/${campaignId}/transition`, {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ nextStatus, notes: notes ?? moderationNotes }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error?.message || 'Status transition failed.');
      setBannerNotice(`Campaign ${data.campaign.brandName} moved to ${data.campaign.status}.`);
      setInspectCampaign(data.campaign);
      setModerationNotes('');
      await loadOverview();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Transition failed.');
    }
  };

  const handleEmergencyRemove = async (campaignId: string) => {
    setErrorMsg(null);
    setBannerNotice(null);
    try {
      const res = await fetch(`/api/commercial-admin/campaigns/${campaignId}/emergency-remove`, {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          reason: moderationNotes.trim() || 'Emergency broadcast removal by Commercial Manager',
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error?.message || 'Emergency removal failed.');
      setBannerNotice(
        `Emergency removal complete: ${data.campaign.brandName} suspended and public artwork revoked.`,
      );
      setInspectCampaign(data.campaign);
      setModerationNotes('');
      await loadOverview();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Emergency removal failed.');
    }
  };

  const handleModerateSupporter = async (supporterId: string, state: ModerationState) => {
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/commercial-admin/supporters/${supporterId}/moderate`, {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ state }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error?.message || 'Supporter moderation failed.');
      setBannerNotice(`Supporter ${data.supporter.displayName} updated to ${state}.`);
      await loadOverview();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Supporter update failed.');
    }
  };

  const handleUpdatePackage = async (pkg: SponsorPackage, patch: Partial<SponsorPackage>) => {
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/commercial-admin/packages/${pkg.id}`, {
        method: 'PATCH',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(patch),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error?.message || 'Package update failed.');
      setBannerNotice(`Updated package ${data.package.name} (RM ${data.package.priceMyr}).`);
      await loadOverview();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Package update failed.');
    }
  };

  const handleAdminUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorMsg(null);
    try {
      const fd = new FormData();
      fd.append('image', file);
      fd.append('ownerName', manualBrand || actorName);
      const res = await fetch('/api/commercial-admin/assets/upload', {
        method: 'POST',
        headers: authHeaders(),
        body: fd,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error?.message || 'Admin upload failed.');
      setManualAssetId(data.asset.id);
      setBannerNotice(`Uploaded asset ${data.asset.originalFilename} (${data.asset.width}×${data.asset.height}).`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Upload failed.');
    }
  };

  const handleCreateManualCampaign = async () => {
    const pkg = packages.find((p) => p.id === manualPkgId);
    if (!pkg || !manualBrand.trim()) {
      setErrorMsg('Select a package and enter a brand name.');
      return;
    }
    setErrorMsg(null);
    try {
      const payload: Record<string, unknown> = {
        packageId: pkg.id,
        brandName: manualBrand.trim(),
        tagline: manualTagline.trim(),
        headlineText: (manualHeadline.trim() || manualBrand.trim()).toUpperCase(),
        accentHex: manualAccent,
        assetId: manualAssetId,
        waivePayment: true,
        autoApproveAndActivate: manualAutoActivate,
      };
      if (pkg.category === 'athlete_jersey') {
        const ath = athletes.find((a) => a.id === manualAthleteId);
        payload.targetAthleteId = manualAthleteId;
        payload.targetFaction = ath?.faction ?? 'rock';
        payload.jerseySlot = manualJerseySlot;
      } else if (pkg.category === 'faction_jersey') {
        payload.targetFaction = manualFaction;
        payload.jerseySlot = manualJerseySlot;
      } else if (pkg.category === 'fan_wall') {
        payload.bannerType = manualBannerType;
        payload.grandstandSection = manualSection;
        payload.targetFaction = manualFaction;
      } else if (pkg.category === 'stadium_signage') {
        payload.stadiumPlacement = manualStadiumPlace;
      } else if (pkg.category === 'broadcast_programme') {
        payload.stadiumPlacement = 'programme_title';
        payload.programmeId = manualProgId;
      }

      const res = await fetch('/api/commercial-admin/campaigns', {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error?.message || 'Could not create campaign.');
      setBannerNotice(`Created campaign ${data.campaign.brandName} (${data.campaign.status}).`);
      setManualBrand('');
      setManualTagline('');
      setManualHeadline('');
      setManualAssetId(null);
      setTab('campaigns');
      await loadOverview();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Campaign creation failed.');
    }
  };

  const handleDownloadReport = async (campaignId: string, brand: string) => {
    try {
      const res = await fetch(`/api/commercial-admin/reports/${campaignId}`, {
        headers: authHeaders(),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error?.message || 'Report unavailable.');
      const blob = new Blob([JSON.stringify(data.report, null, 2)], {
        type: 'application/json',
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `rpsn-sponsor-report-${brand.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.json`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Download failed.');
    }
  };

  const filteredCampaigns = useMemo(
    () =>
      statusFilter === 'ALL'
        ? campaigns
        : campaigns.filter((c) => c.status === statusFilter),
    [campaigns, statusFilter],
  );

  // =========================================================================
  // AUTH GATE
  // =========================================================================
  if (!token) {
    return (
      <div className="min-h-screen bg-[#070b13] text-slate-100 flex items-center justify-center p-4">
        <div className="w-full max-w-md rounded-xl border border-slate-800 bg-[#0b111e] p-6 space-y-5 shadow-2xl">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-lg bg-amber-400/15 border border-amber-400/50 flex items-center justify-center text-amber-300">
              <Lock className="w-5 h-5" />
            </div>
            <div>
              <div className="text-[10px] font-mono uppercase tracking-[0.2em] text-amber-300">
                Private Operator Console
              </div>
              <h1 className="font-display text-xl font-black text-white">
                RPSN COMMERCIAL MANAGER
              </h1>
            </div>
          </div>

          <p className="text-xs text-slate-400">
            Dedicated commercial moderation, inventory pricing, and verifiable sponsor exposure
            reporting — logically and cryptographically separate from Character Lab.
          </p>

          {authError && (
            <div className="rounded-md border border-rose-500/60 bg-rose-950/40 px-3 py-2 text-xs text-rose-200">
              {authError}
            </div>
          )}

          <div className="space-y-3">
            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1">
                Operator Name
              </label>
              <input
                type="text"
                value={actorName}
                onChange={(e) => setActorName(e.target.value)}
                className="w-full rounded-md bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1">
                Commercial Manager Passcode
              </label>
              <input
                type="password"
                value={passcode}
                onChange={(e) => setPasscode(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handlePasscodeLogin();
                }}
                placeholder="COMMERCIAL_ADMIN_PASSCODE"
                className="w-full rounded-md bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white"
              />
            </div>

            <button
              type="button"
              disabled={authBusy || !passcode}
              onClick={handlePasscodeLogin}
              className="w-full py-2.5 rounded-md bg-amber-400 text-slate-950 text-xs font-extrabold hover:bg-amber-300 disabled:opacity-50 cursor-pointer"
            >
              {authBusy ? 'Signing In...' : 'Sign In with Passcode'}
            </button>

            {authStatus?.bootstrapAvailable && (
              <button
                type="button"
                disabled={authBusy}
                onClick={handleBootstrapLogin}
                className="w-full py-2.5 rounded-md bg-slate-800 border border-slate-700 text-sky-300 text-xs font-bold hover:bg-slate-700 cursor-pointer"
              >
                Local Development Session Bootstrap
              </button>
            )}
          </div>

          <div className="pt-3 border-t border-slate-800 flex items-center justify-between text-xs">
            <button
              type="button"
              onClick={onReturnToBroadcast}
              className="text-slate-400 hover:text-white cursor-pointer"
            >
              ← Live Broadcast
            </button>
            <button
              type="button"
              onClick={onOpenFanZone}
              className="text-sky-400 hover:text-sky-300 cursor-pointer"
            >
              Public FanZone →
            </button>
          </div>
        </div>
      </div>
    );
  }

  // =========================================================================
  // AUTHENTICATED COMMERCIAL MANAGER DASHBOARD
  // =========================================================================
  const selectedManualPkg = packages.find((p) => p.id === manualPkgId) ?? packages[0];

  return (
    <div className="min-h-screen bg-[#070b13] text-slate-100">
      <header className="sticky top-0 z-30 border-b border-slate-800 bg-[#080d18]/95 backdrop-blur-md">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="text-[10px] font-mono uppercase tracking-[0.2em] text-amber-300">
              Private Authenticated Console · RPSN Commercial Operations
            </div>
            <h1 className="font-display text-xl font-black text-white">
              RPSN COMMERCIAL MANAGER
            </h1>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={loadOverview}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-slate-900 border border-slate-700 text-xs text-slate-200 hover:text-white cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
            <button
              type="button"
              onClick={onOpenFanZone}
              className="px-3 py-1.5 rounded-md bg-slate-900 border border-slate-700 text-xs text-sky-300 hover:text-white cursor-pointer"
            >
              FanZone Portal
            </button>
            <button
              type="button"
              onClick={onReturnToBroadcast}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-sky-500 text-slate-950 text-xs font-bold hover:bg-sky-400 cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Broadcast</span>
            </button>
            <button
              type="button"
              onClick={handleLogout}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-rose-950/70 border border-rose-700/60 text-xs text-rose-200 hover:bg-rose-900 cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Sign Out</span>
            </button>
          </div>
        </div>

        <div className="border-t border-slate-800 bg-[#0a101d]">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 flex overflow-x-auto gap-1 py-1.5">
            {(
              [
                { id: 'campaigns', label: 'Moderation & Campaigns', icon: ShieldAlert },
                { id: 'create', label: 'Create Campaign', icon: Plus },
                { id: 'packages', label: 'Packages & Pricing', icon: Package },
                { id: 'supporters', label: 'Supporters', icon: Users },
                { id: 'reports', label: 'Exposure Reports', icon: BarChart3 },
                { id: 'audit', label: 'Audit Log', icon: ClipboardList },
              ] as const
            ).map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setTab(item.id)}
                  className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md text-xs font-bold whitespace-nowrap cursor-pointer ${
                    tab === item.id
                      ? 'bg-amber-400 text-slate-950'
                      : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-5">
        {bannerNotice && (
          <div className="rounded-lg border border-emerald-500/60 bg-emerald-950/30 px-4 py-2.5 text-xs text-emerald-200">
            {bannerNotice}
          </div>
        )}
        {errorMsg && (
          <div className="rounded-lg border border-rose-500/60 bg-rose-950/40 px-4 py-2.5 text-xs text-rose-200">
            {errorMsg}
          </div>
        )}

        {/* TAB 1: MODERATION & CAMPAIGNS */}
        {tab === 'campaigns' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            <div className="lg:col-span-7 rounded-xl border border-slate-800 bg-[#0b111e] overflow-hidden">
              <div className="p-4 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-display text-base font-black text-white">
                  Campaign Pipeline ({filteredCampaigns.length})
                </h2>
                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value as CampaignStatus | 'ALL')}
                  className="rounded bg-slate-950 border border-slate-700 px-2.5 py-1 text-xs text-white"
                >
                  <option value="ALL">All Statuses</option>
                  {(
                    [
                      'SUBMITTED',
                      'UNDER_REVIEW',
                      'APPROVED',
                      'SCHEDULED',
                      'ACTIVE',
                      'SUSPENDED',
                      'REJECTED',
                      'COMPLETED',
                      'DRAFT',
                    ] as const
                  ).map((st) => (
                    <option key={st} value={st}>
                      {st}
                    </option>
                  ))}
                </select>
              </div>

              <div className="divide-y divide-slate-800/70 max-h-[680px] overflow-y-auto">
                {filteredCampaigns.map((camp) => (
                  <button
                    key={camp.id}
                    type="button"
                    onClick={() => setInspectCampaign(camp)}
                    className={`w-full text-left px-4 py-3 flex items-center justify-between gap-3 transition-colors cursor-pointer ${
                      inspectCampaign?.id === camp.id ? 'bg-slate-800/90' : 'hover:bg-slate-900/70'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-bold text-sm text-white truncate">
                          {camp.brandName}
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded text-[10px] font-mono ${STATUS_BADGE_CLASSES[camp.status]}`}
                        >
                          {camp.status}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-400 mt-0.5 font-mono truncate">
                        {camp.packageName} · {camp.placement?.slotKey ?? 'no-slot'} · Pay:{' '}
                        {camp.paymentStatus}
                      </div>
                    </div>
                    <Eye className="w-4 h-4 text-slate-400 shrink-0" />
                  </button>
                ))}
              </div>
            </div>

            {/* Right: Inspector & Moderation Actions */}
            <div className="lg:col-span-5 rounded-xl border border-slate-800 bg-[#0b111e] p-4 space-y-4">
              {!inspectCampaign ? (
                <div className="py-12 text-center text-xs text-slate-400">
                  Select a campaign from the queue to inspect private pending artwork, preview in
                  3D, and execute moderation transitions.
                </div>
              ) : (
                <>
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="text-[10px] font-mono text-slate-400">
                        {inspectCampaign.id}
                      </div>
                      <h3 className="font-display text-lg font-black text-white">
                        {inspectCampaign.brandName}
                      </h3>
                      <div className="text-xs text-slate-300">
                        {inspectCampaign.packageName} · {inspectCampaign.placement?.slotKey}
                      </div>
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded text-[10px] font-mono ${STATUS_BADGE_CLASSES[inspectCampaign.status]}`}
                    >
                      {inspectCampaign.status}
                    </span>
                  </div>

                  {/* Authenticated Artwork Preview */}
                  {privatePreviewUrl ? (
                    <div className="space-y-3">
                      <div className="rounded-lg border border-slate-800 bg-slate-950 p-3 flex items-center justify-center">
                        <img
                          src={privatePreviewUrl}
                          alt={inspectCampaign.brandName}
                          className="max-h-28 object-contain"
                        />
                      </div>
                      {inspectCampaign.placement?.jerseySlot && (
                        <JerseyPreview3D
                          faction={inspectCampaign.placement.targetFaction ?? 'rock'}
                          jerseyNumber={1}
                          athleteName={inspectCampaign.brandName}
                          activeSlot={inspectCampaign.placement.jerseySlot}
                          logoUrl={privatePreviewUrl}
                        />
                      )}
                      {inspectCampaign.placement?.bannerType && (
                        <FanWallPreview3D
                          bannerType={inspectCampaign.placement.bannerType}
                          artworkUrl={privatePreviewUrl}
                          headlineText={inspectCampaign.headlineText}
                          accentHex={inspectCampaign.accentHex}
                        />
                      )}
                    </div>
                  ) : (
                    <div className="rounded-lg border border-slate-800 bg-slate-950 p-4 text-center text-xs text-slate-500">
                      No artwork attached or artwork revoked.
                    </div>
                  )}

                  <div>
                    <label className="block text-[11px] font-semibold text-slate-300 mb-1">
                      Moderation / Audit Note
                    </label>
                    <input
                      type="text"
                      value={moderationNotes}
                      onChange={(e) => setModerationNotes(e.target.value)}
                      placeholder="Optional note or rejection reason..."
                      className="w-full rounded-md bg-slate-950 border border-slate-700 px-3 py-1.5 text-xs text-white"
                    />
                  </div>

                  {/* Lifecycle Action Buttons */}
                  <div className="flex flex-wrap gap-2">
                    {(inspectCampaign.status === 'SUBMITTED' ||
                      inspectCampaign.status === 'REJECTED' ||
                      inspectCampaign.status === 'SUSPENDED') && (
                      <button
                        type="button"
                        onClick={() => handleTransition(inspectCampaign.id, 'UNDER_REVIEW')}
                        className="px-3 py-1.5 rounded bg-sky-500/20 border border-sky-500/60 text-sky-200 text-xs font-bold hover:bg-sky-500/30 cursor-pointer"
                      >
                        Start Review
                      </button>
                    )}
                    {(inspectCampaign.status === 'SUBMITTED' ||
                      inspectCampaign.status === 'UNDER_REVIEW' ||
                      inspectCampaign.status === 'SUSPENDED') && (
                      <button
                        type="button"
                        onClick={() => handleTransition(inspectCampaign.id, 'APPROVED')}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded bg-emerald-500/20 border border-emerald-500/60 text-emerald-200 text-xs font-bold hover:bg-emerald-500/30 cursor-pointer"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>Approve Artwork</span>
                      </button>
                    )}
                    {(inspectCampaign.status === 'APPROVED' ||
                      inspectCampaign.status === 'SCHEDULED' ||
                      inspectCampaign.status === 'SUSPENDED') && (
                      <button
                        type="button"
                        onClick={() => handleTransition(inspectCampaign.id, 'ACTIVE')}
                        className="px-3 py-1.5 rounded bg-emerald-400 text-slate-950 text-xs font-extrabold hover:bg-emerald-300 cursor-pointer"
                      >
                        Activate on Broadcast
                      </button>
                    )}
                    {inspectCampaign.status === 'APPROVED' && (
                      <button
                        type="button"
                        onClick={() => handleTransition(inspectCampaign.id, 'SCHEDULED')}
                        className="px-3 py-1.5 rounded bg-indigo-500/25 border border-indigo-400/60 text-indigo-200 text-xs font-bold cursor-pointer"
                      >
                        Schedule
                      </button>
                    )}
                    {(inspectCampaign.status === 'SUBMITTED' ||
                      inspectCampaign.status === 'UNDER_REVIEW') && (
                      <button
                        type="button"
                        onClick={() => handleTransition(inspectCampaign.id, 'REJECTED')}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded bg-rose-950 border border-rose-600/70 text-rose-200 text-xs font-bold cursor-pointer"
                      >
                        <XCircle className="w-3.5 h-3.5" />
                        <span>Reject</span>
                      </button>
                    )}
                    {inspectCampaign.status === 'ACTIVE' && (
                      <button
                        type="button"
                        onClick={() => handleTransition(inspectCampaign.id, 'COMPLETED')}
                        className="px-3 py-1.5 rounded bg-slate-800 text-slate-200 text-xs font-bold cursor-pointer"
                      >
                        Mark Completed
                      </button>
                    )}
                  </div>

                  {/* Emergency Kill Switch */}
                  <div className="pt-3 border-t border-slate-800 flex items-center justify-between gap-2">
                    <span className="text-[11px] text-slate-400">
                      Immediately pulls artwork off live broadcast &amp; revokes public file:
                    </span>
                    <button
                      type="button"
                      onClick={() => handleEmergencyRemove(inspectCampaign.id)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-rose-600 text-white text-xs font-extrabold hover:bg-rose-500 shrink-0 cursor-pointer"
                    >
                      <AlertTriangle className="w-3.5 h-3.5" />
                      <span>Emergency Remove</span>
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        )}

        {/* TAB 2: CREATE MANUAL CAMPAIGN */}
        {tab === 'create' && (
          <div className="max-w-2xl rounded-xl border border-slate-800 bg-[#0b111e] p-5 space-y-4">
            <h2 className="font-display text-lg font-black text-white">
              Create Direct / Waived Commercial Campaign
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">Package</label>
                <select
                  value={manualPkgId}
                  onChange={(e) => setManualPkgId(e.target.value)}
                  className="w-full rounded bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white"
                >
                  {packages.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} (RM {p.priceMyr})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">
                  Brand / Partner Name *
                </label>
                <input
                  type="text"
                  value={manualBrand}
                  onChange={(e) => setManualBrand(e.target.value)}
                  className="w-full rounded bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">Tagline</label>
                <input
                  type="text"
                  value={manualTagline}
                  onChange={(e) => setManualTagline(e.target.value)}
                  className="w-full rounded bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">
                  Headline Text
                </label>
                <input
                  type="text"
                  value={manualHeadline}
                  onChange={(e) => setManualHeadline(e.target.value)}
                  className="w-full rounded bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white"
                />
              </div>

              {selectedManualPkg?.category === 'athlete_jersey' && (
                <>
                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1">
                      Athlete
                    </label>
                    <select
                      value={manualAthleteId}
                      onChange={(e) => setManualAthleteId(e.target.value)}
                      className="w-full rounded bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white"
                    >
                      {athletes.map((a) => (
                        <option key={a.id} value={a.id}>
                          #{a.number} {a.name} ({FACTIONS[a.faction].name})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1">Slot</label>
                    <select
                      value={manualJerseySlot}
                      onChange={(e) => setManualJerseySlot(e.target.value as JerseySlot)}
                      className="w-full rounded bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white"
                    >
                      {JERSEY_SLOTS.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </>
              )}

              {selectedManualPkg?.category === 'faction_jersey' && (
                <>
                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1">
                      Faction
                    </label>
                    <select
                      value={manualFaction}
                      onChange={(e) => setManualFaction(e.target.value as FactionId)}
                      className="w-full rounded bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white"
                    >
                      {FACTION_LIST.map((f) => (
                        <option key={f} value={f}>
                          {FACTIONS[f].teamName}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1">Slot</label>
                    <select
                      value={manualJerseySlot}
                      onChange={(e) => setManualJerseySlot(e.target.value as JerseySlot)}
                      className="w-full rounded bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white"
                    >
                      {JERSEY_SLOTS.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </>
              )}

              {selectedManualPkg?.category === 'fan_wall' && (
                <>
                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1">
                      Banner Type
                    </label>
                    <select
                      value={manualBannerType}
                      onChange={(e) => setManualBannerType(e.target.value as FanWallBannerType)}
                      className="w-full rounded bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white"
                    >
                      {FAN_WALL_BANNER_TYPES.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1">
                      Section
                    </label>
                    <select
                      value={manualSection}
                      onChange={(e) => setManualSection(e.target.value)}
                      className="w-full rounded bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white"
                    >
                      {GRANDSTAND_SECTIONS.map((s) => (
                        <option key={s} value={s}>
                          {s}
                        </option>
                      ))}
                    </select>
                  </div>
                </>
              )}

              {selectedManualPkg?.category === 'stadium_signage' && (
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">
                    Placement
                  </label>
                  <select
                    value={manualStadiumPlace}
                    onChange={(e) => setManualStadiumPlace(e.target.value as StadiumPlacementType)}
                    className="w-full rounded bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white"
                  >
                    {STADIUM_PLACEMENT_TYPES.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.label}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {selectedManualPkg?.category === 'broadcast_programme' && (
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">
                    Programme
                  </label>
                  <select
                    value={manualProgId}
                    onChange={(e) => setManualProgId(e.target.value as RpsnProgrammeId)}
                    className="w-full rounded bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white"
                  >
                    <option value="matchday">RPSN Matchday</option>
                    <option value="the_final_cut">The Final Cut</option>
                    <option value="from_the_stands">From The Stands</option>
                    <option value="sportscenter">RPSN SportsCenter</option>
                    <option value="legends">RPSN Legends</option>
                  </select>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-4">
              <label className="px-3 py-2 rounded bg-slate-900 border border-slate-700 text-xs text-slate-200 cursor-pointer">
                {manualAssetId ? `Asset Uploaded (${manualAssetId.slice(0, 12)})` : 'Upload Artwork'}
                <input
                  type="file"
                  accept="image/png,image/webp,image/jpeg"
                  onChange={handleAdminUpload}
                  className="hidden"
                />
              </label>
              <label className="inline-flex items-center gap-2 text-xs text-slate-300">
                <input
                  type="checkbox"
                  checked={manualAutoActivate}
                  onChange={(e) => setManualAutoActivate(e.target.checked)}
                />
                <span>Approve &amp; Activate Immediately</span>
              </label>
              <input
                type="color"
                value={manualAccent}
                onChange={(e) => setManualAccent(e.target.value)}
                className="h-8 w-12 bg-slate-950 border border-slate-700 rounded cursor-pointer"
              />
            </div>

            <button
              type="button"
              onClick={handleCreateManualCampaign}
              className="px-5 py-2.5 rounded-md bg-amber-400 text-slate-950 text-xs font-extrabold hover:bg-amber-300 cursor-pointer"
            >
              Create Campaign
            </button>
          </div>
        )}

        {/* TAB 3: EDITABLE PACKAGES & PRICING */}
        {tab === 'packages' && (
          <div className="rounded-xl border border-slate-800 bg-[#0b111e] overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-800 text-[11px] font-mono uppercase text-slate-400">
                <tr>
                  <th className="px-4 py-3">Package</th>
                  <th className="px-4 py-3">Category</th>
                  <th className="px-4 py-3">Price (MYR)</th>
                  <th className="px-4 py-3">Duration</th>
                  <th className="px-4 py-3">Exclusive</th>
                  <th className="px-4 py-3">Active</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {packages.map((pkg) => (
                  <tr key={pkg.id}>
                    <td className="px-4 py-3">
                      <div className="font-bold text-white">{pkg.name}</div>
                      <div className="text-[11px] text-slate-400">{pkg.description}</div>
                    </td>
                    <td className="px-4 py-3 font-mono text-slate-300">{pkg.category}</td>
                    <td className="px-4 py-3">
                      <input
                        type="number"
                        min={1}
                        defaultValue={pkg.priceMyr}
                        onBlur={(e) => {
                          const next = Number(e.target.value);
                          if (next > 0 && next !== pkg.priceMyr) {
                            handleUpdatePackage(pkg, { priceMyr: next });
                          }
                        }}
                        className="w-24 rounded bg-slate-950 border border-slate-700 px-2 py-1 font-mono text-amber-300"
                      />
                    </td>
                    <td className="px-4 py-3 font-mono text-slate-300">
                      {pkg.durationValue} {pkg.durationType}
                    </td>
                    <td className="px-4 py-3">
                      <input
                        type="checkbox"
                        checked={pkg.exclusive}
                        onChange={(e) => handleUpdatePackage(pkg, { exclusive: e.target.checked })}
                      />
                    </td>
                    <td className="px-4 py-3">
                      <input
                        type="checkbox"
                        checked={pkg.active}
                        onChange={(e) => handleUpdatePackage(pkg, { active: e.target.checked })}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {/* TAB 4: ADOPTED SUPPORTERS MODERATION */}
        {tab === 'supporters' && (
          <div className="rounded-xl border border-slate-800 bg-[#0b111e] divide-y divide-slate-800/70">
            {supporters.map((sup) => (
              <div
                key={sup.id}
                className="p-4 flex flex-wrap items-center justify-between gap-4"
              >
                <div>
                  <div className="flex items-center gap-2">
                    <span className="font-bold text-sm text-white">{sup.displayName}</span>
                    <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-slate-800 text-slate-200">
                      {sup.moderationState}
                    </span>
                  </div>
                  <div className="text-xs text-slate-400 mt-0.5">
                    {FACTIONS[sup.faction].teamName} · {sup.grandstandSection} · Outfit:{' '}
                    {sup.outfitStyle}
                  </div>
                  {sup.bannerCaption && (
                    <div className="text-xs text-amber-300 mt-0.5">
                      Banner: &ldquo;{sup.bannerCaption}&rdquo;
                    </div>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleModerateSupporter(sup.id, 'APPROVED')}
                    className="px-3 py-1.5 rounded bg-emerald-400 text-slate-950 text-xs font-bold cursor-pointer"
                  >
                    Approve
                  </button>
                  <button
                    type="button"
                    onClick={() => handleModerateSupporter(sup.id, 'REJECTED')}
                    className="px-3 py-1.5 rounded bg-rose-950 border border-rose-600/70 text-rose-200 text-xs font-bold cursor-pointer"
                  >
                    Reject
                  </button>
                  <button
                    type="button"
                    onClick={() => handleModerateSupporter(sup.id, 'REMOVED')}
                    className="px-3 py-1.5 rounded bg-slate-800 text-slate-300 text-xs font-bold cursor-pointer"
                  >
                    Remove
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* TAB 5: VERIFIABLE EXPOSURE ANALYTICS & REPORTS */}
        {tab === 'reports' && (
          <div className="space-y-4">
            <div className="rounded-lg border border-slate-800 bg-[#0c1322] px-4 py-3 text-xs text-slate-300">
              <strong className="text-white">Verifiable Telemetry Only:</strong> Exposure counts
              separate <span className="font-mono text-sky-300">scheduled</span> from{' '}
              <span className="font-mono text-emerald-300">confirmed_rendered</span> broadcast
              observations. RPSN never fabricates viewer counts or audience reach.
            </div>
            <div className="rounded-xl border border-slate-800 bg-[#0b111e] overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-800 text-[11px] font-mono uppercase text-slate-400">
                  <tr>
                    <th className="px-4 py-3">Campaign</th>
                    <th className="px-4 py-3">Fixtures (Conf.)</th>
                    <th className="px-4 py-3">Visible Sec (Conf.)</th>
                    <th className="px-4 py-3">Close-ups</th>
                    <th className="px-4 py-3">Banner / Jumbotron</th>
                    <th className="px-4 py-3">Prog. Callouts</th>
                    <th className="px-4 py-3">Report</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70 font-mono">
                  {campaigns.map((camp) => {
                    const ex = exposures[camp.id];
                    return (
                      <tr key={camp.id}>
                        <td className="px-4 py-3 font-sans">
                          <div className="font-bold text-white">{camp.brandName}</div>
                          <div className="text-[11px] text-slate-400">{camp.status}</div>
                        </td>
                        <td className="px-4 py-3 text-emerald-300">
                          {ex?.distinctFixturesConfirmed ?? 0}
                        </td>
                        <td className="px-4 py-3 text-slate-200">
                          {(ex?.confirmedRendered.visibilityDurationSec ?? 0).toFixed(1)}s
                        </td>
                        <td className="px-4 py-3 text-slate-200">
                          {ex?.confirmedRendered.cameraCloseupExposures ?? 0}
                        </td>
                        <td className="px-4 py-3 text-slate-200">
                          {ex?.confirmedRendered.bannerAppearances ?? 0} /{' '}
                          {ex?.confirmedRendered.jumbotronAppearances ?? 0}
                        </td>
                        <td className="px-4 py-3 text-slate-200">
                          {ex?.confirmedRendered.programmeAcknowledgements ?? 0}
                        </td>
                        <td className="px-4 py-3">
                          <button
                            type="button"
                            onClick={() => handleDownloadReport(camp.id, camp.brandName)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-slate-800 text-sky-300 hover:bg-slate-700 cursor-pointer"
                          >
                            <Download className="w-3.5 h-3.5" />
                            <span>JSON</span>
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* TAB 6: AUDIT LOG */}
        {tab === 'audit' && (
          <div className="rounded-xl border border-slate-800 bg-[#0b111e] divide-y divide-slate-800/70">
            {auditLogs.map((log) => (
              <div key={log.id} className="px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                <div>
                  <span className="font-mono text-amber-300 font-bold">{log.action}</span>
                  <span className="text-slate-400 mx-2">by {log.actor}</span>
                  <span className="text-slate-200">{log.summary}</span>
                </div>
                <span className="font-mono text-[11px] text-slate-500">
                  {new Date(log.createdAt).toLocaleString()}
                </span>
              </div>
            ))}
          </div>
        )}
      </main>
    </div>
  );
}

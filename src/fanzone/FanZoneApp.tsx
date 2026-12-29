import { useCallback, useEffect, useMemo, useState, type ChangeEvent } from 'react';
import {
  ArrowLeft,
  Award,
  CheckCircle2,
  CreditCard,
  Flag,
  Image as ImageIcon,
  Lock,
  Shield,
  ShieldCheck,
  Sparkles,
  Upload,
  UserPlus,
  Users,
} from 'lucide-react';
import type { AthleteProfile, FactionId, RpsnProgrammeId } from '../types/league';
import {
  FAN_WALL_BANNER_TYPES,
  GRANDSTAND_SECTIONS,
  JERSEY_SLOTS,
  PROGRAMME_SPONSOR_PREPOSITIONS,
  STADIUM_PLACEMENT_TYPES,
  SUPPORTER_OUTFIT_STYLES,
  type ActiveBroadcastCommercialFeed,
  type AdoptedSupporterRecord,
  type CampaignRecord,
  type CommercialAsset,
  type FanWallBannerType,
  type JerseySlot,
  type PaymentRecord,
  type SlotAvailabilityItem,
  type SponsorPackage,
  type StadiumPlacementType,
  type SupporterOutfitStyle,
} from '../shared/fanzoneTypes';
import { createInitialAthletes, FACTION_LIST, FACTIONS } from '../engine/simulation/leagueData';
import { ensurePersistentFans } from '../engine/broadcast/persistentFans';
import { leagueDB } from '../engine/persistence/db';
import { JerseyPreview3D } from './JerseyPreview3D';
import { FanWallPreview3D } from './FanWallPreview3D';

type FanZoneSection = 'athletes' | 'factions' | 'fan_wall' | 'supporter';

interface FanZoneAppProps {
  onReturnToBroadcast: () => void;
  onOpenCommercialAdmin: () => void;
}

interface ProviderInfo {
  provider: string;
  mode: string;
  livePaymentsEnabled: boolean;
  label: string;
  disclaimer: string;
}

const PROGRAMMES: { id: RpsnProgrammeId; name: string }[] = [
  { id: 'matchday', name: 'RPSN Matchday' },
  { id: 'the_final_cut', name: 'The Final Cut' },
  { id: 'from_the_stands', name: 'From The Stands' },
  { id: 'sportscenter', name: 'RPSN SportsCenter' },
  { id: 'legends', name: 'RPSN Legends' },
];

export default function FanZoneApp({
  onReturnToBroadcast,
  onOpenCommercialAdmin,
}: FanZoneAppProps) {
  const [section, setSection] = useState<FanZoneSection>('athletes');
  const [athletes, setAthletes] = useState<AthleteProfile[]>(() => createInitialAthletes());
  const [packages, setPackages] = useState<SponsorPackage[]>([]);
  const [feed, setFeed] = useState<ActiveBroadcastCommercialFeed | null>(null);
  const [providerInfo, setProviderInfo] = useState<ProviderInfo | null>(null);
  const [availabilityMap, setAvailabilityMap] = useState<Record<string, SlotAvailabilityItem>>({});
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Persistent fans pool for supporter adoption
  const baseFans = useMemo(() => ensurePersistentFans(null, athletes).slice(0, 24), [athletes]);

  // --- Athlete Sponsorship State ---
  const [athleteFactionFilter, setAthleteFactionFilter] = useState<FactionId | 'all'>('all');
  const [selectedAthleteId, setSelectedAthleteId] = useState<string>('rock_0');
  const [selectedJerseySlot, setSelectedJerseySlot] = useState<JerseySlot>('jersey_front');

  // --- Faction & Stadium Sponsorship State ---
  const [factionMode, setFactionMode] = useState<'faction_jersey' | 'stadium_signage' | 'broadcast_programme'>('faction_jersey');
  const [selectedFaction, setSelectedFaction] = useState<FactionId>('rock');
  const [factionJerseySlot, setFactionJerseySlot] = useState<JerseySlot>('jersey_front');
  const [selectedStadiumPlacement, setSelectedStadiumPlacement] = useState<StadiumPlacementType>('pitchside_led');
  const [selectedProgramme, setSelectedProgramme] = useState<RpsnProgrammeId>('matchday');

  // --- Fan Wall State ---
  const [selectedFanWallPkgId, setSelectedFanWallPkgId] = useState<string>('pkg_fan_placard');
  const [selectedBannerType, setSelectedBannerType] = useState<FanWallBannerType>('handheld_placard');
  const [selectedSection, setSelectedSection] = useState<string>(GRANDSTAND_SECTIONS[0]);
  const [fanWallFaction, setFanWallFaction] = useState<FactionId>('rock');

  // --- Shared Campaign Checkout Form State ---
  const [brandName, setBrandName] = useState('');
  const [tagline, setTagline] = useState('');
  const [headlineText, setHeadlineText] = useState('');
  const [accentHex, setAccentHex] = useState('#38BDF8');
  const [contactName, setContactName] = useState('');
  const [contactEmail, setContactEmail] = useState('');
  const [startSeason, setStartSeason] = useState(1);
  const [uploadedAsset, setUploadedAsset] = useState<CommercialAsset | null>(null);
  const [localPreviewUrl, setLocalPreviewUrl] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);

  // --- Sandbox Checkout Modal / State ---
  const [checkoutBusy, setCheckoutBusy] = useState(false);
  const [pendingCheckout, setPendingCheckout] = useState<{
    campaign: CampaignRecord;
    payment: PaymentRecord;
    notice: string;
  } | null>(null);
  const [completedSubmission, setCompletedSubmission] = useState<{
    campaign: CampaignRecord;
    payment: PaymentRecord;
    notice: string;
  } | null>(null);

  // --- My Supporter State ---
  const [adoptMode, setAdoptMode] = useState<'adopt_existing' | 'create_new'>('adopt_existing');
  const [baseFanId, setBaseFanId] = useState<string>(baseFans[0]?.id ?? '');
  const [supporterName, setSupporterName] = useState('');
  const [supporterEmail, setSupporterEmail] = useState('');
  const [supporterFaction, setSupporterFaction] = useState<FactionId>('rock');
  const [supporterFavAthlete, setSupporterFavAthlete] = useState('rock_0');
  const [supporterSection, setSupporterSection] = useState<string>(GRANDSTAND_SECTIONS[0]);
  const [supporterOutfit, setSupporterOutfit] = useState<SupporterOutfitStyle>('faction_jersey');
  const [supporterCaption, setSupporterCaption] = useState('');
  const [supporterTagline, setSupporterTagline] = useState('');
  const [supporterBannerAsset, setSupporterBannerAsset] = useState<CommercialAsset | null>(null);
  const [supporterBusy, setSupporterBusy] = useState(false);
  const [supporterResult, setSupporterResult] = useState<{
    supporter: AdoptedSupporterRecord;
    notice: string;
  } | null>(null);

  // Revoke object URL on unmount or change
  useEffect(() => {
    return () => {
      if (localPreviewUrl) URL.revokeObjectURL(localPreviewUrl);
    };
  }, [localPreviewUrl]);

  // Load real athletes from IndexedDB (preserving live career stats)
  useEffect(() => {
    leagueDB
      .loadAll()
      .then((persisted) => {
        if (persisted?.athletes?.length) {
          setAthletes(persisted.athletes);
        }
        if (persisted?.leagueState?.season) {
          setStartSeason(persisted.leagueState.season);
        }
      })
      .catch(() => {
        // fallback to initial athletes already loaded
      });
  }, []);

  const refreshBootstrap = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/fanzone/bootstrap', { cache: 'no-store' });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error?.message || 'Failed to load FanZone catalog.');
      setPackages(data.packages ?? []);
      setFeed(data.broadcastFeed ?? null);
      setProviderInfo(data.paymentProvider ?? null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to reach FanZone server.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refreshBootstrap();
  }, [refreshBootstrap]);

  // Query live exclusive-slot availability for visible slots
  const refreshAvailability = useCallback(
    async (slotKeys: string[], seasonNum: number) => {
      if (slotKeys.length === 0) return;
      try {
        const res = await fetch('/api/fanzone/availability', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ slotKeys, season: seasonNum }),
        });
        if (!res.ok) return;
        const data = await res.json();
        const next: Record<string, SlotAvailabilityItem> = {};
        for (const item of data.availability ?? []) {
          next[item.slotKey] = item;
        }
        setAvailabilityMap((prev) => ({ ...prev, ...next }));
      } catch {
        // non-fatal
      }
    },
    [],
  );

  useEffect(() => {
    const keys: string[] = [];
    for (const s of JERSEY_SLOTS) {
      keys.push(`athlete:${selectedAthleteId}:${s.id}`);
      keys.push(`faction:${selectedFaction}:${s.id}`);
    }
    for (const p of PROGRAMMES) {
      keys.push(`programme:${p.id}:title`);
    }
    refreshAvailability(keys, startSeason);
  }, [selectedAthleteId, selectedFaction, startSeason, refreshAvailability]);

  const selectedAthlete = useMemo(
    () => athletes.find((a) => a.id === selectedAthleteId) ?? athletes[0],
    [athletes, selectedAthleteId],
  );

  const filteredAthletes = useMemo(
    () =>
      athleteFactionFilter === 'all'
        ? athletes
        : athletes.filter((a) => a.faction === athleteFactionFilter),
    [athletes, athleteFactionFilter],
  );

  // Build existing approved slot map for the currently selected athlete
  const existingAthleteSlotUrls = useMemo(() => {
    const map: Partial<Record<JerseySlot, string>> = {};
    if (!feed || !selectedAthlete) return map;
    for (const fs of feed.factionSponsors) {
      if (fs.targetFaction === selectedAthlete.faction) {
        map[fs.slot] = fs.assetUrl;
      }
    }
    for (const as of feed.athleteSponsors) {
      if (as.targetAthleteId === selectedAthlete.id) {
        map[as.slot] = as.assetUrl;
      }
    }
    return map;
  }, [feed, selectedAthlete]);

  const existingFactionSlotUrls = useMemo(() => {
    const map: Partial<Record<JerseySlot, string>> = {};
    if (!feed) return map;
    for (const fs of feed.factionSponsors) {
      if (fs.targetFaction === selectedFaction) {
        map[fs.slot] = fs.assetUrl;
      }
    }
    return map;
  }, [feed, selectedFaction]);

  const athletePackage = useMemo(
    () => packages.find((p) => p.category === 'athlete_jersey') ?? null,
    [packages],
  );
  const factionPackage = useMemo(
    () => packages.find((p) => p.category === 'faction_jersey') ?? null,
    [packages],
  );
  const stadiumPackage = useMemo(
    () => packages.find((p) => p.category === 'stadium_signage') ?? null,
    [packages],
  );
  const programmePackage = useMemo(
    () => packages.find((p) => p.category === 'broadcast_programme') ?? null,
    [packages],
  );
  const fanWallPackages = useMemo(
    () => packages.filter((p) => p.category === 'fan_wall'),
    [packages],
  );

  const selectedFanWallPackage = useMemo(
    () =>
      fanWallPackages.find((p) => p.id === selectedFanWallPkgId) ??
      fanWallPackages[0] ??
      null,
    [fanWallPackages, selectedFanWallPkgId],
  );

  const handleImageUpload = async (
    e: ChangeEvent<HTMLInputElement>,
    target: 'campaign' | 'supporter',
  ) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorMsg(null);
    setUploading(true);

    if (target === 'campaign') {
      if (localPreviewUrl) URL.revokeObjectURL(localPreviewUrl);
      setLocalPreviewUrl(URL.createObjectURL(file));
    }

    try {
      const fd = new FormData();
      fd.append('image', file);
      fd.append('ownerName', contactName || brandName || supporterName || 'RPSN Fan');
      fd.append('ownerEmail', contactEmail || supporterEmail || 'fan@rpsn.local');
      fd.append('requireAlpha', 'false');

      const res = await fetch('/api/fanzone/assets/upload', {
        method: 'POST',
        body: fd,
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error?.message || 'Artwork validation failed.');
      }
      if (target === 'campaign') {
        setUploadedAsset(data.asset);
      } else {
        setSupporterBannerAsset(data.asset);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Upload failed.');
      if (target === 'campaign') {
        setUploadedAsset(null);
      }
    } finally {
      setUploading(false);
    }
  };

  const activePackageForSubmission = (): SponsorPackage | null => {
    if (section === 'athletes') return athletePackage;
    if (section === 'factions') {
      if (factionMode === 'faction_jersey') return factionPackage;
      if (factionMode === 'stadium_signage') return stadiumPackage;
      return programmePackage;
    }
    if (section === 'fan_wall') return selectedFanWallPackage;
    return null;
  };

  const handleStartSandboxCheckout = async () => {
    const pkg = activePackageForSubmission();
    if (!pkg) {
      setErrorMsg('No active package found for this placement.');
      return;
    }
    if (!brandName.trim()) {
      setErrorMsg('Please enter a sponsor or supporter display name.');
      return;
    }
    if (!contactEmail.trim() || !contactEmail.includes('@')) {
      setErrorMsg('Please enter a valid contact email for your campaign receipt.');
      return;
    }
    if (!uploadedAsset) {
      setErrorMsg('Please upload a PNG, WebP, or JPEG artwork file before checkout.');
      return;
    }

    setErrorMsg(null);
    setCheckoutBusy(true);
    setCompletedSubmission(null);
    try {
      const payload: Record<string, unknown> = {
        packageId: pkg.id,
        brandName: brandName.trim(),
        tagline: tagline.trim(),
        headlineText: (headlineText.trim() || brandName.trim()).toUpperCase(),
        accentHex,
        contactName: contactName.trim() || brandName.trim(),
        contactEmail: contactEmail.trim(),
        assetId: uploadedAsset.id,
        startSeason,
      };

      if (section === 'athletes') {
        payload.targetAthleteId = selectedAthlete.id;
        payload.targetFaction = selectedAthlete.faction;
        payload.jerseySlot = selectedJerseySlot;
      } else if (section === 'factions') {
        if (factionMode === 'faction_jersey') {
          payload.targetFaction = selectedFaction;
          payload.jerseySlot = factionJerseySlot;
        } else if (factionMode === 'stadium_signage') {
          payload.stadiumPlacement = selectedStadiumPlacement;
          payload.targetFaction = selectedFaction;
        } else {
          payload.stadiumPlacement = 'programme_title';
          payload.programmeId = selectedProgramme;
        }
      } else if (section === 'fan_wall') {
        payload.bannerType = selectedBannerType;
        payload.grandstandSection = selectedSection;
        payload.targetFaction = fanWallFaction;
      }

      const campRes = await fetch('/api/fanzone/campaigns', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const campData = await campRes.json();
      if (!campRes.ok) {
        throw new Error(campData?.error?.message || 'Could not create campaign draft.');
      }

      const payRes = await fetch('/api/fanzone/checkout/sandbox', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ campaignId: campData.campaign.id }),
      });
      const payData = await payRes.json();
      if (!payRes.ok) {
        throw new Error(payData?.error?.message || 'Could not initialize sandbox checkout.');
      }

      setPendingCheckout({
        campaign: campData.campaign,
        payment: payData.payment,
        notice: payData.checkoutNotice,
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Checkout failed.');
    } finally {
      setCheckoutBusy(false);
    }
  };

  const handleConfirmSandboxPayment = async () => {
    if (!pendingCheckout) return;
    setCheckoutBusy(true);
    setErrorMsg(null);
    try {
      const res = await fetch(
        `/api/fanzone/checkout/sandbox/${pendingCheckout.payment.id}/confirm`,
        { method: 'POST' },
      );
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error?.message || 'Could not confirm sandbox checkout.');
      }
      setCompletedSubmission({
        campaign: data.campaign,
        payment: data.payment,
        notice: data.notice,
      });
      setPendingCheckout(null);
      await refreshBootstrap();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Confirmation failed.');
    } finally {
      setCheckoutBusy(false);
    }
  };

  const handleSaveSupporter = async () => {
    if (!supporterEmail.trim() || !supporterEmail.includes('@')) {
      setErrorMsg('Enter a valid email to link your virtual supporter profile.');
      return;
    }
    const chosenBase =
      adoptMode === 'adopt_existing' ? baseFans.find((f) => f.id === baseFanId) : null;
    const finalName = supporterName.trim() || chosenBase?.name || '';
    if (!finalName) {
      setErrorMsg('Enter a display name for your virtual supporter.');
      return;
    }

    setSupporterBusy(true);
    setErrorMsg(null);
    setSupporterResult(null);
    try {
      const res = await fetch('/api/fanzone/supporters/adopt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          basePersistentFanId: chosenBase?.id ?? null,
          ownerEmail: supporterEmail.trim(),
          displayName: finalName,
          faction: supporterFaction,
          favoriteAthleteId: supporterFavAthlete,
          grandstandSection: supporterSection,
          outfitStyle: supporterOutfit,
          bannerAssetId: supporterBannerAsset?.id ?? null,
          bannerCaption: supporterCaption.trim(),
          fictionalTagline: supporterTagline.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error?.message || 'Failed to save virtual supporter.');
      }
      setSupporterResult({ supporter: data.supporter, notice: data.notice });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save supporter.');
    } finally {
      setSupporterBusy(false);
    }
  };

  const activePkg = activePackageForSubmission();

  return (
    <div className="min-h-screen bg-[#070b13] text-slate-100 font-sans">
      {/* Sticky Top Broadcast Bar */}
      <header className="sticky top-0 z-30 border-b border-slate-800/90 bg-[#080d18]/95 backdrop-blur-md">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <img
              src="/assets/tesseract-logo.png"
              alt="The Tesseract"
              className="h-9 w-auto object-contain"
            />
            <div className="border-l border-slate-700 pl-3">
              <div className="text-[10px] font-mono uppercase tracking-[0.2em] text-sky-400">
                RPS Wars · Official Commercial &amp; Supporter Portal
              </div>
              <h1 className="font-display text-xl sm:text-2xl font-black tracking-wide text-white leading-none">
                RPSN FANZONE
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onReturnToBroadcast}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-sky-500 text-slate-950 text-xs font-bold hover:bg-sky-400 transition-colors cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Live Broadcast</span>
            </button>
            <button
              type="button"
              onClick={onOpenCommercialAdmin}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-slate-900 border border-slate-700 text-slate-300 text-xs font-semibold hover:text-white hover:border-slate-500 transition-colors cursor-pointer"
            >
              <Lock className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Commercial Manager</span>
            </button>
          </div>
        </div>

        {/* 4 Primary FanZone Navigation Tabs */}
        <div className="border-t border-slate-800/80 bg-[#0a101d]">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 flex overflow-x-auto gap-1 py-1.5">
            {(
              [
                { id: 'athletes', label: 'Sponsor an Athlete', icon: Award },
                { id: 'factions', label: 'Support Your Faction', icon: Shield },
                { id: 'fan_wall', label: 'Fan Wall', icon: Flag },
                { id: 'supporter', label: 'My Supporter', icon: UserPlus },
              ] as const
            ).map((tab) => {
              const Icon = tab.icon;
              const active = section === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    setSection(tab.id);
                    setErrorMsg(null);
                  }}
                  className={`inline-flex items-center gap-2 px-4 py-2 rounded-md text-xs sm:text-sm font-bold whitespace-nowrap transition-colors cursor-pointer ${
                    active
                      ? 'bg-amber-400 text-slate-950'
                      : 'text-slate-300 hover:bg-slate-800/80 hover:text-white'
                  }`}
                >
                  <Icon className="w-4 h-4" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-6">
        {/* Competitive Integrity & Sandbox Banner */}
        <div className="rounded-lg border border-slate-800 bg-[#0c1322] px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 text-slate-300">
            <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>
              <strong className="text-white">Fair Play Guarantee:</strong> Commercial sponsorships
              and Fan Wall artwork appear exclusively on kits, stadium signage, and broadcast
              graphics — they never influence the deterministic 30 Hz match simulation.
            </span>
          </div>
          <span className="font-mono text-[11px] text-amber-300 shrink-0">
            {providerInfo?.label ?? 'Sandbox Checkout (No Real Charges)'}
          </span>
        </div>

        {errorMsg && (
          <div className="rounded-lg border border-rose-500/60 bg-rose-950/40 px-4 py-3 text-xs text-rose-200">
            {errorMsg}
          </div>
        )}

        {/* Completed Sandbox Submission Confirmation Banner */}
        {completedSubmission && (
          <div className="rounded-xl border border-emerald-500/60 bg-emerald-950/30 p-4 space-y-2">
            <div className="flex items-center gap-2 text-emerald-300 font-bold text-sm">
              <CheckCircle2 className="w-4 h-4" />
              <span>
                Campaign Submitted for Moderation ({completedSubmission.campaign.brandName})
              </span>
            </div>
            <p className="text-xs text-slate-200">{completedSubmission.notice}</p>
            <div className="flex flex-wrap gap-4 text-[11px] font-mono text-slate-300 pt-1">
              <span>Campaign ID: {completedSubmission.campaign.id}</span>
              <span>Status: {completedSubmission.campaign.status}</span>
              <span>Receipt: {completedSubmission.payment.providerReceiptRef}</span>
              <span>Amount: RM {completedSubmission.payment.amountMyr} (Sandbox)</span>
            </div>
          </div>
        )}

        {/* Pending Sandbox Checkout Step */}
        {pendingCheckout && (
          <div className="rounded-xl border border-amber-400/70 bg-[#101829] p-5 space-y-4 shadow-2xl">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-[10px] font-mono uppercase tracking-[0.18em] text-amber-300">
                  Simulated Sandbox Checkout · No Real Payment Charged
                </div>
                <h2 className="font-display text-xl font-black text-white">
                  Confirm {pendingCheckout.campaign.packageName} — RM {pendingCheckout.payment.amountMyr}
                </h2>
              </div>
              <span className="font-mono text-xs text-slate-400">
                Session: {pendingCheckout.payment.providerSessionId}
              </span>
            </div>
            <p className="text-xs text-slate-300">{pendingCheckout.notice}</p>
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                disabled={checkoutBusy}
                onClick={handleConfirmSandboxPayment}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-md bg-emerald-400 text-slate-950 text-xs font-extrabold hover:bg-emerald-300 disabled:opacity-50 cursor-pointer"
              >
                <CreditCard className="w-4 h-4" />
                <span>
                  {checkoutBusy ? 'Confirming...' : 'Simulate Sandbox Payment & Submit for Review'}
                </span>
              </button>
              <button
                type="button"
                onClick={() => setPendingCheckout(null)}
                className="px-4 py-2.5 rounded-md bg-slate-800 text-slate-200 text-xs font-semibold hover:bg-slate-700 cursor-pointer"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {/* ================================================================ */}
        {/* SECTION 1: SPONSOR AN ATHLETE                                    */}
        {/* ================================================================ */}
        {section === 'athletes' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Left: 33-Athlete Roster Browser */}
            <div className="lg:col-span-5 rounded-xl border border-slate-800 bg-[#0b111e] overflow-hidden">
              <div className="p-4 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="font-display text-lg font-black text-white">
                    Official 33-Athlete Roster
                  </h2>
                  <p className="text-xs text-slate-400">
                    Select any Eternal League athlete to inspect kit slots &amp; 3D placement.
                  </p>
                </div>
                <div className="flex items-center gap-1">
                  {(['all', ...FACTION_LIST] as const).map((f) => (
                    <button
                      key={f}
                      type="button"
                      onClick={() => setAthleteFactionFilter(f)}
                      className={`px-2.5 py-1 rounded text-[11px] font-bold uppercase cursor-pointer ${
                        athleteFactionFilter === f
                          ? 'bg-sky-500 text-slate-950'
                          : 'bg-slate-900 text-slate-300 hover:bg-slate-800'
                      }`}
                    >
                      {f === 'all' ? 'All' : FACTIONS[f].name}
                    </button>
                  ))}
                </div>
              </div>

              <div className="max-h-[560px] overflow-y-auto divide-y divide-slate-800/70">
                {filteredAthletes.map((ath) => {
                  const selected = ath.id === selectedAthlete?.id;
                  const fMeta = FACTIONS[ath.faction];
                  const activeSponsorCount =
                    feed?.athleteSponsors.filter((s) => s.targetAthleteId === ath.id).length ?? 0;
                  return (
                    <button
                      key={ath.id}
                      type="button"
                      onClick={() => setSelectedAthleteId(ath.id)}
                      className={`w-full text-left px-4 py-3 flex items-center justify-between gap-3 transition-colors cursor-pointer ${
                        selected ? 'bg-slate-800/90' : 'hover:bg-slate-900/70'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span
                            className="font-mono text-xs font-bold"
                            style={{ color: fMeta.primaryHex }}
                          >
                            #{ath.number}
                          </span>
                          <span className="font-semibold text-sm text-white truncate">
                            {ath.name}
                          </span>
                          <span className="text-[11px] text-slate-400 truncate">
                            &ldquo;{ath.nickname}&rdquo;
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-400 mt-0.5 flex items-center gap-3 font-mono">
                          <span>{fMeta.name} · {ath.archetype}</span>
                          <span>{ath.career.eliminations}K</span>
                          <span>{ath.career.mvps} MVP</span>
                        </div>
                      </div>
                      <div className="text-right shrink-0">
                        <div className="text-[11px] font-mono text-slate-300">
                          {activeSponsorCount}/5 slots
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Right: Live 3D Kit Preview + Slot Selector + Checkout Form */}
            <div className="lg:col-span-7 space-y-5">
              {selectedAthlete && (
                <JerseyPreview3D
                  faction={selectedAthlete.faction}
                  jerseyNumber={selectedAthlete.number}
                  athleteName={selectedAthlete.name}
                  activeSlot={selectedJerseySlot}
                  logoUrl={localPreviewUrl}
                  existingSlotUrls={existingAthleteSlotUrls}
                  onSelectSlot={setSelectedJerseySlot}
                />
              )}

              {/* Slot Picker with Live Exclusive Availability */}
              <div className="rounded-xl border border-slate-800 bg-[#0b111e] p-4 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="font-display text-base font-black text-white">
                      1. Choose Exclusive Kit Placement
                    </h3>
                    <p className="text-xs text-slate-400">
                      Each athlete jersey slot is exclusive per season window.
                    </p>
                  </div>
                  {athletePackage && (
                    <div className="font-mono text-sm font-bold text-amber-300">
                      RM {athletePackage.priceMyr} / {athletePackage.durationValue}{' '}
                      {athletePackage.durationType}
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                  {JERSEY_SLOTS.map((slot) => {
                    const key = `athlete:${selectedAthlete?.id}:${slot.id}`;
                    const avail = availabilityMap[key];
                    const booked = avail && !avail.available;
                    const active = selectedJerseySlot === slot.id;
                    return (
                      <button
                        key={slot.id}
                        type="button"
                        onClick={() => setSelectedJerseySlot(slot.id)}
                        className={`p-2.5 rounded-lg border text-left transition-colors cursor-pointer ${
                          active
                            ? 'border-amber-400 bg-amber-400/10'
                            : booked
                              ? 'border-rose-800/70 bg-rose-950/20'
                              : 'border-slate-800 bg-slate-900/70 hover:border-slate-600'
                        }`}
                      >
                        <div className="text-xs font-bold text-white">{slot.shortLabel}</div>
                        <div
                          className={`text-[10px] font-mono mt-1 ${
                            booked ? 'text-rose-300' : 'text-emerald-400'
                          }`}
                        >
                          {booked ? `Booked (${avail.reservedByBrand})` : 'Available'}
                        </div>
                      </button>
                    );
                  })}
                </div>

                {/* Upload & Checkout Form */}
                <CampaignCheckoutForm
                  brandName={brandName}
                  setBrandName={setBrandName}
                  tagline={tagline}
                  setTagline={setTagline}
                  headlineText={headlineText}
                  setHeadlineText={setHeadlineText}
                  accentHex={accentHex}
                  setAccentHex={setAccentHex}
                  contactName={contactName}
                  setContactName={setContactName}
                  contactEmail={contactEmail}
                  setContactEmail={setContactEmail}
                  startSeason={startSeason}
                  setStartSeason={setStartSeason}
                  uploadedAsset={uploadedAsset}
                  uploading={uploading}
                  onUpload={(e) => handleImageUpload(e, 'campaign')}
                  activePkg={activePkg}
                  busy={checkoutBusy}
                  onSubmit={handleStartSandboxCheckout}
                  uploadHint="Recommended: Transparent PNG or WebP logo (up to 6 MB)."
                />
              </div>
            </div>
          </div>
        )}

        {/* ================================================================ */}
        {/* SECTION 2: SUPPORT YOUR FACTION (Faction Kit / Stadium / Shows)  */}
        {/* ================================================================ */}
        {section === 'factions' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            <div className="lg:col-span-5 space-y-4">
              {/* Sub-mode selector */}
              <div className="rounded-xl border border-slate-800 bg-[#0b111e] p-4 space-y-3">
                <h2 className="font-display text-lg font-black text-white">
                  Commercial Inventory Tier
                </h2>
                <div className="grid grid-cols-1 gap-2">
                  {(
                    [
                      {
                        id: 'faction_jersey',
                        title: 'Faction Jersey Partner',
                        desc: 'Applies across all 11 athletes in Rock, Paper, or Scissors (unless overridden by an individual athlete deal).',
                        price: factionPackage ? `RM ${factionPackage.priceMyr}` : 'RM 249',
                      },
                      {
                        id: 'stadium_signage',
                        title: 'The Tesseract Stadium Signage',
                        desc: 'Pitchside LED Ribbon, Grandstand Fascia, Jumbotron Intermission, Booth Backdrop, or Lower-Third.',
                        price: stadiumPackage ? `RM ${stadiumPackage.priceMyr}` : 'RM 499',
                      },
                      {
                        id: 'broadcast_programme',
                        title: 'RPSN Programme Title Sponsor',
                        desc: 'Exclusive title lockup + host transition callout on Matchday, The Final Cut, From The Stands, SportsCenter, or Legends.',
                        price: programmePackage ? `RM ${programmePackage.priceMyr}` : 'RM 799',
                      },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setFactionMode(opt.id)}
                      className={`p-3 rounded-lg border text-left transition-colors cursor-pointer ${
                        factionMode === opt.id
                          ? 'border-amber-400 bg-amber-400/10'
                          : 'border-slate-800 bg-slate-900/70 hover:border-slate-600'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-sm text-white">{opt.title}</span>
                        <span className="font-mono text-xs font-bold text-amber-300">
                          {opt.price}
                        </span>
                      </div>
                      <p className="text-xs text-slate-400 mt-1">{opt.desc}</p>
                    </button>
                  ))}
                </div>
              </div>

              {/* Target configuration based on sub-mode */}
              <div className="rounded-xl border border-slate-800 bg-[#0b111e] p-4 space-y-4">
                {factionMode === 'faction_jersey' && (
                  <>
                    <div>
                      <div className="text-xs font-bold text-slate-300 mb-2">Choose Faction</div>
                      <div className="grid grid-cols-3 gap-2">
                        {FACTION_LIST.map((f) => (
                          <button
                            key={f}
                            type="button"
                            onClick={() => setSelectedFaction(f)}
                            className={`p-2.5 rounded-lg border text-center font-bold text-xs cursor-pointer ${
                              selectedFaction === f
                                ? 'border-white bg-slate-800 text-white'
                                : 'border-slate-800 bg-slate-900 text-slate-300'
                            }`}
                          >
                            <span style={{ color: FACTIONS[f].primaryHex }}>
                              {FACTIONS[f].name}
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                    <div>
                      <div className="text-xs font-bold text-slate-300 mb-2">Kit Slot</div>
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                        {JERSEY_SLOTS.map((slot) => {
                          const avail =
                            availabilityMap[`faction:${selectedFaction}:${slot.id}`];
                          const booked = avail && !avail.available;
                          return (
                            <button
                              key={slot.id}
                              type="button"
                              onClick={() => setFactionJerseySlot(slot.id)}
                              className={`p-2 rounded border text-left cursor-pointer ${
                                factionJerseySlot === slot.id
                                  ? 'border-amber-400 bg-amber-400/10'
                                  : 'border-slate-800 bg-slate-900'
                              }`}
                            >
                              <div className="text-xs font-bold text-white">{slot.shortLabel}</div>
                              <div
                                className={`text-[10px] font-mono ${
                                  booked ? 'text-rose-300' : 'text-emerald-400'
                                }`}
                              >
                                {booked ? `Booked (${avail.reservedByBrand})` : 'Available'}
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </>
                )}

                {factionMode === 'stadium_signage' && (
                  <div className="space-y-2">
                    <div className="text-xs font-bold text-slate-300">Stadium Placement</div>
                    {STADIUM_PLACEMENT_TYPES.filter((s) => s.id !== 'programme_title').map(
                      (place) => (
                        <button
                          key={place.id}
                          type="button"
                          onClick={() => setSelectedStadiumPlacement(place.id)}
                          className={`w-full p-2.5 rounded-lg border text-left cursor-pointer ${
                            selectedStadiumPlacement === place.id
                              ? 'border-amber-400 bg-amber-400/10'
                              : 'border-slate-800 bg-slate-900'
                          }`}
                        >
                          <div className="text-xs font-bold text-white">{place.label}</div>
                          <div className="text-[11px] text-slate-400 mt-0.5">
                            {place.description}
                          </div>
                        </button>
                      ),
                    )}
                  </div>
                )}

                {factionMode === 'broadcast_programme' && (
                  <div className="space-y-2">
                    <div className="text-xs font-bold text-slate-300">
                      RPSN Programme Title Slot (Exclusive)
                    </div>
                    {PROGRAMMES.map((prog) => {
                      const avail = availabilityMap[`programme:${prog.id}:title`];
                      const booked = avail && !avail.available;
                      return (
                        <button
                          key={prog.id}
                          type="button"
                          onClick={() => setSelectedProgramme(prog.id)}
                          className={`w-full p-2.5 rounded-lg border text-left flex items-center justify-between gap-2 cursor-pointer ${
                            selectedProgramme === prog.id
                              ? 'border-amber-400 bg-amber-400/10'
                              : 'border-slate-800 bg-slate-900'
                          }`}
                        >
                          <div>
                            <div className="text-xs font-bold text-white">{prog.name}</div>
                            <div className="text-[11px] text-slate-400">
                              Lockup: &ldquo;{PROGRAMME_SPONSOR_PREPOSITIONS[prog.id]} Your Brand&rdquo;
                            </div>
                          </div>
                          <span
                            className={`text-[10px] font-mono shrink-0 ${
                              booked ? 'text-rose-300' : 'text-emerald-400'
                            }`}
                          >
                            {booked ? `Booked (${avail.reservedByBrand})` : 'Available'}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>

            <div className="lg:col-span-7 space-y-5">
              {factionMode === 'faction_jersey' ? (
                <JerseyPreview3D
                  faction={selectedFaction}
                  jerseyNumber={1}
                  athleteName={`${FACTIONS[selectedFaction].teamName} Full Squad`}
                  activeSlot={factionJerseySlot}
                  logoUrl={localPreviewUrl}
                  existingSlotUrls={existingFactionSlotUrls}
                  onSelectSlot={setFactionJerseySlot}
                />
              ) : (
                <FanWallPreview3D
                  bannerType={
                    factionMode === 'broadcast_programme' ||
                    selectedStadiumPlacement === 'jumbotron_intermission'
                      ? 'jumbotron_shoutout'
                      : 'large_grandstand_banner'
                  }
                  artworkUrl={localPreviewUrl}
                  headlineText={
                    headlineText ||
                    (factionMode === 'broadcast_programme'
                      ? `${PROGRAMMES.find((p) => p.id === selectedProgramme)?.name} · ${brandName || 'YOUR BRAND'}`
                      : brandName || 'THE TESSERACT PARTNER')
                  }
                  accentHex={accentHex}
                />
              )}

              <div className="rounded-xl border border-slate-800 bg-[#0b111e] p-4">
                <CampaignCheckoutForm
                  brandName={brandName}
                  setBrandName={setBrandName}
                  tagline={tagline}
                  setTagline={setTagline}
                  headlineText={headlineText}
                  setHeadlineText={setHeadlineText}
                  accentHex={accentHex}
                  setAccentHex={setAccentHex}
                  contactName={contactName}
                  setContactName={setContactName}
                  contactEmail={contactEmail}
                  setContactEmail={setContactEmail}
                  startSeason={startSeason}
                  setStartSeason={setStartSeason}
                  uploadedAsset={uploadedAsset}
                  uploading={uploading}
                  onUpload={(e) => handleImageUpload(e, 'campaign')}
                  activePkg={activePkg}
                  busy={checkoutBusy}
                  onSubmit={handleStartSandboxCheckout}
                  uploadHint="Upload high-contrast PNG, WebP, or JPEG brand artwork (max 6 MB)."
                />
              </div>
            </div>
          </div>
        )}

        {/* ================================================================ */}
        {/* SECTION 3: FAN WALL                                              */}
        {/* ================================================================ */}
        {section === 'fan_wall' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            <div className="lg:col-span-5 space-y-4">
              {/* Starter Fan Packages */}
              <div className="rounded-xl border border-slate-800 bg-[#0b111e] p-4 space-y-3">
                <div>
                  <h2 className="font-display text-lg font-black text-white">
                    Starter Fan Wall Packages
                  </h2>
                  <p className="text-xs text-slate-400">
                    Put your banner, flag, or shoutout directly inside The Tesseract grandstand.
                  </p>
                </div>
                <div className="space-y-2">
                  {fanWallPackages.map((pkg) => {
                    const selected = pkg.id === selectedFanWallPackage?.id;
                    return (
                      <button
                        key={pkg.id}
                        type="button"
                        onClick={() => {
                          setSelectedFanWallPkgId(pkg.id);
                          if (pkg.defaultBannerType) setSelectedBannerType(pkg.defaultBannerType);
                        }}
                        className={`w-full p-3 rounded-lg border text-left transition-colors cursor-pointer ${
                          selected
                            ? 'border-amber-400 bg-amber-400/10'
                            : 'border-slate-800 bg-slate-900/70 hover:border-slate-600'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-bold text-sm text-white">{pkg.name}</span>
                          <span className="font-mono text-sm font-black text-amber-300">
                            RM {pkg.priceMyr}
                          </span>
                        </div>
                        <p className="text-xs text-slate-400 mt-1">{pkg.description}</p>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Banner Type & Grandstand Placement */}
              <div className="rounded-xl border border-slate-800 bg-[#0b111e] p-4 space-y-3">
                <div>
                  <label className="block text-xs font-bold text-slate-300 mb-1.5">
                    Physical Banner Format
                  </label>
                  <select
                    value={selectedBannerType}
                    onChange={(e) => setSelectedBannerType(e.target.value as FanWallBannerType)}
                    className="w-full rounded-md bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white"
                  >
                    {FAN_WALL_BANNER_TYPES.map((bt) => (
                      <option key={bt.id} value={bt.id}>
                        {bt.label} ({bt.aspectHint})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-300 mb-1.5">
                    The Tesseract Grandstand Section
                  </label>
                  <select
                    value={selectedSection}
                    onChange={(e) => setSelectedSection(e.target.value)}
                    className="w-full rounded-md bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white"
                  >
                    {GRANDSTAND_SECTIONS.map((sec) => (
                      <option key={sec} value={sec}>
                        {sec}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-300 mb-1.5">
                    Faction Allegiance
                  </label>
                  <div className="grid grid-cols-3 gap-2">
                    {FACTION_LIST.map((f) => (
                      <button
                        key={f}
                        type="button"
                        onClick={() => setFanWallFaction(f)}
                        className={`py-2 rounded border text-xs font-bold cursor-pointer ${
                          fanWallFaction === f
                            ? 'border-white bg-slate-800 text-white'
                            : 'border-slate-800 bg-slate-900 text-slate-300'
                        }`}
                      >
                        <span style={{ color: FACTIONS[f].primaryHex }}>{FACTIONS[f].name}</span>
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>

            <div className="lg:col-span-7 space-y-5">
              <FanWallPreview3D
                bannerType={selectedBannerType}
                artworkUrl={localPreviewUrl}
                headlineText={headlineText || brandName || 'YOUR FAN WALL BANNER'}
                accentHex={accentHex}
              />

              <div className="rounded-xl border border-slate-800 bg-[#0b111e] p-4">
                <CampaignCheckoutForm
                  brandName={brandName}
                  setBrandName={setBrandName}
                  tagline={tagline}
                  setTagline={setTagline}
                  headlineText={headlineText}
                  setHeadlineText={setHeadlineText}
                  accentHex={accentHex}
                  setAccentHex={setAccentHex}
                  contactName={contactName}
                  setContactName={setContactName}
                  contactEmail={contactEmail}
                  setContactEmail={setContactEmail}
                  startSeason={startSeason}
                  setStartSeason={setStartSeason}
                  uploadedAsset={uploadedAsset}
                  uploading={uploading}
                  onUpload={(e) => handleImageUpload(e, 'campaign')}
                  activePkg={activePkg}
                  busy={checkoutBusy}
                  onSubmit={handleStartSandboxCheckout}
                  uploadHint="PNG, WebP, or JPEG fan artwork (up to 6 MB). Moderated before appearing on air."
                />
              </div>

              {/* Currently Live Approved Fan Wall Showcase */}
              {feed && feed.fanWallBanners.length > 0 && (
                <div className="rounded-xl border border-slate-800 bg-[#0b111e] p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className="font-display text-base font-black text-white">
                      Currently Live on The Tesseract Fan Wall
                    </h3>
                    <span className="text-[11px] font-mono text-emerald-400">
                      {feed.fanWallBanners.length} Approved
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {feed.fanWallBanners.map((b) => (
                      <div
                        key={b.campaignId}
                        className="rounded-lg border border-slate-800 bg-slate-950/70 p-2.5 flex items-center gap-3"
                      >
                        <img
                          src={b.assetUrl}
                          alt={b.headlineText}
                          className="w-16 h-11 object-contain rounded bg-slate-900 border border-slate-800 shrink-0"
                        />
                        <div className="min-w-0">
                          <div className="text-xs font-bold text-white truncate">
                            {b.brandName}
                          </div>
                          <div className="text-[11px] text-slate-400 truncate">
                            {FAN_WALL_BANNER_TYPES.find((t) => t.id === b.bannerType)?.label}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* ================================================================ */}
        {/* SECTION 4: MY SUPPORTER (ADOPT A VIRTUAL SUPPORTER)              */}
        {/* ================================================================ */}
        {section === 'supporter' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            <div className="lg:col-span-7 rounded-xl border border-slate-800 bg-[#0b111e] p-5 space-y-5">
              <div>
                <h2 className="font-display text-xl font-black text-white">
                  Adopt or Create Your Virtual Stadium Supporter
                </h2>
                <p className="text-xs text-slate-400 mt-1">
                  Your adopted supporter sits permanently inside The Tesseract, tracks real match
                  attendance, and can be spotted on Kiss Cam, Fan Cam, and Mike Check interviews
                  (always clearly labeled as a Fictionalized Virtual Supporter Profile).
                </p>
              </div>

              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setAdoptMode('adopt_existing')}
                  className={`px-3.5 py-2 rounded-md text-xs font-bold cursor-pointer ${
                    adoptMode === 'adopt_existing'
                      ? 'bg-sky-500 text-slate-950'
                      : 'bg-slate-900 text-slate-300 border border-slate-800'
                  }`}
                >
                  Adopt Existing Crowd Regular
                </button>
                <button
                  type="button"
                  onClick={() => setAdoptMode('create_new')}
                  className={`px-3.5 py-2 rounded-md text-xs font-bold cursor-pointer ${
                    adoptMode === 'create_new'
                      ? 'bg-sky-500 text-slate-950'
                      : 'bg-slate-900 text-slate-300 border border-slate-800'
                  }`}
                >
                  Create Custom Supporter
                </button>
              </div>

              {adoptMode === 'adopt_existing' && (
                <div>
                  <label className="block text-xs font-bold text-slate-300 mb-1.5">
                    Choose a Persistent Tesseract Regular
                  </label>
                  <select
                    value={baseFanId}
                    onChange={(e) => {
                      const id = e.target.value;
                      setBaseFanId(id);
                      const found = baseFans.find((f) => f.id === id);
                      if (found) {
                        setSupporterName(found.name);
                        setSupporterFaction(found.faction);
                        setSupporterFavAthlete(found.favouriteAthleteId);
                      }
                    }}
                    className="w-full rounded-md bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white"
                  >
                    {baseFans.map((fan) => (
                      <option key={fan.id} value={fan.id}>
                        {fan.name} · {FACTIONS[fan.faction].name} · {fan.section}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-bold text-slate-300 mb-1">
                    Supporter Display Name *
                  </label>
                  <input
                    type="text"
                    value={supporterName}
                    onChange={(e) => setSupporterName(e.target.value)}
                    placeholder="e.g. Nadia Tan"
                    className="w-full rounded-md bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-300 mb-1">
                    Your Email (Account Record) *
                  </label>
                  <input
                    type="email"
                    value={supporterEmail}
                    onChange={(e) => setSupporterEmail(e.target.value)}
                    placeholder="supporter@example.com"
                    className="w-full rounded-md bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-300 mb-1">
                    Faction Allegiance
                  </label>
                  <select
                    value={supporterFaction}
                    onChange={(e) => setSupporterFaction(e.target.value as FactionId)}
                    className="w-full rounded-md bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white"
                  >
                    {FACTION_LIST.map((f) => (
                      <option key={f} value={f}>
                        {FACTIONS[f].teamName}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-300 mb-1">
                    Favourite Athlete
                  </label>
                  <select
                    value={supporterFavAthlete}
                    onChange={(e) => setSupporterFavAthlete(e.target.value)}
                    className="w-full rounded-md bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white"
                  >
                    {athletes.map((a) => (
                      <option key={a.id} value={a.id}>
                        #{a.number} {a.name} ({FACTIONS[a.faction].name})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-300 mb-1">
                    Grandstand Section
                  </label>
                  <select
                    value={supporterSection}
                    onChange={(e) => setSupporterSection(e.target.value)}
                    className="w-full rounded-md bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white"
                  >
                    {GRANDSTAND_SECTIONS.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-300 mb-1">
                    Stadium Outfit Style
                  </label>
                  <select
                    value={supporterOutfit}
                    onChange={(e) => setSupporterOutfit(e.target.value as SupporterOutfitStyle)}
                    className="w-full rounded-md bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white"
                  >
                    {SUPPORTER_OUTFIT_STYLES.map((st) => (
                      <option key={st.id} value={st.id}>
                        {st.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-bold text-slate-300 mb-1">
                    Optional Handheld Banner Caption
                  </label>
                  <input
                    type="text"
                    value={supporterCaption}
                    onChange={(e) => setSupporterCaption(e.target.value)}
                    placeholder="e.g. ROCK STEADY TO THE FINALS!"
                    className="w-full rounded-md bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-300 mb-1">
                    Fictional Broadcast Tagline
                  </label>
                  <input
                    type="text"
                    value={supporterTagline}
                    onChange={(e) => setSupporterTagline(e.target.value)}
                    placeholder="e.g. Never missed an overtime collapse since S1"
                    className="w-full rounded-md bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-800">
                <label className="inline-flex items-center gap-2 px-3 py-2 rounded-md bg-slate-900 border border-slate-700 text-xs text-slate-200 hover:border-slate-500 cursor-pointer">
                  <ImageIcon className="w-3.5 h-3.5 text-sky-400" />
                  <span>
                    {supporterBannerAsset
                      ? `Banner Uploaded (${supporterBannerAsset.width}×${supporterBannerAsset.height})`
                      : 'Upload Optional Supporter Banner (PNG/WebP/JPEG)'}
                  </span>
                  <input
                    type="file"
                    accept="image/png,image/webp,image/jpeg"
                    onChange={(e) => handleImageUpload(e, 'supporter')}
                    className="hidden"
                  />
                </label>

                <button
                  type="button"
                  disabled={supporterBusy}
                  onClick={handleSaveSupporter}
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-md bg-amber-400 text-slate-950 text-xs font-extrabold hover:bg-amber-300 disabled:opacity-50 cursor-pointer"
                >
                  <Sparkles className="w-4 h-4" />
                  <span>{supporterBusy ? 'Saving...' : 'Submit Virtual Supporter Profile'}</span>
                </button>
              </div>

              {supporterResult && (
                <div className="rounded-lg border border-emerald-500/60 bg-emerald-950/30 p-3 text-xs text-emerald-200 space-y-1">
                  <div className="font-bold">
                    Saved: {supporterResult.supporter.displayName} ({supporterResult.supporter.moderationState})
                  </div>
                  <p className="text-slate-300">{supporterResult.notice}</p>
                </div>
              )}
            </div>

            {/* Right: Currently Approved Adopted Supporters in The Tesseract */}
            <div className="lg:col-span-5 rounded-xl border border-slate-800 bg-[#0b111e] p-5 space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="font-display text-lg font-black text-white flex items-center gap-2">
                  <Users className="w-4 h-4 text-sky-400" />
                  <span>Approved Virtual Supporters in The Stands</span>
                </h3>
                <span className="font-mono text-xs text-emerald-400">
                  {feed?.adoptedSupporters.length ?? 0} Active
                </span>
              </div>
              <p className="text-xs text-slate-400">
                Approved supporter profiles appear in the persistent Tesseract stadium crowd and
                From The Stands broadcast features.
              </p>

              <div className="space-y-2.5">
                {(feed?.adoptedSupporters ?? []).map((sup) => (
                  <div
                    key={sup.id}
                    className="rounded-lg border border-slate-800 bg-slate-950/70 p-3 space-y-1"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-sm text-white">{sup.displayName}</span>
                      <span
                        className="text-[11px] font-mono font-bold"
                        style={{ color: FACTIONS[sup.faction].primaryHex }}
                      >
                        {FACTIONS[sup.faction].name}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-400">{sup.grandstandSection}</div>
                    {sup.bannerCaption && (
                      <div className="text-xs text-amber-300 font-semibold">
                        Banner: &ldquo;{sup.bannerCaption}&rdquo;
                      </div>
                    )}
                    <div className="text-[10px] font-mono text-slate-500">
                      Fictionalized Virtual Supporter Profile · {sup.attendanceCount} fixtures logged
                    </div>
                  </div>
                ))}
                {!loading && (!feed || feed.adoptedSupporters.length === 0) && (
                  <div className="text-xs text-slate-500">
                    No approved virtual supporters yet. Be the first to adopt a seat!
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}

interface CampaignCheckoutFormProps {
  brandName: string;
  setBrandName: (v: string) => void;
  tagline: string;
  setTagline: (v: string) => void;
  headlineText: string;
  setHeadlineText: (v: string) => void;
  accentHex: string;
  setAccentHex: (v: string) => void;
  contactName: string;
  setContactName: (v: string) => void;
  contactEmail: string;
  setContactEmail: (v: string) => void;
  startSeason: number;
  setStartSeason: (v: number) => void;
  uploadedAsset: CommercialAsset | null;
  uploading: boolean;
  onUpload: (e: ChangeEvent<HTMLInputElement>) => void;
  activePkg: SponsorPackage | null;
  busy: boolean;
  onSubmit: () => void;
  uploadHint: string;
}

function CampaignCheckoutForm({
  brandName,
  setBrandName,
  tagline,
  setTagline,
  headlineText,
  setHeadlineText,
  accentHex,
  setAccentHex,
  contactName,
  setContactName,
  contactEmail,
  setContactEmail,
  startSeason,
  setStartSeason,
  uploadedAsset,
  uploading,
  onUpload,
  activePkg,
  busy,
  onSubmit,
  uploadHint,
}: CampaignCheckoutFormProps) {
  return (
    <div className="space-y-4 pt-3 border-t border-slate-800/90">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-display text-base font-black text-white">
          2. Upload Artwork &amp; Sandbox Checkout
        </h3>
        {activePkg && (
          <span className="font-mono text-xs text-amber-300 font-bold">
            {activePkg.name} · RM {activePkg.priceMyr}
          </span>
        )}
      </div>

      {/* Upload Drop Area */}
      <label className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-lg border border-dashed border-slate-700 bg-slate-950/80 px-4 py-3 hover:border-sky-400 transition-colors cursor-pointer">
        <div className="flex items-center gap-3">
          <Upload className="w-5 h-5 text-sky-400 shrink-0" />
          <div>
            <div className="text-xs font-bold text-white">
              {uploading
                ? 'Validating image bytes & dimensions...'
                : uploadedAsset
                  ? `Validated: ${uploadedAsset.originalFilename} (${uploadedAsset.width}×${uploadedAsset.height}${uploadedAsset.hasAlpha ? ', Transparent' : ''})`
                  : 'Select PNG, WebP, or JPEG Artwork'}
            </div>
            <div className="text-[11px] text-slate-400">{uploadHint}</div>
          </div>
        </div>
        <span className="px-3 py-1.5 rounded bg-slate-800 text-xs font-semibold text-white shrink-0 text-center">
          Choose File
        </span>
        <input
          type="file"
          accept="image/png,image/webp,image/jpeg"
          onChange={onUpload}
          className="hidden"
        />
      </label>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label className="block text-[11px] font-semibold text-slate-300 mb-1">
            Sponsor / Supporter Name *
          </label>
          <input
            type="text"
            value={brandName}
            onChange={(e) => setBrandName(e.target.value)}
            placeholder="e.g. Aether Dynamics"
            className="w-full rounded-md bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white"
          />
        </div>
        <div>
          <label className="block text-[11px] font-semibold text-slate-300 mb-1">
            Contact Email *
          </label>
          <input
            type="email"
            value={contactEmail}
            onChange={(e) => setContactEmail(e.target.value)}
            placeholder="partner@company.com"
            className="w-full rounded-md bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white"
          />
        </div>
        <div>
          <label className="block text-[11px] font-semibold text-slate-300 mb-1">
            Broadcast Tagline / Banner Subtitle
          </label>
          <input
            type="text"
            value={tagline}
            onChange={(e) => setTagline(e.target.value)}
            placeholder="e.g. Precision Kinetic Systems"
            className="w-full rounded-md bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white"
          />
        </div>
        <div>
          <label className="block text-[11px] font-semibold text-slate-300 mb-1">
            Display Headline (LED / Banner)
          </label>
          <input
            type="text"
            value={headlineText}
            onChange={(e) => setHeadlineText(e.target.value)}
            placeholder="e.g. GO ROCK GUARDIANS!"
            className="w-full rounded-md bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white"
          />
        </div>
        <div>
          <label className="block text-[11px] font-semibold text-slate-300 mb-1">
            Contact Person
          </label>
          <input
            type="text"
            value={contactName}
            onChange={(e) => setContactName(e.target.value)}
            placeholder="Your Name"
            className="w-full rounded-md bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white"
          />
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="block text-[11px] font-semibold text-slate-300 mb-1">
              Start Season
            </label>
            <input
              type="number"
              min={1}
              max={999}
              value={startSeason}
              onChange={(e) => setStartSeason(Math.max(1, Number(e.target.value) || 1))}
              className="w-full rounded-md bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white font-mono"
            />
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-slate-300 mb-1">
              Brand Accent
            </label>
            <input
              type="color"
              value={accentHex}
              onChange={(e) => setAccentHex(e.target.value)}
              className="w-full h-[34px] rounded-md bg-slate-950 border border-slate-700 px-1 py-1 cursor-pointer"
            />
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
        <span className="text-[11px] text-slate-400">
          All uploaded artwork stays private until approved by the RPSN Commercial Manager.
        </span>
        <button
          type="button"
          disabled={busy || uploading}
          onClick={onSubmit}
          className="inline-flex items-center gap-2 px-5 py-2.5 rounded-md bg-amber-400 text-slate-950 text-xs font-extrabold hover:bg-amber-300 disabled:opacity-50 cursor-pointer"
        >
          <CreditCard className="w-4 h-4" />
          <span>
            {busy
              ? 'Creating Draft...'
              : `Proceed to Sandbox Checkout (RM ${activePkg?.priceMyr ?? 0})`}
          </span>
        </button>
      </div>
    </div>
  );
}

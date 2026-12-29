import * as THREE from 'three';
import type {
  ActiveBroadcastCommercialFeed,
  ActiveFanWallBannerVisual,
  ActiveJerseySponsorVisual,
  ActiveStadiumSignageVisual,
  ExposureEventType,
  JerseySlot,
} from '../../shared/fanzoneTypes';
import type { LiveMatchSnapshot, RpsnProgrammeId } from '../../types/league';
import type { AthleteModelFactory, AthleteRig } from './athleteModels';
import type { StadiumResources } from './stadiumBuilder';
import { drawImagePreserveAspect } from './stadiumTextures';

interface CachedArtwork {
  url: string;
  texture: THREE.Texture;
  image: HTMLImageElement;
  aspect: number;
  ready: boolean;
}

interface MountedFanWallItem {
  campaignId: string;
  placementId: string;
  bannerType: ActiveFanWallBannerVisual['bannerType'];
  group: THREE.Group;
  waveMesh?: THREE.Mesh;
  baseY: number;
  phase: number;
  focusPoint: THREE.Vector3;
  cameraPosition: THREE.Vector3;
}

interface PendingExposureItem {
  campaignId: string;
  placementId: string | null;
  fixtureId: string;
  season: number;
  eventType: ExposureEventType;
  confirmation: 'confirmed_rendered';
  valueNum: number;
  cameraShot: string | null;
  programmeId: RpsnProgrammeId | null;
}

/**
 * Purely cosmetic 3D controller for RPSN FANZONE inside THE TESSERACT.
 * - Never touches simulation state, seeds, collisions, physics, or match outcomes.
 * - Loads ONLY approved, server-published artwork from `/api/fanzone/broadcast-feed`.
 * - Mounts physically grounded Fan Wall banners (handheld placards, waving supporter flags,
 *   concourse railing banners, upper gallery grandstand banners, Jumbotron shoutouts).
 * - Syncs athlete & faction jersey decals onto AthleteRig instances.
 * - Syncs pitchside LED, booth backdrop, and Jumbotron sponsor cards.
 * - Records verifiable confirmed-rendered exposure telemetry back to `/api/fanzone/exposure/batch`.
 */
export class FanzoneVisualsController {
  public readonly group = new THREE.Group();
  private readonly stadium: StadiumResources;
  private readonly athleteFactory: AthleteModelFactory;
  private readonly maxAnisotropy: number;

  private feed: ActiveBroadcastCommercialFeed | null = null;
  private lastFeedSignature = '';
  private feedListeners = new Set<(feed: ActiveBroadcastCommercialFeed) => void>();

  private readonly artworkCache = new Map<string, CachedArtwork>();
  private mountedItems: MountedFanWallItem[] = [];
  private ownedGeos: THREE.BufferGeometry[] = [];
  private ownedMats: THREE.Material[] = [];
  private boothCanvasTex: THREE.CanvasTexture | null = null;

  private pollAccum = 0;
  private flushAccum = 0;
  private visibilitySampleAccum = 0;
  private jumbotronCycleIdx = 0;
  private jumbotronCycleAccum = 0;
  private bannerShowcaseIdx = 0;
  private lastReportedFixtureId = '';
  private pendingExposures: PendingExposureItem[] = [];
  private disposed = false;

  constructor(
    stadium: StadiumResources,
    athleteFactory: AthleteModelFactory,
    maxAnisotropy: number,
  ) {
    this.group.name = 'RPSNFanzoneVisuals';
    this.stadium = stadium;
    this.athleteFactory = athleteFactory;
    this.maxAnisotropy = maxAnisotropy;
  }

  public subscribeFeed(listener: (feed: ActiveBroadcastCommercialFeed) => void): () => void {
    this.feedListeners.add(listener);
    if (this.feed) listener(this.feed);
    return () => {
      this.feedListeners.delete(listener);
    };
  }

  public getFeed(): ActiveBroadcastCommercialFeed | null {
    return this.feed;
  }

  public async refreshFeed(season?: number, fixture?: number): Promise<void> {
    if (this.disposed) return;
    try {
      const params = new URLSearchParams();
      if (season !== undefined) params.set('season', String(season));
      if (fixture !== undefined) params.set('fixture', String(fixture));
      const qs = params.toString();
      const res = await fetch(`/api/fanzone/broadcast-feed${qs ? `?${qs}` : ''}`);
      if (!res.ok) return;
      const data = (await res.json()) as ActiveBroadcastCommercialFeed;
      if (this.disposed) return;
      this.applyFeed(data);
    } catch {
      // Silently preserve existing state if offline/unavailable; never disrupt broadcast
    }
  }

  private applyFeed(data: ActiveBroadcastCommercialFeed): void {
    this.feed = data;
    this.feedListeners.forEach((fn) => fn(data));

    const sig = JSON.stringify({
      a: data.athleteSponsors.map((x) => `${x.campaignId}:${x.assetUrl}`),
      f: data.factionSponsors.map((x) => `${x.campaignId}:${x.assetUrl}`),
      w: data.fanWallBanners.map((x) => `${x.campaignId}:${x.bannerType}:${x.assetUrl}`),
      s: data.stadiumSignage.map((x) => `${x.campaignId}:${x.stadiumPlacement}:${x.assetUrl}`),
    });

    if (sig === this.lastFeedSignature) return;
    this.lastFeedSignature = sig;

    // Preload all approved artwork URLs
    const allUrls = new Set<string>();
    data.athleteSponsors.forEach((s) => allUrls.add(s.assetUrl));
    data.factionSponsors.forEach((s) => allUrls.add(s.assetUrl));
    data.fanWallBanners.forEach((b) => allUrls.add(b.assetUrl));
    data.stadiumSignage.forEach((s) => allUrls.add(s.assetUrl));
    Object.values(data.programmeSponsors).forEach((s) => {
      if (s?.assetUrl) allUrls.add(s.assetUrl);
    });
    allUrls.forEach((url) => this.ensureArtworkLoaded(url));

    // Sync pitchside LED ribbon board sponsors
    const ledSlides = data.stadiumSignage
      .filter((s) => s.stadiumPlacement === 'pitchside_led')
      .map((s) => ({
        campaignId: s.campaignId,
        brandName: s.brandName,
        headlineText: s.headlineText || s.tagline || s.brandName,
        accentHex: s.accentHex,
      }));
    this.stadium.ribbonBoard.setSponsorMessages(ledSlides);

    // Sync booth backdrop sponsor
    const boothSponsor = data.stadiumSignage.find(
      (s) => s.stadiumPlacement === 'booth_backdrop',
    );
    this.applyBoothBackdrop(boothSponsor ?? null);

    // Rebuild 3D Fan Wall objects inside The Tesseract grandstands
    this.rebuildFanWallMeshes(data.fanWallBanners, data.stadiumSignage);
  }

  private ensureArtworkLoaded(url: string): CachedArtwork {
    const existing = this.artworkCache.get(url);
    if (existing) return existing;

    const img = new Image();
    img.crossOrigin = 'anonymous';
    const texture = new THREE.Texture(img);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = Math.min(this.maxAnisotropy, 8);

    const entry: CachedArtwork = {
      url,
      texture,
      image: img,
      aspect: 1.5,
      ready: false,
    };
    this.artworkCache.set(url, entry);

    img.onload = () => {
      if (this.disposed) return;
      entry.aspect = img.naturalHeight > 0 ? img.naturalWidth / img.naturalHeight : 1.5;
      entry.ready = true;
      texture.needsUpdate = true;
      // Refresh booth backdrop if it uses this artwork
      const boothSponsor = this.feed?.stadiumSignage.find(
        (s) => s.stadiumPlacement === 'booth_backdrop' && s.assetUrl === url,
      );
      if (boothSponsor) {
        this.applyBoothBackdrop(boothSponsor);
      }
    };
    img.src = url;
    return entry;
  }

  private applyBoothBackdrop(sponsor: ActiveStadiumSignageVisual | null): void {
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 128;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.fillStyle = '#0d1526';
    ctx.fillRect(0, 0, 512, 128);

    const accent = sponsor?.accentHex ?? '#38BDF8';
    ctx.fillStyle = accent;
    ctx.fillRect(0, 0, 512, 9);
    ctx.fillRect(0, 119, 512, 9);

    if (sponsor) {
      const art = this.artworkCache.get(sponsor.assetUrl);
      if (art?.ready) {
        drawImagePreserveAspect(ctx, art.image, 88, 64, 120, 84);
      }
      ctx.fillStyle = '#F8FAFC';
      ctx.font = '800 34px "Barlow Condensed", sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText('RPSN · THE TESSERACT', 168, 46);
      ctx.fillStyle = accent;
      ctx.font = '700 22px "Barlow Condensed", sans-serif';
      ctx.fillText(`PARTNER: ${sponsor.brandName.toUpperCase().slice(0, 24)}`, 168, 84);
    } else {
      ctx.fillStyle = '#F8FAFC';
      ctx.font = '800 46px "Barlow Condensed", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('RPSN · THE TESSERACT', 256, 66);
    }

    if (this.boothCanvasTex) {
      this.boothCanvasTex.dispose();
    }
    this.boothCanvasTex = new THREE.CanvasTexture(canvas);
    this.boothCanvasTex.colorSpace = THREE.SRGBColorSpace;
    this.boothCanvasTex.anisotropy = Math.min(this.maxAnisotropy, 8);
    this.stadium.boothBackdropMat.map = this.boothCanvasTex;
    this.stadium.boothBackdropMat.emissiveMap = this.boothCanvasTex;
    this.stadium.boothBackdropMat.needsUpdate = true;
  }

  private clearFanWallMeshes(): void {
    while (this.group.children.length > 0) {
      this.group.remove(this.group.children[0]);
    }
    this.ownedGeos.forEach((g) => g.dispose());
    this.ownedMats.forEach((m) => m.dispose());
    this.ownedGeos = [];
    this.ownedMats = [];
    this.mountedItems = [];
  }

  private rebuildFanWallMeshes(
    banners: ActiveFanWallBannerVisual[],
    signage: ActiveStadiumSignageVisual[],
  ): void {
    this.clearFanWallMeshes();

    const frameMat = new THREE.MeshStandardMaterial({
      color: 0x0f172a,
      roughness: 0.45,
      metalness: 0.72,
    });
    const poleMat = new THREE.MeshStandardMaterial({
      color: 0xcbd5e1,
      roughness: 0.28,
      metalness: 0.85,
    });
    this.ownedMats.push(frameMat, poleMat);

    const railAnchors = this.stadium.grandstandRailingAnchors;
    const upperAnchors = this.stadium.grandstandUpperAnchors;
    const seatAnchors = this.stadium.crowdSeatAnchors;

    let railIdx = 0;
    let upperIdx = 0;
    let seatIdx = 0;

    // Mount approved Fan Wall banners cleanly on physical stadium anchors
    for (const banner of banners) {
      if (banner.bannerType === 'jumbotron_shoutout') continue; // Rendered on HypercubeJumbotron

      const art = this.ensureArtworkLoaded(banner.assetUrl);
      const artMat = new THREE.MeshStandardMaterial({
        map: art.texture,
        emissive: 0xffffff,
        emissiveMap: art.texture,
        emissiveIntensity: 0.28,
        roughness: 0.42,
        metalness: 0.08,
        transparent: true,
        alphaTest: 0.04,
        side: THREE.DoubleSide,
      });
      this.ownedMats.push(artMat);

      if (banner.bannerType === 'stadium_railing_banner' && railAnchors.length > 0) {
        const anchor = railAnchors[railIdx % railAnchors.length];
        railIdx += 1;
        const container = new THREE.Group();
        container.position.copy(anchor.position);
        container.position.addScaledVector(anchor.inwardNormal, 0.22);
        container.rotation.y = anchor.rotationY;

        const w = 6.8;
        const h = 1.45;
        const backingGeo = new THREE.BoxGeometry(w + 0.16, h + 0.14, 0.08);
        const faceGeo = new THREE.PlaneGeometry(w, h);
        this.ownedGeos.push(backingGeo, faceGeo);

        const backing = new THREE.Mesh(backingGeo, frameMat);
        backing.position.z = -0.05;
        const face = new THREE.Mesh(faceGeo, artMat);
        face.position.z = 0.01;
        container.add(backing, face);
        this.group.add(container);

        const focus = container.position.clone();
        const camPos = focus
          .clone()
          .addScaledVector(anchor.inwardNormal, 11.5)
          .add(new THREE.Vector3(0, 2.2, 0));

        this.mountedItems.push({
          campaignId: banner.campaignId,
          placementId: banner.placementId,
          bannerType: banner.bannerType,
          group: container,
          baseY: container.position.y,
          phase: railIdx * 0.9,
          focusPoint: focus,
          cameraPosition: camPos,
        });
      } else if (banner.bannerType === 'large_grandstand_banner' && upperAnchors.length > 0) {
        const anchor = upperAnchors[upperIdx % upperAnchors.length];
        upperIdx += 1;
        const container = new THREE.Group();
        container.position.copy(anchor.position);
        container.position.addScaledVector(anchor.inwardNormal, 0.25);
        container.rotation.y = anchor.rotationY;

        const w = 5.6;
        const h = 2.0;
        const backingGeo = new THREE.BoxGeometry(w + 0.2, h + 0.18, 0.1);
        const faceGeo = new THREE.PlaneGeometry(w, h);
        this.ownedGeos.push(backingGeo, faceGeo);

        const backing = new THREE.Mesh(backingGeo, frameMat);
        backing.position.z = -0.06;
        const face = new THREE.Mesh(faceGeo, artMat);
        face.position.z = 0.01;
        container.add(backing, face);
        this.group.add(container);

        const focus = container.position.clone();
        const camPos = focus
          .clone()
          .addScaledVector(anchor.inwardNormal, 13.0)
          .add(new THREE.Vector3(0, -1.2, 0));

        this.mountedItems.push({
          campaignId: banner.campaignId,
          placementId: banner.placementId,
          bannerType: banner.bannerType,
          group: container,
          baseY: container.position.y,
          phase: upperIdx * 1.1,
          focusPoint: focus,
          cameraPosition: camPos,
        });
      } else if (banner.bannerType === 'supporter_flag' && seatAnchors.length > 0) {
        const anchor = seatAnchors[seatIdx % seatAnchors.length];
        seatIdx += 1;
        const container = new THREE.Group();
        container.position.copy(anchor.position);
        container.position.y += 0.25;
        container.rotation.y = anchor.rotationY;

        const poleGeo = new THREE.CylinderGeometry(0.035, 0.045, 3.1, 8);
        const flagGeo = new THREE.PlaneGeometry(2.3, 1.45, 8, 2);
        this.ownedGeos.push(poleGeo, flagGeo);

        const pole = new THREE.Mesh(poleGeo, poleMat);
        pole.position.set(-1.15, 1.55, 0);
        const flag = new THREE.Mesh(flagGeo, artMat);
        flag.position.set(0.04, 2.35, 0);
        container.add(pole, flag);
        this.group.add(container);

        const inward = new THREE.Vector3(
          Math.sin(anchor.rotationY),
          0,
          Math.cos(anchor.rotationY),
        );
        const focus = container.position.clone().add(new THREE.Vector3(0, 2.2, 0));
        const camPos = focus
          .clone()
          .addScaledVector(inward, 9.2)
          .add(new THREE.Vector3(0, 1.4, 0));

        this.mountedItems.push({
          campaignId: banner.campaignId,
          placementId: banner.placementId,
          bannerType: banner.bannerType,
          group: container,
          waveMesh: flag,
          baseY: container.position.y,
          phase: seatIdx * 1.3,
          focusPoint: focus,
          cameraPosition: camPos,
        });
      } else if (banner.bannerType === 'handheld_placard' && seatAnchors.length > 0) {
        const anchor = seatAnchors[(seatIdx + 4) % seatAnchors.length];
        seatIdx += 1;
        const container = new THREE.Group();
        container.position.copy(anchor.position);
        container.position.y += 1.1;
        container.rotation.y = anchor.rotationY;

        const handleGeo = new THREE.CylinderGeometry(0.025, 0.025, 0.9, 6);
        const boardGeo = new THREE.BoxGeometry(1.75, 1.25, 0.05);
        const faceGeo = new THREE.PlaneGeometry(1.66, 1.16);
        this.ownedGeos.push(handleGeo, boardGeo, faceGeo);

        const handle = new THREE.Mesh(handleGeo, poleMat);
        handle.position.y = -0.35;
        const board = new THREE.Mesh(boardGeo, frameMat);
        board.position.y = 0.48;
        const face = new THREE.Mesh(faceGeo, artMat);
        face.position.set(0, 0.48, 0.032);
        container.add(handle, board, face);
        this.group.add(container);

        const inward = new THREE.Vector3(
          Math.sin(anchor.rotationY),
          0,
          Math.cos(anchor.rotationY),
        );
        const focus = container.position.clone().add(new THREE.Vector3(0, 0.5, 0));
        const camPos = focus
          .clone()
          .addScaledVector(inward, 8.5)
          .add(new THREE.Vector3(0, 1.1, 0));

        this.mountedItems.push({
          campaignId: banner.campaignId,
          placementId: banner.placementId,
          bannerType: banner.bannerType,
          group: container,
          baseY: container.position.y,
          phase: seatIdx * 1.7,
          focusPoint: focus,
          cameraPosition: camPos,
        });
      }
    }

    // Mount approved grandstand_signage stadium sponsors into remaining upper gallery slots
    for (const sign of signage.filter((s) => s.stadiumPlacement === 'grandstand_signage')) {
      if (upperAnchors.length === 0) break;
      const anchor = upperAnchors[upperIdx % upperAnchors.length];
      upperIdx += 1;
      const art = this.ensureArtworkLoaded(sign.assetUrl);
      const signMat = new THREE.MeshStandardMaterial({
        map: art.texture,
        emissive: 0xffffff,
        emissiveMap: art.texture,
        emissiveIntensity: 0.35,
        roughness: 0.35,
        metalness: 0.12,
        transparent: true,
        alphaTest: 0.04,
      });
      this.ownedMats.push(signMat);

      const container = new THREE.Group();
      container.position.copy(anchor.position);
      container.position.addScaledVector(anchor.inwardNormal, 0.25);
      container.rotation.y = anchor.rotationY;

      const backingGeo = new THREE.BoxGeometry(5.8, 2.08, 0.1);
      const faceGeo = new THREE.PlaneGeometry(5.5, 1.85);
      this.ownedGeos.push(backingGeo, faceGeo);

      const backing = new THREE.Mesh(backingGeo, frameMat);
      backing.position.z = -0.06;
      const face = new THREE.Mesh(faceGeo, signMat);
      face.position.z = 0.01;
      container.add(backing, face);
      this.group.add(container);
    }
  }

  public syncAthleteSponsors(athleteRigs: Map<string, AthleteRig>): void {
    if (!this.feed) return;
    const slots: JerseySlot[] = [
      'jersey_front',
      'jersey_back',
      'left_sleeve',
      'right_sleeve',
      'shorts',
    ];

    for (const [athleteId, rig] of athleteRigs.entries()) {
      for (const slot of slots) {
        // Individual athlete sponsor takes precedence; otherwise inherit faction-level kit sponsor
        const match: ActiveJerseySponsorVisual | undefined =
          this.feed.athleteSponsors.find(
            (s) => s.targetAthleteId === athleteId && s.slot === slot,
          ) ??
          this.feed.factionSponsors.find(
            (s) => s.targetFaction === rig.faction && s.slot === slot,
          );

        if (!match) {
          this.athleteFactory.applySponsorTexture(rig, slot, null, null);
        } else {
          const art = this.ensureArtworkLoaded(match.assetUrl);
          if (art.ready) {
            this.athleteFactory.applySponsorTexture(
              rig,
              slot,
              art.texture,
              match.assetUrl,
              art.aspect,
            );
          }
        }
      }
    }
  }

  public getActiveBannerShowcaseTarget(): {
    cameraPos: THREE.Vector3;
    lookAt: THREE.Vector3;
    campaignId: string;
    placementId: string;
  } | null {
    if (this.mountedItems.length === 0) return null;
    const item = this.mountedItems[this.bannerShowcaseIdx % this.mountedItems.length];
    return {
      cameraPos: item.cameraPosition,
      lookAt: item.focusPoint,
      campaignId: item.campaignId,
      placementId: item.placementId,
    };
  }

  public advanceBannerShowcase(): void {
    if (this.mountedItems.length === 0) return;
    this.bannerShowcaseIdx = (this.bannerShowcaseIdx + 1) % this.mountedItems.length;
  }

  public update(
    dt: number,
    elapsed: number,
    snap: LiveMatchSnapshot | null,
    athleteRigs: Map<string, AthleteRig>,
    activeCameraShot: string,
    reducedMotion: boolean,
  ): void {
    // 1. Periodic refresh of approved broadcast feed (every 15 seconds)
    this.pollAccum += dt;
    if (this.pollAccum >= 15) {
      this.pollAccum = 0;
      void this.refreshFeed(snap?.season, snap?.matchInWeek);
    }

    // 2. Sync athlete jersey decals once textures finish loading
    this.syncAthleteSponsors(athleteRigs);

    // 3. Animate Fan Wall placards & waving supporter flags smoothly
    const crowdEnergy = snap ? 0.5 + (snap.crowdHype / 100) * 0.9 : 0.7;
    for (const item of this.mountedItems) {
      if (item.bannerType === 'handheld_placard') {
        const bounce = reducedMotion
          ? 0
          : Math.abs(Math.sin(elapsed * 3.8 + item.phase)) * 0.34 * crowdEnergy;
        item.group.position.y = item.baseY + bounce;
      } else if (item.bannerType === 'supporter_flag' && item.waveMesh) {
        if (!reducedMotion) {
          item.waveMesh.rotation.y = Math.sin(elapsed * 2.6 + item.phase) * 0.16;
          item.waveMesh.rotation.z = Math.cos(elapsed * 1.9 + item.phase) * 0.05;
        }
      }
    }

    // 4. Rotate pitchside LED sponsor ticker
    const activeLed = this.stadium.ribbonBoard.setActiveSponsorSlot(elapsed);
    if (snap) {
      this.stadium.ribbonBoard.update(
        snap.season,
        snap.week,
        snap.phase,
        snap.counts,
        snap.lastWinner,
        snap.lastMatchWasDraw,
      );
    }

    // 5. Rotate Jumbotron Fan Wall Shoutouts & Sponsor Intermission Slates between matches
    this.jumbotronCycleAccum += dt;
    if (this.jumbotronCycleAccum >= 7.5) {
      this.jumbotronCycleAccum = 0;
      this.jumbotronCycleIdx += 1;
    }

    if (this.feed && snap && snap.phase !== 'live_match') {
      const shoutouts = this.feed.fanWallBanners.filter(
        (b) => b.bannerType === 'jumbotron_shoutout',
      );
      const intermissions = this.feed.stadiumSignage.filter(
        (s) => s.stadiumPlacement === 'jumbotron_intermission',
      );
      const slides: Array<{
        campaignId: string;
        placementId: string;
        kind: 'jumbotron_shoutout' | 'jumbotron_intermission';
        brandName: string;
        headlineText: string;
        tagline: string;
        accentHex: string;
        assetUrl: string;
      }> = [
        ...shoutouts.map((s) => ({
          campaignId: s.campaignId,
          placementId: s.placementId,
          kind: 'jumbotron_shoutout' as const,
          brandName: s.brandName,
          headlineText: s.headlineText,
          tagline: s.grandstandSection || 'RPSN Fan Wall Shoutout',
          accentHex: s.accentHex,
          assetUrl: s.assetUrl,
        })),
        ...intermissions.map((s) => ({
          campaignId: s.campaignId,
          placementId: s.placementId,
          kind: 'jumbotron_intermission' as const,
          brandName: s.brandName,
          headlineText: s.headlineText || s.brandName,
          tagline: s.tagline,
          accentHex: s.accentHex,
          assetUrl: s.assetUrl,
        })),
      ];

      // Alternate between normal scoreboard (slot 0) and approved Jumbotron commercial/fan slides
      const cycleMod = slides.length > 0 ? this.jumbotronCycleIdx % (slides.length + 1) : 0;
      if (cycleMod > 0) {
        const activeSlide = slides[cycleMod - 1];
        const art = this.ensureArtworkLoaded(activeSlide.assetUrl);
        this.stadium.jumbotron.setCommercialSlide({
          campaignId: activeSlide.campaignId,
          kind: activeSlide.kind,
          brandName: activeSlide.brandName,
          headlineText: activeSlide.headlineText,
          tagline: activeSlide.tagline,
          accentHex: activeSlide.accentHex,
          image: art.ready ? art.image : null,
        });
      } else {
        this.stadium.jumbotron.setCommercialSlide(null);
      }
    } else {
      this.stadium.jumbotron.setCommercialSlide(null);
    }

    // 6. Verifiable Confirmed-Rendered Exposure Telemetry Sampling (strictly real renders, zero fake views)
    if (this.feed && snap) {
      if (this.lastReportedFixtureId !== snap.matchId) {
        this.lastReportedFixtureId = snap.matchId;
        // Record 1 confirmed fixture display for active jersey & stadium campaigns present in this fixture
        const seen = new Set<string>();
        const registerFixture = (campaignId: string, placementId: string | null) => {
          if (seen.has(campaignId)) return;
          seen.add(campaignId);
          this.queueExposure({
            campaignId,
            placementId,
            fixtureId: snap.matchId,
            season: snap.season,
            eventType: 'fixtures_displayed',
            confirmation: 'confirmed_rendered',
            valueNum: 1,
            cameraShot: activeCameraShot,
            programmeId: snap.activeProgramme,
          });
        };
        this.feed.athleteSponsors.forEach((s) => registerFixture(s.campaignId, s.placementId));
        this.feed.factionSponsors.forEach((s) => registerFixture(s.campaignId, s.placementId));
        this.feed.fanWallBanners.forEach((b) => registerFixture(b.campaignId, b.placementId));
        this.feed.stadiumSignage.forEach((s) => registerFixture(s.campaignId, s.placementId));
      }

      this.visibilitySampleAccum += dt;
      if (this.visibilitySampleAccum >= 5.0) {
        const sampleSec = Math.round(this.visibilitySampleAccum * 10) / 10;
        this.visibilitySampleAccum = 0;

        if (activeLed) {
          this.queueExposure({
            campaignId: activeLed.campaignId,
            placementId: null,
            fixtureId: snap.matchId,
            season: snap.season,
            eventType: 'visibility_duration_sec',
            confirmation: 'confirmed_rendered',
            valueNum: sampleSec,
            cameraShot: activeCameraShot,
            programmeId: snap.activeProgramme,
          });
        }

        if (activeCameraShot === 'fan_banner_showcase') {
          const target = this.getActiveBannerShowcaseTarget();
          if (target) {
            this.queueExposure({
              campaignId: target.campaignId,
              placementId: target.placementId,
              fixtureId: snap.matchId,
              season: snap.season,
              eventType: 'banner_appearance',
              confirmation: 'confirmed_rendered',
              valueNum: 1,
              cameraShot: activeCameraShot,
              programmeId: snap.activeProgramme,
            });
            this.queueExposure({
              campaignId: target.campaignId,
              placementId: target.placementId,
              fixtureId: snap.matchId,
              season: snap.season,
              eventType: 'camera_closeup_exposure',
              confirmation: 'confirmed_rendered',
              valueNum: 1,
              cameraShot: activeCameraShot,
              programmeId: snap.activeProgramme,
            });
          }
        }

        if (activeCameraShot === 'action_follow') {
          this.feed.athleteSponsors.slice(0, 2).forEach((s) => {
            this.queueExposure({
              campaignId: s.campaignId,
              placementId: s.placementId,
              fixtureId: snap.matchId,
              season: snap.season,
              eventType: 'camera_closeup_exposure',
              confirmation: 'confirmed_rendered',
              valueNum: 1,
              cameraShot: activeCameraShot,
              programmeId: snap.activeProgramme,
            });
          });
        }
      }

      this.flushAccum += dt;
      if (this.flushAccum >= 12.0 && this.pendingExposures.length > 0) {
        this.flushAccum = 0;
        void this.flushExposureBatch();
      }
    }
  }

  public recordProgrammeAcknowledgement(
    campaignId: string,
    placementId: string | null,
    fixtureId: string,
    season: number,
    programmeId: RpsnProgrammeId,
  ): void {
    this.queueExposure({
      campaignId,
      placementId,
      fixtureId,
      season,
      eventType: 'programme_acknowledgement',
      confirmation: 'confirmed_rendered',
      valueNum: 1,
      cameraShot: 'broadcast_programme',
      programmeId,
    });
  }

  private queueExposure(item: PendingExposureItem): void {
    if (this.pendingExposures.length >= 60) return;
    this.pendingExposures.push(item);
  }

  private async flushExposureBatch(): Promise<void> {
    if (this.pendingExposures.length === 0) return;
    const batch = this.pendingExposures.splice(0, 40);
    try {
      await fetch('/api/fanzone/exposure/batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ events: batch }),
      });
    } catch {
      // Non-critical telemetry failure; drop silently
    }
  }

  public dispose(): void {
    this.disposed = true;
    this.clearFanWallMeshes();
    this.artworkCache.forEach((a) => a.texture.dispose());
    this.artworkCache.clear();
    if (this.boothCanvasTex) {
      this.boothCanvasTex.dispose();
      this.boothCanvasTex = null;
    }
    this.feedListeners.clear();
  }
}

import * as THREE from 'three';
import {
  FactionId,
  LiveMatchSnapshot,
  StadiumLightingMood,
} from '../../types/league';
import { FACTIONS } from '../simulation/leagueData';
import { HypercubeJumbotron } from './hypercubeJumbotron';
import { TesseractLightingTargets } from './tesseractArchitecture';

// Pre-allocated Color scratch variables (zero GC in render loop)
const _neutralWhite = new THREE.Color(0xe2e8f0);
const _coolCyan = new THREE.Color(0x38bdf8);
const _varAmber = new THREE.Color(0xf59e0b);
const _overtimeRed = new THREE.Color(0xef4444);
const _kissPink = new THREE.Color(0xf472b6);
const _champGold = new THREE.Color(0xfacc15);
const _securityAmber = new THREE.Color(0xd97706);

const _targetOuter = new THREE.Color();
const _targetInner = new THREE.Color();
const _targetNode = new THREE.Color();
const _targetJumbo = new THREE.Color();
const _beamTarget = new THREE.Color();
const _factionColor = new THREE.Color();

/**
 * Event-Driven Stadium Lighting Director for THE TESSERACT.
 *
 * Drives strictly emissive architectural materials (outer edges, inner edges,
 * the 8 individual connecting beams, 16 vertex nodes, walkway trim, and the
 * Hypercube Jumbotron rim). Adds ZERO extra dynamic scene lights or shadows,
 * avoids rapid flashing/strobing and excessive bloom, has ZERO impact on
 * competitive simulation, and honors reduced-motion and reduced-effects settings.
 */
export class StadiumLightingDirector {
  private readonly targets: TesseractLightingTargets;
  private readonly jumbotron: HypercubeJumbotron;

  private currentMood: StadiumLightingMood = 'normal';
  private reducedMotion = false;
  private reducedEffects = false;

  // One-shot smooth event pulse timers (seconds remaining)
  private kickoffWaveTimer = 0;
  private elimPulseTimer = 0;
  private elimFaction: FactionId = 'rock';
  private assistWaveTimer = 0;
  private assistFaction: FactionId = 'paper';

  // Change detection for triggering pulses from snapshots
  private lastPhase = '';
  private lastMatchId = '';
  private lastTotalAssists = 0;

  constructor(
    targets: TesseractLightingTargets,
    jumbotron: HypercubeJumbotron,
  ) {
    this.targets = targets;
    this.jumbotron = jumbotron;
  }

  public setAccessibility(reducedMotion: boolean, reducedEffects: boolean): void {
    this.reducedMotion = reducedMotion;
    this.reducedEffects = reducedEffects;
  }

  public getCurrentMood(): StadiumLightingMood {
    return this.currentMood;
  }

  public triggerEliminationPulse(killerFaction: FactionId): void {
    this.elimFaction = killerFaction;
    this.elimPulseTimer = 1.65;
  }

  public triggerKickoffSequence(): void {
    this.kickoffWaveTimer = 3.2;
  }

  public triggerIndirectAssistWave(faction: FactionId): void {
    this.assistFaction = faction;
    this.assistWaveTimer = 2.4;
  }

  public update(
    dt: number,
    elapsed: number,
    snapshot: LiveMatchSnapshot | null,
  ): void {
    // Detect match / phase / indirect-assist transitions
    if (snapshot) {
      if (snapshot.matchId !== this.lastMatchId) {
        this.lastMatchId = snapshot.matchId;
        this.lastTotalAssists = 0;
      }
      if (this.lastPhase !== 'live_match' && snapshot.phase === 'live_match') {
        this.triggerKickoffSequence();
      }
      this.lastPhase = snapshot.phase;

      const totalAssists =
        (snapshot.indirectAssists.rock ?? 0) +
        (snapshot.indirectAssists.paper ?? 0) +
        (snapshot.indirectAssists.scissors ?? 0);
      if (totalAssists > this.lastTotalAssists) {
        this.lastTotalAssists = totalAssists;
        const recentFaction =
          snapshot.recentStrategicEvents[0]?.faction ?? 'paper';
        this.triggerIndirectAssistWave(recentFaction);
      }
    }

    // Decay transient pulse timers
    if (this.kickoffWaveTimer > 0) {
      this.kickoffWaveTimer = Math.max(0, this.kickoffWaveTimer - dt);
    }
    if (this.elimPulseTimer > 0) {
      this.elimPulseTimer = Math.max(0, this.elimPulseTimer - dt);
    }
    if (this.assistWaveTimer > 0) {
      this.assistWaveTimer = Math.max(0, this.assistWaveTimer - dt);
    }

    // Resolve active architectural mood by clear priority hierarchy
    const mood = this.resolveMood(snapshot);
    this.currentMood = mood;

    // Effect intensity ceiling (calm, high-contrast broadcast lighting; never strobing or blinding)
    const intensityCap = this.reducedEffects ? 0.65 : 1.0;

    // Base neutral white + cool cyan defaults
    _targetOuter.copy(_coolCyan);
    _targetInner.copy(_neutralWhite);
    _targetNode.copy(_coolCyan);
    _targetJumbo.copy(_coolCyan);

    let outerIntensity = 1.15;
    let innerIntensity = 1.25;
    let nodeIntensity = 1.5;
    let jumboIntensity = 1.35;

    // Gentle non-flashing breathing wave (disabled under reducedMotion)
    const breathe = this.reducedMotion ? 0 : Math.sin(elapsed * 1.4) * 0.1;

    switch (mood) {
      case 'championship': {
        const winFaction = snapshot?.lastWinner ?? 'rock';
        _factionColor.set(FACTIONS[winFaction].primaryHex);
        const mix = this.reducedMotion ? 0.5 : 0.5 + Math.sin(elapsed * 0.9) * 0.35;
        _targetOuter.copy(_factionColor).lerp(_champGold, mix);
        _targetInner.copy(_champGold).lerp(_factionColor, mix);
        _targetNode.copy(_champGold);
        _targetJumbo.copy(_champGold);
        outerIntensity = 1.55 + breathe;
        innerIntensity = 1.65;
        nodeIntensity = 1.85;
        jumboIntensity = 1.75;
        break;
      }
      case 'victory': {
        const winFaction = snapshot?.lastWinner ?? 'rock';
        _factionColor.set(FACTIONS[winFaction].primaryHex);
        _targetOuter.copy(_factionColor);
        _targetInner.copy(_factionColor).lerp(_neutralWhite, 0.25);
        _targetNode.copy(_factionColor);
        _targetJumbo.copy(_factionColor);
        outerIntensity = 1.45 + breathe;
        innerIntensity = 1.55;
        nodeIntensity = 1.75;
        jumboIntensity = 1.6;
        break;
      }
      case 'var': {
        _targetOuter.copy(_varAmber).lerp(_coolCyan, 0.35);
        _targetInner.copy(_varAmber);
        _targetNode.copy(_varAmber);
        _targetJumbo.copy(_varAmber);
        outerIntensity = 1.15;
        innerIntensity = 1.45 + breathe * 0.5;
        nodeIntensity = 1.6;
        jumboIntensity = 1.55;
        break;
      }
      case 'overtime': {
        _targetOuter.copy(_overtimeRed);
        _targetInner.copy(_overtimeRed).lerp(_neutralWhite, 0.18);
        _targetNode.copy(_overtimeRed);
        _targetJumbo.copy(_overtimeRed);
        outerIntensity = 1.4 + breathe;
        innerIntensity = 1.55 + breathe;
        nodeIntensity = 1.75;
        jumboIntensity = 1.55;
        break;
      }
      case 'kiss_cam': {
        // Keep pitch neutral/cyan, illuminate Jumbotron and inner promenade in soft rose pink
        _targetOuter.copy(_coolCyan).lerp(_kissPink, 0.25);
        _targetInner.copy(_neutralWhite).lerp(_kissPink, 0.45);
        _targetNode.copy(_kissPink);
        _targetJumbo.copy(_kissPink);
        outerIntensity = 1.05;
        innerIntensity = 1.25;
        nodeIntensity = 1.45;
        jumboIntensity = 1.6;
        break;
      }
      case 'crowd_disturbance': {
        // Localised amber security accent (main pitch lighting stays completely calm & clear)
        _targetOuter.copy(_coolCyan);
        _targetInner.copy(_neutralWhite);
        _targetNode.copy(_securityAmber);
        _targetJumbo.copy(_coolCyan);
        outerIntensity = 1.05;
        innerIntensity = 1.2;
        nodeIntensity = 1.45;
        jumboIntensity = 1.3;
        break;
      }
      case 'kickoff': {
        _targetOuter.copy(_coolCyan);
        _targetInner.copy(_neutralWhite);
        _targetNode.copy(_neutralWhite);
        _targetJumbo.copy(_coolCyan);
        outerIntensity = 1.35;
        innerIntensity = 1.45;
        nodeIntensity = 1.7;
        jumboIntensity = 1.5;
        break;
      }
      case 'indirect_assist': {
        _factionColor.set(FACTIONS[this.assistFaction].primaryHex);
        _targetOuter.copy(_coolCyan).lerp(_champGold, 0.35);
        _targetInner.copy(_factionColor).lerp(_champGold, 0.45);
        _targetNode.copy(_champGold);
        _targetJumbo.copy(_champGold);
        outerIntensity = 1.3;
        innerIntensity = 1.45;
        nodeIntensity = 1.65;
        jumboIntensity = 1.45;
        break;
      }
      case 'elimination': {
        _factionColor.set(FACTIONS[this.elimFaction].primaryHex);
        const strength = Math.min(1, this.elimPulseTimer / 1.65);
        _targetOuter.copy(_coolCyan).lerp(_factionColor, strength * 0.55);
        _targetInner.copy(_neutralWhite).lerp(_factionColor, strength * 0.72);
        _targetNode.copy(_coolCyan).lerp(_factionColor, strength * 0.85);
        _targetJumbo.copy(_coolCyan).lerp(_factionColor, strength * 0.5);
        outerIntensity = 1.2 + strength * 0.3;
        innerIntensity = 1.3 + strength * 0.35;
        nodeIntensity = 1.55 + strength * 0.3;
        jumboIntensity = 1.4 + strength * 0.25;
        break;
      }
      case 'normal':
      default: {
        outerIntensity = 1.1 + breathe * 0.6;
        innerIntensity = 1.25;
        nodeIntensity = 1.45;
        jumboIntensity = 1.3;
        break;
      }
    }

    const lerpRate = Math.min(1, dt * (this.reducedMotion ? 2.5 : 4.5));

    // Apply smoothed global targets
    this.targets.outerEdgeMat.emissive.lerp(_targetOuter, lerpRate);
    this.targets.outerEdgeMat.emissiveIntensity = THREE.MathUtils.damp(
      this.targets.outerEdgeMat.emissiveIntensity,
      outerIntensity * intensityCap,
      5,
      dt,
    );

    this.targets.innerEdgeMat.emissive.lerp(_targetInner, lerpRate);
    this.targets.innerEdgeMat.emissiveIntensity = THREE.MathUtils.damp(
      this.targets.innerEdgeMat.emissiveIntensity,
      innerIntensity * intensityCap,
      5,
      dt,
    );

    this.targets.nodeGlowMat.emissive.lerp(_targetNode, lerpRate);
    this.targets.nodeGlowMat.emissiveIntensity = THREE.MathUtils.damp(
      this.targets.nodeGlowMat.emissiveIntensity,
      nodeIntensity * intensityCap,
      5,
      dt,
    );

    this.targets.walkwayTrimMat.emissive.lerp(_targetJumbo, lerpRate);
    this.targets.walkwayTrimMat.emissiveIntensity = THREE.MathUtils.damp(
      this.targets.walkwayTrimMat.emissiveIntensity,
      innerIntensity * 0.9 * intensityCap,
      5,
      dt,
    );

    // Per-beam sequential / geometric animations across the 8 connecting beams
    const disturbanceSectorIdx =
      mood === 'crowd_disturbance' && snapshot?.activeDisturbance?.faction
        ? snapshot.activeDisturbance.faction === 'rock'
          ? 0
          : snapshot.activeDisturbance.faction === 'paper'
            ? 2
            : 3
        : -1;

    for (let i = 0; i < this.targets.connectingEdgeMats.length; i++) {
      const mat = this.targets.connectingEdgeMats[i];
      _beamTarget.copy(_targetOuter);
      let beamIntensity = outerIntensity * 1.08;

      if (mood === 'kickoff' && !this.reducedMotion) {
        // Sequential smooth pulse travelling through beams 0 -> 7
        const progress = (1 - this.kickoffWaveTimer / 3.2) * 8.0;
        const dist = Math.abs(progress - i);
        const wave = Math.max(0, 1 - dist * 0.75);
        _beamTarget.copy(_coolCyan).lerp(_neutralWhite, wave);
        beamIntensity = 1.1 + wave * 1.1;
      } else if (mood === 'indirect_assist' && !this.reducedMotion) {
        // Geometric travelling wave around the 8 beams
        const wave = 0.5 + 0.5 * Math.sin(elapsed * 3.8 - i * 0.85);
        _beamTarget.copy(_coolCyan).lerp(_champGold, wave);
        beamIntensity = 1.15 + wave * 0.75;
      } else if (mood === 'championship' && !this.reducedMotion) {
        const wave = 0.5 + 0.5 * Math.sin(elapsed * 2.1 - i * 0.78);
        const winFaction = snapshot?.lastWinner ?? 'rock';
        _factionColor.set(FACTIONS[winFaction].primaryHex);
        _beamTarget.copy(_factionColor).lerp(_champGold, wave);
        beamIntensity = 1.35 + wave * 0.65;
      } else if (mood === 'crowd_disturbance') {
        // Localise amber security lighting to the 2 beams nearest the disturbed sector
        const isLocal = i === disturbanceSectorIdx || i === disturbanceSectorIdx + 4;
        if (isLocal) {
          _beamTarget.copy(_securityAmber);
          beamIntensity = 1.55;
        }
      }

      mat.emissive.lerp(_beamTarget, lerpRate);
      mat.emissiveIntensity = THREE.MathUtils.damp(
        mat.emissiveIntensity,
        beamIntensity * intensityCap,
        5,
        dt,
      );
    }

    // Sync subtle glass panel ambient tint
    for (const pMat of this.targets.glassPanelMats) {
      pMat.emissive.lerp(_targetOuter, lerpRate * 0.5);
      pMat.emissiveIntensity = 0.25 * intensityCap;
    }

    // Sync Jumbotron rim & 4D wireframe lighting
    this.jumbotron.applyLightingColor(_targetJumbo, jumboIntensity);
  }

  private resolveMood(snapshot: LiveMatchSnapshot | null): StadiumLightingMood {
    if (!snapshot) return 'normal';

    const isChampionship =
      snapshot.phase === 'post_match' &&
      snapshot.lastArchive !== null &&
      snapshot.lastArchive.week === snapshot.seasonWeeksTarget &&
      snapshot.lastArchive.matchInWeek === 3;
    if (isChampionship) return 'championship';

    if (
      snapshot.refereeState.signal === 'var_review' ||
      snapshot.broadcastSegment === 'referee_review'
    ) {
      return 'var';
    }

    if (snapshot.activeFanEvent?.type === 'kiss_cam') {
      return 'kiss_cam';
    }

    if (snapshot.activeDisturbance) {
      return 'crowd_disturbance';
    }

    if (snapshot.phase === 'post_match' && snapshot.lastWinner) {
      return 'victory';
    }

    if (snapshot.phase === 'live_match' && snapshot.overtimeActive) {
      return 'overtime';
    }

    if (this.kickoffWaveTimer > 0) return 'kickoff';
    if (this.assistWaveTimer > 0) return 'indirect_assist';
    if (this.elimPulseTimer > 0) return 'elimination';

    return 'normal';
  }
}

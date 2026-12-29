import * as THREE from 'three';
import { FactionId, LiveAthleteState } from '../../types/league';
import type { JerseySlot } from '../../shared/fanzoneTypes';
import { FACTIONS } from '../simulation/leagueData';
import {
  disposeJerseyCache,
  getJerseyBadgeTexture,
} from './stadiumTextures';

export interface SponsorPatchSlot {
  mesh: THREE.Mesh;
  material: THREE.MeshStandardMaterial;
  baseWidth: number;
  baseHeight: number;
  appliedUrl: string | null;
}

export interface AthleteRig {
  root: THREE.Group;
  bodyGroup: THREE.Group;
  leftLeg: THREE.Group;
  rightLeg: THREE.Group;
  leftArm: THREE.Group;
  rightArm: THREE.Group;
  bladePivotL?: THREE.Object3D;
  bladePivotR?: THREE.Object3D;
  contactShadow: THREE.Mesh;
  fantasyHalo: THREE.Mesh;
  sponsorPatches: Record<JerseySlot, SponsorPatchSlot>;
  faction: FactionId;
  fallProgress: number;
}

interface SharedMaterials {
  darkJoint: THREE.MeshStandardMaterial;
  chromeSteel: THREE.MeshStandardMaterial;
  rockBasalt: THREE.MeshStandardMaterial;
  rockArmor: THREE.MeshStandardMaterial;
  rockGlow: THREE.MeshStandardMaterial;
  paperCeramic: THREE.MeshStandardMaterial;
  paperTrim: THREE.MeshStandardMaterial;
  paperGlow: THREE.MeshStandardMaterial;
  scissorsSteel: THREE.MeshStandardMaterial;
  scissorsCrimson: THREE.MeshStandardMaterial;
  scissorsGlow: THREE.MeshStandardMaterial;
  fantasyRingMat: THREE.MeshBasicMaterial;
  shadowMat: THREE.MeshBasicMaterial;
}

export class AthleteModelFactory {
  private mats: SharedMaterials;
  private legGeo = new THREE.CapsuleGeometry(0.11, 0.42, 4, 8);
  private bootGeo = new THREE.BoxGeometry(0.24, 0.14, 0.34);
  private headGeo = new THREE.OctahedronGeometry(0.24, 1);
  private haloGeo = new THREE.RingGeometry(0.76, 0.94, 24);
  private shadowGeo = new THREE.PlaneGeometry(1.7, 1.7);
  private patchPlaneGeo = new THREE.PlaneGeometry(1, 1);
  private ownedMaterials: THREE.Material[] = [];

  constructor(shadowTex: THREE.CanvasTexture) {
    this.mats = {
      darkJoint: new THREE.MeshStandardMaterial({
        color: 0x1e293b,
        roughness: 0.72,
        metalness: 0.25,
      }),
      chromeSteel: new THREE.MeshStandardMaterial({
        color: 0xe2e8f0,
        roughness: 0.18,
        metalness: 0.92,
      }),
      rockBasalt: new THREE.MeshStandardMaterial({
        color: 0x3f362e,
        roughness: 0.85,
        metalness: 0.1,
      }),
      rockArmor: new THREE.MeshStandardMaterial({
        color: FACTIONS.rock.colorInt,
        roughness: 0.46,
        metalness: 0.32,
      }),
      rockGlow: new THREE.MeshStandardMaterial({
        color: 0xfde68a,
        emissive: 0xf59e0b,
        emissiveIntensity: 1.4,
        roughness: 0.2,
        metalness: 0.1,
      }),
      paperCeramic: new THREE.MeshStandardMaterial({
        color: 0xf1f5f9,
        roughness: 0.28,
        metalness: 0.12,
      }),
      paperTrim: new THREE.MeshStandardMaterial({
        color: FACTIONS.paper.colorInt,
        roughness: 0.34,
        metalness: 0.45,
      }),
      paperGlow: new THREE.MeshStandardMaterial({
        color: 0xbae6fd,
        emissive: 0x38bdf8,
        emissiveIntensity: 1.4,
        roughness: 0.18,
        metalness: 0.2,
      }),
      scissorsSteel: new THREE.MeshStandardMaterial({
        color: 0x94a3b8,
        roughness: 0.22,
        metalness: 0.88,
      }),
      scissorsCrimson: new THREE.MeshStandardMaterial({
        color: FACTIONS.scissors.colorInt,
        roughness: 0.38,
        metalness: 0.42,
      }),
      scissorsGlow: new THREE.MeshStandardMaterial({
        color: 0xfecdd3,
        emissive: 0xf43f5e,
        emissiveIntensity: 1.45,
        roughness: 0.2,
        metalness: 0.2,
      }),
      fantasyRingMat: new THREE.MeshBasicMaterial({
        color: 0x34d399,
        transparent: true,
        opacity: 0.85,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
      shadowMat: new THREE.MeshBasicMaterial({
        map: shadowTex,
        transparent: true,
        opacity: 0.55,
        depthWrite: false,
      }),
    };
  }

  private createSponsorPatchMesh(
    baseWidth: number,
    baseHeight: number,
  ): SponsorPatchSlot {
    const material = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.42,
      metalness: 0.08,
      transparent: true,
      alphaTest: 0.04,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    this.ownedMaterials.push(material);
    const mesh = new THREE.Mesh(this.patchPlaneGeo, material);
    mesh.scale.set(baseWidth, baseHeight, 1);
    mesh.visible = false;
    mesh.renderOrder = 3;
    return {
      mesh,
      material,
      baseWidth,
      baseHeight,
      appliedUrl: null,
    };
  }

  public applySponsorTexture(
    rig: AthleteRig,
    slot: JerseySlot,
    texture: THREE.Texture | null,
    urlKey: string | null,
    aspectRatio = 2.0,
  ): void {
    const patch = rig.sponsorPatches[slot];
    if (!patch) return;
    if (patch.appliedUrl === urlKey && Boolean(patch.material.map) === Boolean(texture)) {
      return;
    }
    patch.appliedUrl = urlKey;
    patch.material.map = texture;
    patch.material.needsUpdate = true;

    if (!texture) {
      patch.mesh.visible = false;
      return;
    }

    // Preserve natural logo aspect ratio inside the slot bounding box without stretching
    const safeAspect = Math.max(0.35, Math.min(4.0, aspectRatio || 1.0));
    const slotAspect = patch.baseWidth / patch.baseHeight;
    let drawW = patch.baseWidth;
    let drawH = patch.baseHeight;
    if (safeAspect > slotAspect) {
      drawH = patch.baseWidth / safeAspect;
    } else {
      drawW = patch.baseHeight * safeAspect;
    }
    patch.mesh.scale.set(drawW, drawH, 1);
    patch.mesh.visible = true;
  }

  public createAthleteRig(
    faction: FactionId,
    jerseyNumber: number,
    castShadow: boolean,
  ): AthleteRig {
    const root = new THREE.Group();
    const bodyGroup = new THREE.Group();
    root.add(bodyGroup);

    // Grounded contact shadow plane (offset +0.025 to prevent Z-fighting)
    const contactShadow = new THREE.Mesh(this.shadowGeo, this.mats.shadowMat);
    contactShadow.rotation.x = -Math.PI / 2;
    contactShadow.position.y = 0.025;
    root.add(contactShadow);

    // Fantasy Roster Highlight Ring (hidden unless athlete is on user's fantasy roster)
    const fantasyHalo = new THREE.Mesh(this.haloGeo, this.mats.fantasyRingMat);
    fantasyHalo.rotation.x = -Math.PI / 2;
    fantasyHalo.position.y = 0.04;
    fantasyHalo.visible = false;
    root.add(fantasyHalo);

    // Legs (pivoted at hip y = 0.72)
    const leftLeg = this.buildLeg(faction, castShadow);
    leftLeg.position.set(-0.2, 0.72, 0);
    const rightLeg = this.buildLeg(faction, castShadow);
    rightLeg.position.set(0.2, 0.72, 0);
    bodyGroup.add(leftLeg, rightLeg);

    // Jersey number badge material (front chest & rear upper back — never obscured by sponsors)
    const jerseyTex = getJerseyBadgeTexture(faction, jerseyNumber);
    const jerseyMat = new THREE.MeshStandardMaterial({
      map: jerseyTex,
      roughness: 0.5,
      metalness: 0.15,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
    this.ownedMaterials.push(jerseyMat);

    // 5 Surface-aligned sponsor decal slots (attached directly to bodyGroup, arms, and thigh)
    const sponsorPatches: Record<JerseySlot, SponsorPatchSlot> = {
      jersey_front: this.createSponsorPatchMesh(0.42, 0.18),
      jersey_back: this.createSponsorPatchMesh(0.42, 0.17),
      left_sleeve: this.createSponsorPatchMesh(0.2, 0.16),
      right_sleeve: this.createSponsorPatchMesh(0.2, 0.16),
      shorts: this.createSponsorPatchMesh(0.22, 0.12),
    };

    let leftArm: THREE.Group;
    let rightArm: THREE.Group;
    let bladePivotL: THREE.Object3D | undefined;
    let bladePivotR: THREE.Object3D | undefined;

    if (faction === 'rock') {
      // ROCK: Heavy armored basalt juggernaut (8+ composite parts)
      const torso = new THREE.Mesh(
        new THREE.CylinderGeometry(0.42, 0.34, 0.74, 6),
        this.mats.rockBasalt,
      );
      torso.position.y = 1.12;
      torso.castShadow = castShadow;
      bodyGroup.add(torso);

      const chestPlate = new THREE.Mesh(
        new THREE.BoxGeometry(0.68, 0.54, 0.44),
        this.mats.rockArmor,
      );
      chestPlate.position.set(0, 1.16, 0.06);
      chestPlate.castShadow = castShadow;
      bodyGroup.add(chestPlate);

      // Front squad number sits upper-chest; front sponsor sits cleanly below on lower chest plate
      const badge = new THREE.Mesh(new THREE.PlaneGeometry(0.26, 0.26), jerseyMat);
      badge.position.set(0, 1.29, 0.292);
      bodyGroup.add(badge);

      sponsorPatches.jersey_front.mesh.position.set(0, 1.03, 0.295);
      bodyGroup.add(sponsorPatches.jersey_front.mesh);

      // Rear squad number upper back; rear sponsor cleanly below squad number
      const backBadge = new THREE.Mesh(new THREE.PlaneGeometry(0.28, 0.28), jerseyMat);
      backBadge.position.set(0, 1.28, -0.37);
      backBadge.rotation.y = Math.PI;
      bodyGroup.add(backBadge);

      sponsorPatches.jersey_back.mesh.position.set(0, 1.01, -0.36);
      sponsorPatches.jersey_back.mesh.rotation.y = Math.PI;
      bodyGroup.add(sponsorPatches.jersey_back.mesh);

      // Angular granite shoulder pauldrons
      const pauldronGeo = new THREE.DodecahedronGeometry(0.26, 0);
      const pL = new THREE.Mesh(pauldronGeo, this.mats.rockBasalt);
      pL.position.set(-0.48, 1.38, 0);
      pL.castShadow = castShadow;
      const pR = new THREE.Mesh(pauldronGeo, this.mats.rockBasalt);
      pR.position.set(0.48, 1.38, 0);
      pR.castShadow = castShadow;
      bodyGroup.add(pL, pR);

      // Helmet + amber glowing visor
      const helm = new THREE.Mesh(
        new THREE.DodecahedronGeometry(0.27, 0),
        this.mats.rockArmor,
      );
      helm.position.set(0, 1.66, 0);
      helm.castShadow = castShadow;
      const visor = new THREE.Mesh(
        new THREE.BoxGeometry(0.34, 0.09, 0.16),
        this.mats.rockGlow,
      );
      visor.position.set(0, 1.68, 0.18);
      bodyGroup.add(helm, visor);

      // Heavy gauntlet arms
      leftArm = this.buildRockArm(castShadow);
      leftArm.position.set(-0.52, 1.32, 0);
      rightArm = this.buildRockArm(castShadow);
      rightArm.position.set(0.52, 1.32, 0);
      bodyGroup.add(leftArm, rightArm);

      sponsorPatches.left_sleeve.mesh.position.set(-0.145, -0.22, 0);
      sponsorPatches.left_sleeve.mesh.rotation.y = -Math.PI / 2;
      leftArm.add(sponsorPatches.left_sleeve.mesh);

      sponsorPatches.right_sleeve.mesh.position.set(0.145, -0.22, 0);
      sponsorPatches.right_sleeve.mesh.rotation.y = Math.PI / 2;
      rightArm.add(sponsorPatches.right_sleeve.mesh);
    } else if (faction === 'paper') {
      // PAPER: Tall aerodynamic origami syndicate sentinel (8+ composite parts)
      const torso = new THREE.Mesh(
        new THREE.CylinderGeometry(0.3, 0.36, 0.84, 4),
        this.mats.paperCeramic,
      );
      torso.rotation.y = Math.PI / 4;
      torso.position.y = 1.16;
      torso.castShadow = castShadow;
      bodyGroup.add(torso);

      // Origami angled shoulder collar & cape fin
      const capeFin = new THREE.Mesh(
        new THREE.BoxGeometry(0.68, 0.78, 0.06),
        this.mats.paperCeramic,
      );
      capeFin.position.set(0, 1.18, -0.26);
      capeFin.rotation.x = 0.22;
      capeFin.castShadow = castShadow;
      bodyGroup.add(capeFin);

      const trimStripe = new THREE.Mesh(
        new THREE.BoxGeometry(0.72, 0.14, 0.1),
        this.mats.paperTrim,
      );
      trimStripe.position.set(0, 1.46, -0.18);
      bodyGroup.add(trimStripe);

      const badge = new THREE.Mesh(new THREE.PlaneGeometry(0.25, 0.25), jerseyMat);
      badge.position.set(0, 1.31, 0.255);
      bodyGroup.add(badge);

      sponsorPatches.jersey_front.mesh.position.set(0, 1.04, 0.275);
      bodyGroup.add(sponsorPatches.jersey_front.mesh);

      // Rear squad number + sponsor below number aligned with angled capeFin surface
      const backBadge = new THREE.Mesh(new THREE.PlaneGeometry(0.26, 0.26), jerseyMat);
      backBadge.position.set(0, 1.32, -0.285);
      backBadge.rotation.set(-0.22, Math.PI, 0);
      bodyGroup.add(backBadge);

      sponsorPatches.jersey_back.mesh.position.set(0, 1.01, -0.355);
      sponsorPatches.jersey_back.mesh.rotation.set(-0.22, Math.PI, 0);
      bodyGroup.add(sponsorPatches.jersey_back.mesh);

      // Crested aerodynamic helm
      const helm = new THREE.Mesh(this.headGeo, this.mats.paperCeramic);
      helm.scale.set(0.92, 1.12, 1.05);
      helm.position.set(0, 1.72, 0);
      helm.castShadow = castShadow;
      const crest = new THREE.Mesh(
        new THREE.BoxGeometry(0.08, 0.28, 0.42),
        this.mats.paperTrim,
      );
      crest.position.set(0, 1.9, -0.04);
      const visor = new THREE.Mesh(
        new THREE.BoxGeometry(0.32, 0.08, 0.14),
        this.mats.paperGlow,
      );
      visor.position.set(0, 1.72, 0.17);
      bodyGroup.add(helm, crest, visor);

      // Forearm kite-shield wings
      leftArm = this.buildPaperArm(-1, castShadow);
      leftArm.position.set(-0.42, 1.38, 0);
      rightArm = this.buildPaperArm(1, castShadow);
      rightArm.position.set(0.42, 1.38, 0);
      bodyGroup.add(leftArm, rightArm);

      sponsorPatches.left_sleeve.mesh.position.set(-0.11, -0.22, 0);
      sponsorPatches.left_sleeve.mesh.rotation.y = -Math.PI / 2;
      leftArm.add(sponsorPatches.left_sleeve.mesh);

      sponsorPatches.right_sleeve.mesh.position.set(0.11, -0.22, 0);
      sponsorPatches.right_sleeve.mesh.rotation.y = Math.PI / 2;
      rightArm.add(sponsorPatches.right_sleeve.mesh);
    } else {
      // SCISSORS: Sleek metallic crimson shear striker with articulated twin blades
      const torso = new THREE.Mesh(
        new THREE.CylinderGeometry(0.34, 0.24, 0.76, 6),
        this.mats.scissorsCrimson,
      );
      torso.position.y = 1.14;
      torso.castShadow = castShadow;
      bodyGroup.add(torso);

      const spineFin = new THREE.Mesh(
        new THREE.ConeGeometry(0.16, 0.54, 4),
        this.mats.scissorsSteel,
      );
      spineFin.position.set(0, 1.34, -0.24);
      spineFin.rotation.x = -0.6;
      bodyGroup.add(spineFin);

      const badge = new THREE.Mesh(new THREE.PlaneGeometry(0.24, 0.24), jerseyMat);
      badge.position.set(0, 1.28, 0.295);
      bodyGroup.add(badge);

      sponsorPatches.jersey_front.mesh.position.set(0, 1.03, 0.265);
      bodyGroup.add(sponsorPatches.jersey_front.mesh);

      const backBadge = new THREE.Mesh(new THREE.PlaneGeometry(0.24, 0.24), jerseyMat);
      backBadge.position.set(0, 1.24, -0.32);
      backBadge.rotation.y = Math.PI;
      bodyGroup.add(backBadge);

      sponsorPatches.jersey_back.mesh.position.set(0, 0.99, -0.29);
      sponsorPatches.jersey_back.mesh.rotation.y = Math.PI;
      bodyGroup.add(sponsorPatches.jersey_back.mesh);

      // Sharp twin-fin visor helmet
      const helm = new THREE.Mesh(this.headGeo, this.mats.scissorsSteel);
      helm.scale.set(0.95, 1.0, 1.15);
      helm.position.set(0, 1.66, 0);
      helm.castShadow = castShadow;
      const visor = new THREE.Mesh(
        new THREE.BoxGeometry(0.34, 0.08, 0.15),
        this.mats.scissorsGlow,
      );
      visor.position.set(0, 1.66, 0.19);
      bodyGroup.add(helm, visor);

      // Articulated twin-blade shear arms
      const builtL = this.buildScissorsArm(castShadow);
      leftArm = builtL.arm;
      bladePivotL = builtL.bladePivot;
      leftArm.position.set(-0.42, 1.34, 0);

      const builtR = this.buildScissorsArm(castShadow);
      rightArm = builtR.arm;
      bladePivotR = builtR.bladePivot;
      rightArm.position.set(0.42, 1.34, 0);

      bodyGroup.add(leftArm, rightArm);

      sponsorPatches.left_sleeve.mesh.position.set(-0.105, -0.21, 0);
      sponsorPatches.left_sleeve.mesh.rotation.y = -Math.PI / 2;
      leftArm.add(sponsorPatches.left_sleeve.mesh);

      sponsorPatches.right_sleeve.mesh.position.set(0.105, -0.21, 0);
      sponsorPatches.right_sleeve.mesh.rotation.y = Math.PI / 2;
      rightArm.add(sponsorPatches.right_sleeve.mesh);
    }

    // Shorts sponsor attached cleanly to the right upper thigh (moves naturally with leg stride)
    sponsorPatches.shorts.mesh.position.set(0.05, -0.18, 0.13);
    sponsorPatches.shorts.mesh.rotation.y = 0.28;
    rightLeg.add(sponsorPatches.shorts.mesh);

    return {
      root,
      bodyGroup,
      leftLeg,
      rightLeg,
      leftArm,
      rightArm,
      bladePivotL,
      bladePivotR,
      contactShadow,
      fantasyHalo,
      sponsorPatches,
      faction,
      fallProgress: 0,
    };
  }

  private buildLeg(faction: FactionId, castShadow: boolean): THREE.Group {
    const g = new THREE.Group();
    const legMat =
      faction === 'rock'
        ? this.mats.rockBasalt
        : faction === 'paper'
          ? this.mats.paperTrim
          : this.mats.darkJoint;

    const limb = new THREE.Mesh(this.legGeo, legMat);
    limb.position.y = -0.34;
    limb.castShadow = castShadow;
    g.add(limb);

    const boot = new THREE.Mesh(this.bootGeo, this.mats.darkJoint);
    boot.position.set(0, -0.65, 0.05);
    boot.castShadow = castShadow;
    g.add(boot);
    return g;
  }

  private buildRockArm(castShadow: boolean): THREE.Group {
    const g = new THREE.Group();
    const upper = new THREE.Mesh(
      new THREE.CylinderGeometry(0.11, 0.13, 0.44, 6),
      this.mats.darkJoint,
    );
    upper.position.y = -0.22;
    g.add(upper);

    // Oversized faceted stone gauntlet fist
    const fist = new THREE.Mesh(
      new THREE.DodecahedronGeometry(0.24, 0),
      this.mats.rockArmor,
    );
    fist.position.set(0, -0.52, 0.1);
    fist.castShadow = castShadow;
    g.add(fist);
    return g;
  }

  private buildPaperArm(side: number, castShadow: boolean): THREE.Group {
    const g = new THREE.Group();
    const upper = new THREE.Mesh(
      new THREE.CylinderGeometry(0.08, 0.09, 0.44, 6),
      this.mats.paperCeramic,
    );
    upper.position.y = -0.22;
    g.add(upper);

    // Forearm kite-shield sheet
    const shield = new THREE.Mesh(
      new THREE.BoxGeometry(0.06, 0.64, 0.44),
      this.mats.paperCeramic,
    );
    shield.position.set(side * 0.12, -0.44, 0.14);
    shield.rotation.y = side * 0.25;
    shield.castShadow = castShadow;
    g.add(shield);

    const edgeGlow = new THREE.Mesh(
      new THREE.BoxGeometry(0.075, 0.66, 0.06),
      this.mats.paperGlow,
    );
    edgeGlow.position.set(side * 0.12, -0.44, 0.36);
    edgeGlow.rotation.y = side * 0.25;
    g.add(edgeGlow);
    return g;
  }

  private buildScissorsArm(castShadow: boolean): {
    arm: THREE.Group;
    bladePivot: THREE.Object3D;
  } {
    const g = new THREE.Group();
    const upper = new THREE.Mesh(
      new THREE.CylinderGeometry(0.085, 0.085, 0.42, 6),
      this.mats.scissorsCrimson,
    );
    upper.position.y = -0.21;
    g.add(upper);

    // Fixed lower blade
    const bladeA = new THREE.Mesh(
      new THREE.BoxGeometry(0.04, 0.11, 0.72),
      this.mats.chromeSteel,
    );
    bladeA.position.set(0, -0.46, 0.34);
    bladeA.castShadow = castShadow;
    g.add(bladeA);

    // Articulated upper snapping shear blade
    const bladePivot = new THREE.Group();
    bladePivot.position.set(0, -0.46, 0.06);
    const bladeB = new THREE.Mesh(
      new THREE.BoxGeometry(0.04, 0.11, 0.72),
      this.mats.chromeSteel,
    );
    bladeB.position.set(0.03, 0, 0.28);
    bladeB.castShadow = castShadow;
    bladePivot.add(bladeB);
    g.add(bladePivot);

    return { arm: g, bladePivot };
  }

  public syncAthleteRig(
    rig: AthleteRig,
    state: LiveAthleteState,
    isFantasyDrafted: boolean,
    dt: number,
  ): void {
    rig.root.position.set(state.x, 0, state.z);
    rig.root.rotation.y = state.facing;

    if (state.alive) {
      rig.fallProgress = 0;
      rig.root.visible = true;
      rig.bodyGroup.rotation.set(0, 0, 0);
      rig.bodyGroup.position.y = 0;
      rig.contactShadow.visible = true;
      rig.fantasyHalo.visible = isFantasyDrafted;

      const speed = Math.hypot(state.vx, state.vz);
      const strideAmp = Math.min(0.85, speed * 0.095);
      const s = Math.sin(state.stridePhase);

      rig.leftLeg.rotation.x = s * strideAmp;
      rig.rightLeg.rotation.x = -s * strideAmp;

      // Forward athletic lean + bounce
      rig.bodyGroup.rotation.x = Math.min(0.28, speed * 0.028);
      rig.bodyGroup.position.y = Math.abs(Math.cos(state.stridePhase)) * 0.085;

      // Arms swing or lunge on elimination
      if (state.attackAnim > 0.05) {
        const lunge = Math.sin(state.attackAnim * Math.PI);
        rig.leftArm.rotation.x = -1.25 * lunge;
        rig.rightArm.rotation.x = -1.35 * lunge;
      } else {
        rig.leftArm.rotation.x = -s * strideAmp * 0.75 - 0.35;
        rig.rightArm.rotation.x = s * strideAmp * 0.75 - 0.35;
      }

      // Snapping blades for Scissors athletes
      if (rig.bladePivotL && rig.bladePivotR) {
        const snap =
          state.attackAnim > 0.05
            ? Math.abs(Math.sin(state.attackAnim * Math.PI * 3)) * 0.45
            : 0.14 + Math.abs(s) * 0.14;
        rig.bladePivotL.rotation.x = -snap;
        rig.bladePivotR.rotation.x = -snap;
      }
    } else {
      // Smooth elimination tumble & fade-out
      rig.fantasyHalo.visible = false;
      rig.fallProgress = Math.min(1, rig.fallProgress + dt * 2.1);
      if (rig.fallProgress >= 1) {
        rig.root.visible = false;
      } else {
        rig.root.visible = true;
        const p = rig.fallProgress;
        rig.bodyGroup.rotation.x = -p * (Math.PI * 0.52);
        rig.bodyGroup.position.y = Math.sin(p * Math.PI) * 0.7 - p * 0.35;
        rig.contactShadow.visible = p < 0.7;
      }
    }
  }

  public dispose(): void {
    this.legGeo.dispose();
    this.bootGeo.dispose();
    this.headGeo.dispose();
    this.haloGeo.dispose();
    this.shadowGeo.dispose();
    this.patchPlaneGeo.dispose();
    Object.values(this.mats).forEach((m) => m.dispose());
    this.ownedMaterials.forEach((m) => m.dispose());
    this.ownedMaterials = [];
    disposeJerseyCache();
  }
}

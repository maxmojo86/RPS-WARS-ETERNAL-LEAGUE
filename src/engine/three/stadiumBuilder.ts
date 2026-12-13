import * as THREE from 'three';
import { CommentatorId, FactionId } from '../../types/league';
import { ARENA_HALF_D, ARENA_HALF_W } from '../simulation/battleSim';
import { FACTIONS } from '../simulation/leagueData';
import {
  createDeskLogoTexture,
  createTurfTexture,
  DynamicRibbonBoard,
} from './stadiumTextures';

export interface CommentatorRig {
  id: CommentatorId;
  root: THREE.Group;
  upperBody: THREE.Group;
  head: THREE.Group;
  leftArm: THREE.Group;
  rightArm: THREE.Group;
  tallyLight: THREE.Mesh;
  tallyMat: THREE.MeshStandardMaterial;
  baseX: number;
}

export interface StadiumResources {
  group: THREE.Group;
  ribbonBoard: DynamicRibbonBoard;
  crowdMesh: THREE.InstancedMesh;
  crowdBasePositions: Float32Array;
  crowdPhases: Float32Array;
  overtimeRing: THREE.Mesh;
  commentators: Record<CommentatorId, CommentatorRig>;
  boothWorldCenter: THREE.Vector3;
  dispose: () => void;
}

const _dummy = new THREE.Object3D();

export function buildChampionshipStadium(
  maxAnisotropy: number,
  isSoftwareGl: boolean,
): StadiumResources {
  const group = new THREE.Group();
  const disposables: Array<{ dispose: () => void }> = [];

  // 1. Vast outer stadium plaza & twilight ground (no floating-in-void floor!)
  const outerGroundGeo = new THREE.CircleGeometry(210, 48);
  const outerGroundMat = new THREE.MeshStandardMaterial({
    color: 0x0b1220,
    roughness: 0.94,
    metalness: 0.05,
  });
  const outerGround = new THREE.Mesh(outerGroundGeo, outerGroundMat);
  outerGround.rotation.x = -Math.PI / 2;
  outerGround.position.y = -0.18;
  outerGround.receiveShadow = true;
  group.add(outerGround);
  disposables.push(outerGroundGeo, outerGroundMat);

  // Inner concrete apron surrounding pitch
  const apronGeo = new THREE.BoxGeometry(ARENA_HALF_W * 2 + 12, 0.24, ARENA_HALF_D * 2 + 12);
  const apronMat = new THREE.MeshStandardMaterial({
    color: 0x1a2436,
    roughness: 0.85,
    metalness: 0.12,
  });
  const apron = new THREE.Mesh(apronGeo, apronMat);
  apron.position.y = -0.12;
  apron.receiveShadow = true;
  group.add(apron);
  disposables.push(apronGeo, apronMat);

  // 2. Main Championship Turf Pitch (y = 0)
  const turfTex = createTurfTexture(maxAnisotropy);
  const turfGeo = new THREE.PlaneGeometry(ARENA_HALF_W * 2, ARENA_HALF_D * 2);
  const turfMat = new THREE.MeshStandardMaterial({
    map: turfTex,
    roughness: 0.86,
    metalness: 0.04,
  });
  const turf = new THREE.Mesh(turfGeo, turfMat);
  turf.rotation.x = -Math.PI / 2;
  turf.position.y = 0.0;
  turf.receiveShadow = true;
  group.add(turf);
  disposables.push(turfTex, turfGeo, turfMat);

  // Overtime Shrinking Laser Ring (hidden until overtime activates)
  const otGeo = new THREE.RingGeometry(0.96, 1.0, 64);
  const otMat = new THREE.MeshBasicMaterial({
    color: 0xf59e0b,
    transparent: true,
    opacity: 0.85,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const overtimeRing = new THREE.Mesh(otGeo, otMat);
  overtimeRing.rotation.x = -Math.PI / 2;
  overtimeRing.position.y = 0.05;
  overtimeRing.visible = false;
  group.add(overtimeRing);
  disposables.push(otGeo, otMat);

  // 3. Perimeter LED Ribbon Boards
  const ribbonBoard = new DynamicRibbonBoard(maxAnisotropy);
  const ribbonMat = new THREE.MeshStandardMaterial({
    map: ribbonBoard.texture,
    emissive: 0xffffff,
    emissiveMap: ribbonBoard.texture,
    emissiveIntensity: 0.72,
    roughness: 0.3,
    metalness: 0.1,
  });
  disposables.push(ribbonMat);

  const wallH = 1.45;
  const northSouthGeo = new THREE.BoxGeometry(ARENA_HALF_W * 2 + 2.4, wallH, 0.5);
  const eastWestGeo = new THREE.BoxGeometry(0.5, wallH, ARENA_HALF_D * 2 + 2.4);
  disposables.push(northSouthGeo, eastWestGeo);

  const wallN = new THREE.Mesh(northSouthGeo, ribbonMat);
  wallN.position.set(0, wallH / 2, -ARENA_HALF_D - 1.2);
  const wallS = new THREE.Mesh(northSouthGeo, ribbonMat);
  wallS.position.set(0, wallH / 2, ARENA_HALF_D + 1.2);
  const wallE = new THREE.Mesh(eastWestGeo, ribbonMat);
  wallE.position.set(ARENA_HALF_W + 1.2, wallH / 2, 0);
  const wallW = new THREE.Mesh(eastWestGeo, ribbonMat);
  wallW.position.set(-ARENA_HALF_W - 1.2, wallH / 2, 0);
  group.add(wallN, wallS, wallE, wallW);

  // 4. Multi-Tier Stadium Stands (4 Sides, stepped grandstands + steel canopy arches)
  const concreteMat = new THREE.MeshStandardMaterial({
    color: 0x1e293b,
    roughness: 0.88,
    metalness: 0.15,
  });
  const steelMat = new THREE.MeshStandardMaterial({
    color: 0x334155,
    roughness: 0.35,
    metalness: 0.78,
  });
  const roofMat = new THREE.MeshStandardMaterial({
    color: 0x162032,
    roughness: 0.55,
    metalness: 0.45,
  });
  disposables.push(concreteMat, steelMat, roofMat);

  const tierCount = 6;
  const crowdSlots: Array<{ x: number; y: number; z: number; faction: FactionId }> = [];

  // Helper to build stepped stands along each side
  const buildStandSide = (
    side: 'north' | 'south' | 'east' | 'west',
    factionZone: FactionId,
  ) => {
    const isNS = side === 'north' || side === 'south';
    const length = isNS ? ARENA_HALF_W * 2 + 4 : ARENA_HALF_D * 2 + 4;
    const sign = side === 'south' || side === 'east' ? 1 : -1;
    const baseDist = (isNS ? ARENA_HALF_D : ARENA_HALF_W) + 3.2;

    for (let t = 0; t < tierCount; t++) {
      // Leave clean opening in upper center of North stand for Broadcast Booth
      const stepW = isNS ? length : 2.1;
      const stepD = isNS ? 2.1 : length;
      const stepH = 1.25;
      const y = stepH * (t + 0.5) + 0.3;
      const dist = baseDist + t * 2.15;

      const geo = new THREE.BoxGeometry(stepW, stepH, stepD);
      const mesh = new THREE.Mesh(geo, concreteMat);
      mesh.position.set(isNS ? 0 : sign * dist, y, isNS ? sign * dist : 0);
      mesh.receiveShadow = true;
      group.add(mesh);
      disposables.push(geo);

      // Populate fan seating slots on this tier
      const seatsOnRow = isNS ? 22 : 14;
      for (let s = 0; s < seatsOnRow; s++) {
        const frac = (s + 0.5) / seatsOnRow - 0.5;
        const along = frac * (length - 4);
        // Keep central booth area clear on North top tiers
        if (side === 'north' && t >= 2 && Math.abs(along) < 8.5) continue;

        const sx = isNS ? along : sign * dist;
        const sz = isNS ? sign * dist : along;
        const sy = y + stepH * 0.5 + 0.42;

        // Mostly local section faction + mixed neutral fans
        const fPick: FactionId =
          Math.random() < 0.68
            ? factionZone
            : (['rock', 'paper', 'scissors'][Math.floor(Math.random() * 3)] as FactionId);
        crowdSlots.push({ x: sx, y: sy, z: sz, faction: fPick });
      }
    }

    // Back wall + cantilevered roof canopy
    const backDist = baseDist + tierCount * 2.15 + 0.8;
    const backGeo = new THREE.BoxGeometry(
      isNS ? length + 4 : 1.1,
      tierCount * 1.25 + 4.5,
      isNS ? 1.1 : length + 4,
    );
    const backWall = new THREE.Mesh(backGeo, roofMat);
    backWall.position.set(
      isNS ? 0 : sign * backDist,
      (tierCount * 1.25 + 4.5) / 2,
      isNS ? sign * backDist : 0,
    );
    group.add(backWall);
    disposables.push(backGeo);

    const canopyGeo = new THREE.BoxGeometry(
      isNS ? length + 6 : 11,
      0.55,
      isNS ? 11 : length + 6,
    );
    const canopy = new THREE.Mesh(canopyGeo, roofMat);
    const canopyDist = baseDist + tierCount * 1.55;
    canopy.position.set(
      isNS ? 0 : sign * canopyDist,
      tierCount * 1.25 + 4.8,
      isNS ? sign * canopyDist : 0,
    );
    group.add(canopy);
    disposables.push(canopyGeo);
  };

  buildStandSide('north', 'scissors');
  buildStandSide('south', 'rock');
  buildStandSide('east', 'paper');
  buildStandSide('west', 'rock');

  // 5. Four Corner Stadium Floodlight Towers (composite pylon + truss + glowing lamp head)
  const towerCorners: Array<[number, number]> = [
    [-ARENA_HALF_W - 10, -ARENA_HALF_D - 10],
    [ARENA_HALF_W + 10, -ARENA_HALF_D - 10],
    [-ARENA_HALF_W - 10, ARENA_HALF_D + 10],
    [ARENA_HALF_W + 10, ARENA_HALF_D + 10],
  ];
  const pylonGeo = new THREE.CylinderGeometry(0.55, 0.95, 25, 8);
  const headFrameGeo = new THREE.BoxGeometry(6.2, 2.4, 0.8);
  const lampFaceGeo = new THREE.PlaneGeometry(5.6, 1.9);
  const lampMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    emissive: 0xfff4d6,
    emissiveIntensity: 2.2,
    roughness: 0.15,
  });
  disposables.push(pylonGeo, headFrameGeo, lampFaceGeo, lampMat);

  for (const [tx, tz] of towerCorners) {
    const tower = new THREE.Group();
    tower.position.set(tx, 0, tz);

    const pylon = new THREE.Mesh(pylonGeo, steelMat);
    pylon.position.y = 12.5;
    tower.add(pylon);

    const head = new THREE.Group();
    head.position.set(0, 25.2, 0);
    head.lookAt(-tx, 0, -tz);

    const frame = new THREE.Mesh(headFrameGeo, steelMat);
    const face = new THREE.Mesh(lampFaceGeo, lampMat);
    face.position.z = 0.42;
    head.add(frame, face);
    tower.add(head);

    group.add(tower);
  }

  // 6. Instanced Animated Stadium Crowd
  const crowdGeo = new THREE.CapsuleGeometry(0.28, 0.42, 3, 6);
  const crowdMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.72,
    metalness: 0.08,
  });
  disposables.push(crowdGeo, crowdMat);

  const crowdCount = crowdSlots.length;
  const crowdMesh = new THREE.InstancedMesh(crowdGeo, crowdMat, crowdCount);
  crowdMesh.frustumCulled = false;

  const crowdBasePositions = new Float32Array(crowdCount * 3);
  const crowdPhases = new Float32Array(crowdCount);
  const tempColor = new THREE.Color();

  for (let i = 0; i < crowdCount; i++) {
    const slot = crowdSlots[i];
    crowdBasePositions[i * 3] = slot.x;
    crowdBasePositions[i * 3 + 1] = slot.y;
    crowdBasePositions[i * 3 + 2] = slot.z;
    crowdPhases[i] = Math.atan2(slot.z, slot.x) * 2.5 + Math.random() * 1.2;

    _dummy.position.set(slot.x, slot.y, slot.z);
    _dummy.scale.setScalar(0.88 + Math.random() * 0.24);
    _dummy.rotation.set(0, Math.atan2(-slot.x, -slot.z), 0);
    _dummy.updateMatrix();
    crowdMesh.setMatrixAt(i, _dummy.matrix);

    tempColor.set(FACTIONS[slot.faction].primaryHex);
    tempColor.offsetHSL(0, -0.1 + Math.random() * 0.12, -0.12 + Math.random() * 0.16);
    crowdMesh.setColorAt(i, tempColor);
  }
  crowdMesh.instanceMatrix.needsUpdate = true;
  if (crowdMesh.instanceColor) crowdMesh.instanceColor.needsUpdate = true;
  group.add(crowdMesh);

  // 7. Elevated 3D Broadcast Commentator Booth (North Stand Centerpiece)
  const boothWorldCenter = new THREE.Vector3(0, 7.3, -ARENA_HALF_D - 8.4);
  const boothGroup = new THREE.Group();
  boothGroup.position.copy(boothWorldCenter);
  group.add(boothGroup);

  const boothFloorMat = new THREE.MeshStandardMaterial({
    color: 0x0f172a,
    roughness: 0.5,
    metalness: 0.35,
  });
  const boothWallMat = new THREE.MeshStandardMaterial({
    color: 0x131d31,
    roughness: 0.62,
    metalness: 0.25,
  });
  const boothTrimMat = new THREE.MeshStandardMaterial({
    color: 0x38bdf8,
    emissive: 0x0ea5e9,
    emissiveIntensity: 1.0,
    roughness: 0.2,
    metalness: 0.6,
  });
  disposables.push(boothFloorMat, boothWallMat, boothTrimMat);

  // Booth structure: floor, back studio wall, ceiling, side pillars
  const bFloor = new THREE.Mesh(new THREE.BoxGeometry(11.6, 0.35, 5.2), boothFloorMat);
  bFloor.position.y = -0.18;
  const bBack = new THREE.Mesh(new THREE.BoxGeometry(11.6, 4.2, 0.35), boothWallMat);
  bBack.position.set(0, 2.0, -2.45);
  const bRoof = new THREE.Mesh(new THREE.BoxGeometry(12.0, 0.35, 5.6), boothFloorMat);
  bRoof.position.set(0, 4.1, 0);
  const bTrim = new THREE.Mesh(new THREE.BoxGeometry(11.4, 0.14, 0.18), boothTrimMat);
  bTrim.position.set(0, 3.85, 2.45);
  boothGroup.add(bFloor, bBack, bRoof, bTrim);

  // Illuminated studio backdrop screen behind commentators
  const backdropTex = createDeskLogoTexture(maxAnisotropy);
  const backdropMat = new THREE.MeshStandardMaterial({
    map: backdropTex,
    emissive: 0xffffff,
    emissiveMap: backdropTex,
    emissiveIntensity: 0.55,
    roughness: 0.35,
  });
  const backdropMesh = new THREE.Mesh(new THREE.PlaneGeometry(8.2, 2.0), backdropMat);
  backdropMesh.position.set(0, 2.35, -2.24);
  boothGroup.add(backdropMesh);
  disposables.push(backdropTex, backdropMat);

  // Broadcast Anchor Desk (curved multi-piece desk facing +Z toward stadium pitch)
  const deskMain = new THREE.Mesh(new THREE.BoxGeometry(7.2, 1.05, 1.35), boothFloorMat);
  deskMain.position.set(0, 0.52, 0.72);
  const deskTop = new THREE.Mesh(new THREE.BoxGeometry(7.5, 0.12, 1.55), steelMat);
  deskTop.position.set(0, 1.08, 0.72);
  const deskFrontGraphic = new THREE.Mesh(new THREE.PlaneGeometry(6.8, 0.85), backdropMat);
  deskFrontGraphic.position.set(0, 0.52, 1.41);
  boothGroup.add(deskMain, deskTop, deskFrontGraphic);

  // Subtle side glass dividers (skip heavy transmission on software GL)
  const glassMat = new THREE.MeshPhysicalMaterial({
    color: 0xbae6fd,
    roughness: 0.08,
    metalness: 0.05,
    transparent: true,
    opacity: isSoftwareGl ? 0.2 : 0.26,
    depthWrite: false,
  });
  const sideGlassL = new THREE.Mesh(new THREE.BoxGeometry(0.12, 3.8, 4.8), glassMat);
  sideGlassL.position.set(-5.7, 1.9, 0);
  const sideGlassR = new THREE.Mesh(new THREE.BoxGeometry(0.12, 3.8, 4.8), glassMat);
  sideGlassR.position.set(5.7, 1.9, 0);
  boothGroup.add(sideGlassL, sideGlassR);
  disposables.push(glassMat);

  // Dedicated warm studio key light inside the broadcast booth so analysts look crisp
  const boothLight = new THREE.PointLight(0xfff5e4, 10, 14, 1.6);
  boothLight.position.set(0, 3.4, 2.1);
  boothGroup.add(boothLight);

  // 8. Build the 3 Animated 3D Commentators inside the Booth!
  const mara = buildCommentatorRig('mara', -2.15, 0x3b2c59, 0xa78bfa, 0xdeb89b, true);
  const vance = buildCommentatorRig('vance', 0, 0x1e3a5f, 0x38bdf8, 0xe8be9e, false);
  const brix = buildCommentatorRig('brix', 2.15, 0x5c222a, 0xf59e0b, 0xd8a382, false);
  boothGroup.add(mara.root, vance.root, brix.root);

  // Add studio microphones & desk monitors for each commentator
  const micMat = new THREE.MeshStandardMaterial({
    color: 0x0f172a,
    roughness: 0.3,
    metalness: 0.85,
  });
  const screenMat = new THREE.MeshStandardMaterial({
    color: 0x0ea5e9,
    emissive: 0x0284c7,
    emissiveIntensity: 0.85,
    roughness: 0.2,
  });
  disposables.push(micMat, screenMat);

  [-2.15, 0, 2.15].forEach((cx) => {
    const micStem = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.36, 6), micMat);
    micStem.position.set(cx + 0.24, 1.3, 0.42);
    micStem.rotation.x = -0.35;
    const micHead = new THREE.Mesh(new THREE.SphereGeometry(0.06, 8, 8), micMat);
    micHead.position.set(cx + 0.24, 1.46, 0.3);
    const monitor = new THREE.Mesh(new THREE.BoxGeometry(0.72, 0.42, 0.05), screenMat);
    monitor.position.set(cx - 0.36, 1.32, 0.82);
    monitor.rotation.x = -0.25;
    boothGroup.add(micStem, micHead, monitor);
  });

  return {
    group,
    ribbonBoard,
    crowdMesh,
    crowdBasePositions,
    crowdPhases,
    overtimeRing,
    commentators: { vance, mara, brix },
    boothWorldCenter,
    dispose: () => {
      ribbonBoard.dispose();
      disposables.forEach((d) => d.dispose());
    },
  };
}

function buildCommentatorRig(
  id: CommentatorId,
  xPos: number,
  suitHex: number,
  accentHex: number,
  skinHex: number,
  hasGlasses: boolean,
): CommentatorRig {
  const root = new THREE.Group();
  root.position.set(xPos, 0, -0.45);

  const suitMat = new THREE.MeshStandardMaterial({
    color: suitHex,
    roughness: 0.65,
    metalness: 0.15,
  });
  const accentMat = new THREE.MeshStandardMaterial({
    color: accentHex,
    roughness: 0.35,
    metalness: 0.4,
  });
  const skinMat = new THREE.MeshStandardMaterial({
    color: skinHex,
    roughness: 0.6,
    metalness: 0.05,
  });
  const hairMat = new THREE.MeshStandardMaterial({
    color: id === 'vance' ? 0x334155 : id === 'mara' ? 0x0f172a : 0x5c3a21,
    roughness: 0.78,
  });
  const chairMat = new THREE.MeshStandardMaterial({
    color: 0x0f172a,
    roughness: 0.5,
    metalness: 0.4,
  });

  // Broadcast swivel chair back
  const chairBack = new THREE.Mesh(new THREE.BoxGeometry(0.95, 1.25, 0.14), chairMat);
  chairBack.position.set(0, 1.2, -0.42);
  root.add(chairBack);

  const upperBody = new THREE.Group();
  upperBody.position.set(0, 0.85, 0);
  root.add(upperBody);

  // Broad or tailored torso depending on commentator
  const shoulderScale = id === 'brix' ? 1.18 : id === 'mara' ? 0.88 : 1.0;
  const torso = new THREE.Mesh(
    new THREE.BoxGeometry(0.76 * shoulderScale, 0.86, 0.42),
    suitMat,
  );
  torso.position.y = 0.42;
  upperBody.add(torso);

  // Tie / Collar accent
  const tie = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.56, 0.05), accentMat);
  tie.position.set(0, 0.44, 0.22);
  upperBody.add(tie);

  // Head + Hair + Broadcast Headset
  const head = new THREE.Group();
  head.position.set(0, 1.06, 0);
  upperBody.add(head);

  const skull = new THREE.Mesh(new THREE.SphereGeometry(0.24, 14, 14), skinMat);
  head.add(skull);

  const hair = new THREE.Mesh(
    new THREE.SphereGeometry(0.255, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.58),
    hairMat,
  );
  hair.position.y = 0.03;
  head.add(hair);

  // Broadcast Headset Band + Ear Cup + Boom Mic
  const band = new THREE.Mesh(
    new THREE.TorusGeometry(0.26, 0.025, 6, 16, Math.PI),
    chairMat,
  );
  band.rotation.z = Math.PI * 0.0;
  band.position.y = 0.02;
  head.add(band);

  const earCup = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 0.06, 10), accentMat);
  earCup.rotation.z = Math.PI / 2;
  earCup.position.set(0.25, 0, 0);
  head.add(earCup);

  if (hasGlasses) {
    const glassFrame = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.07, 0.06), chairMat);
    glassFrame.position.set(0, 0.02, 0.22);
    head.add(glassFrame);
  }

  // Animated Left & Right Arms
  const buildArm = (side: number) => {
    const arm = new THREE.Group();
    arm.position.set(side * 0.44 * shoulderScale, 0.72, 0.02);
    const sleeve = new THREE.Mesh(
      new THREE.CylinderGeometry(0.1, 0.09, 0.52, 8),
      suitMat,
    );
    sleeve.position.y = -0.24;
    const hand = new THREE.Mesh(new THREE.SphereGeometry(0.085, 8, 8), skinMat);
    hand.position.set(0, -0.52, 0.14);
    arm.add(sleeve, hand);
    arm.rotation.x = -0.75;
    return arm;
  };

  const leftArm = buildArm(-1);
  const rightArm = buildArm(1);
  upperBody.add(leftArm, rightArm);

  // Desk On-Air Tally Light right in front of commentator
  const tallyMat = new THREE.MeshStandardMaterial({
    color: 0x334155,
    emissive: accentHex,
    emissiveIntensity: 0.1,
    roughness: 0.2,
  });
  const tallyLight = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.08, 0.08), tallyMat);
  tallyLight.position.set(0, 1.16, 1.02);
  root.add(tallyLight);

  return {
    id,
    root,
    upperBody,
    head,
    leftArm,
    rightArm,
    tallyLight,
    tallyMat,
    baseX: xPos,
  };
}

import * as THREE from 'three';
import {
  BLOCK_WIDTH,
  BLOCK_LENGTH,
  BLOCK_HEIGHT,
  PLACE,
} from './constants.js';

const _up = new THREE.Vector3(0, 1, 0);

// Rule-based expert Jenga opponent
// Analyzes layer topology, 3D center-of-mass, real physics pinch/contacts,
// sets strategic single-center traps, and executes moves using real physics.
export class JengaCPU {
  constructor(physics) {
    this.physics = physics;
    this.reset();
  }

  reset() {
    this.candidates = [];
    this.candidateIndex = 0;
    this.currentBlockId = null;
    this.pullDir = new THREE.Vector3(1, 0, 0);
    this.phase = 'idle'; // 'test' | 'switch_pause' | 'pull' | 'lift' | 'lower'
    this.timer = 0;
    this.startPos = new THREE.Vector3();
    this.lastProgressPos = new THREE.Vector3();
    this.stallTimer = 0;

    // Placement animation fields
    this.liftStartPos = new THREE.Vector3();
    this.liftStartQuat = new THREE.Quaternion();
    this.targetPlacePos = new THREE.Vector3();
    this.targetPlaceQuat = new THREE.Quaternion();
    this.targetLayer = 0;
    this.targetSlot = 0;
    this.hoverPos = new THREE.Vector3();
  }

  // Analyze every legal block and return a sorted list of strategic candidates
  planMove() {
    this.reset();
    const layerMap = this.physics.getLayerMap();
    const highestCompleted = this.physics.getHighestCompletedLayer();
    const legalBlocks = this.physics.getLegalBlocks();
    if (legalBlocks.length === 0) return null;

    const scored = [];

    for (const block of legalBlocks) {
      const layerBlocks = layerMap.get(block.layer) || [];
      const count = layerBlocks.length;

      // Classify live slots (-1, 0, +1) along this layer's lateral axis
      const isOdd = block.layer % 2 === 1;
      const layerCenter = this.physics.getLayerCenterXZ(block.layer);

      const getSlotIndex = (b) => {
        const t = b.body.translation();
        const lateral = isOdd ? t.x - layerCenter.x : t.z - layerCenter.z;
        if (lateral < -BLOCK_WIDTH * 0.45) return -1;
        if (lateral > BLOCK_WIDTH * 0.45) return 1;
        return 0;
      };

      const slotMap = new Map();
      for (const b of layerBlocks) {
        slotMap.set(getSlotIndex(b), b);
      }

      const mySlot = getSlotIndex(block);
      const hasLeft = slotMap.has(-1);
      const hasCenter = slotMap.has(0);
      const hasRight = slotMap.has(1);

      // Compute center-of-mass lean of everything ABOVE this layer
      const upperCoM = this.physics.getTowerCenterOfMass(block.layer + 1);
      const leanLateral = isOdd
        ? upperCoM.x - layerCenter.x
        : upperCoM.z - layerCenter.z;

      let structuralScore = 0;

      if (count >= 3) {
        if (mySlot === 0) {
          // Removing center from [L, C, R] -> leaves [L, R] (rock-solid AND drains a safe move!)
          structuralScore = 44;
        } else {
          // Removing outer from [L, C, R] -> leaves [C, R] or [L, C]
          // Statics rule: keep the outer block on the side the tower leans TOWARD, remove the opposite side!
          const oppositeOfLean = mySlot * leanLateral <= 0;
          structuralScore = oppositeOfLean ? 40 : 28 - Math.abs(leanLateral) * 45;
        }
      } else if (count === 2) {
        if (hasLeft && hasRight && !hasCenter) {
          // [L, R] -> removing either leaves a single off-center block = INSTANT COLLAPSE!
          structuralScore = -600;
        } else if (hasCenter && (mySlot === -1 || mySlot === 1)) {
          // [L, C] or [C, R] -> removing outer block leaves [C] (classic expert trap move!)
          // Safe when tower lean across this layer is small; dangerous when tower leans strongly!
          const absLean = Math.abs(leanLateral);
          if (absLean < 0.11) {
            // High strategic bonus for setting a tight [C] trap layer for the human!
            structuralScore = 52 - absLean * 90;
          } else if (absLean < 0.19) {
            structuralScore = 24 - absLean * 120;
          } else {
            structuralScore = -120;
          }
        } else {
          // Removing C from [L, C] or [C, R] leaves only [L] or [R] = SUICIDAL!
          structuralScore = -600;
        }
      } else {
        // Only 1 block left in layer -> untouchable!
        structuralScore = -1000;
      }

      // Real physics pinch/friction load estimate (lower = looser & safer!)
      const pinch = this.physics.estimateBlockPinch(block.id);
      const pinchPenalty = pinch * 52;

      // Prefer upper-mid layers (less vertical load) and slightly avoid layer 0 unless super loose
      const heightRatio = block.layer / Math.max(1, highestCompleted);
      const heightBonus =
        block.layer === 0
          ? -14
          : block.layer <= 2
            ? -5
            : 12 * Math.sin(heightRatio * Math.PI * 0.85);

      // Slight strategic variety so CPU isn't 100% robotic on symmetrical opening turns
      const tieBreaker = (Math.random() - 0.5) * 3.5;

      const totalScore = structuralScore - pinchPenalty + heightBonus + tieBreaker;

      scored.push({
        blockId: block.id,
        score: totalScore,
        structuralScore,
        pinch,
        layer: block.layer,
      });
    }

    scored.sort((a, b) => b.score - a.score);
    // Keep all non-suicidal candidates (plus best fallback) so CPU can probe around the tower and never hang
    const safeCandidates = scored.filter((c) => c.structuralScore > -100);
    this.candidates = safeCandidates.length > 0 ? safeCandidates : scored.slice(0, 4);
    this.candidateIndex = 0;

    if (this.candidates.length === 0) return null;
    this._beginCandidate(0);
    return this.currentBlockId;
  }

  _beginCandidate(idx) {
    this.candidateIndex = idx;
    const cand = this.candidates[idx];
    this.currentBlockId = cand.blockId;

    const b = this.physics.getBlock(this.currentBlockId);
    const t = b.body.translation();
    this.startPos.set(t.x, t.y, t.z);
    this.lastProgressPos.copy(this.startPos);

    const { longAxis } = this.physics.getBlockAxes(this.currentBlockId);
    // Pick pull direction away from tower center if already slightly shifted, else random side
    const refCenter = this.physics.getLayerCenterXZ(b.layer);
    const dx = t.x - refCenter.x;
    const dz = t.z - refCenter.z;
    const proj = dx * longAxis.x + dz * longAxis.z;
    const sign = Math.abs(proj) > 0.015 ? Math.sign(proj) : Math.random() < 0.5 ? 1 : -1;

    this.pullDir.copy(longAxis).multiplyScalar(sign);
    this.phase = 'test';
    this.timer = 0;
    this.stallTimer = 0;
  }

  // Drive physical test-tap and extraction each physics substep
  // Returns { done: boolean, blockId, forceMag, slipSpeed }
  stepExtract(dt) {
    if (!this.currentBlockId) return { done: false, blockId: null, forceMag: 0, slipSpeed: 0 };

    const block = this.physics.getBlock(this.currentBlockId);
    if (!block) return { done: false, blockId: null, forceMag: 0, slipSpeed: 0 };

    this.timer += dt;
    const t = block.body.translation();
    const curPos = new THREE.Vector3(t.x, t.y, t.z);

    if (this.phase === 'switch_pause') {
      this.physics.clearBlockForces(this.currentBlockId);
      if (this.timer >= 0.16) {
        this._beginCandidate(this.candidateIndex + 1);
      }
      return { done: false, blockId: this.currentBlockId, forceMag: 0, slipSpeed: 0 };
    }

    if (this.phase === 'test') {
      // Quick tactile test-nudge (~0.24s) to feel if block glides freely
      const testTarget = this.startPos.clone().addScaledVector(this.pullDir, 0.58);
      const res = this.physics.applyPullForce(this.currentBlockId, new THREE.Vector3(), testTarget, {
        axialStiffness: 44,
        axialDamping: 12,
        lateralStiffness: 20,
        lateralDamping: 10,
        maxForce: 19.0,
        addTremor: false,
        useCenterOfMass: true,
      });

      if (this.timer >= 0.24) {
        const moved = curPos.distanceTo(this.startPos);
        const hasBackup = this.candidateIndex + 1 < this.candidates.length;

        // A genuinely loose block glides >= 0.04 units in 0.24s; otherwise quickly probe next candidate!
        if (moved < 0.04 && hasBackup && this.candidateIndex < 14) {
          this.physics.clearBlockForces(this.currentBlockId);
          this.phase = 'switch_pause';
          this.timer = 0;
        } else {
          // Commit to steady extraction!
          this.phase = 'pull';
          this.timer = 0;
          this.stallTimer = 0;
          this.lastProgressPos.copy(curPos);
        }
      }
      return { done: false, blockId: this.currentBlockId, ...res };
    }

    if (this.phase === 'pull') {
      // Smooth steady axial pull advancing ahead of the block (controlled velocity, no reckless yanking)
      const desiredLead = 0.88;
      const targetPos = curPos.clone().addScaledVector(this.pullDir, desiredLead);

      // Keep lateral alignment tightly along the original line so CPU doesn't drift sideways
      const { sideAxis } = this.physics.getBlockAxes(this.currentBlockId);
      const latOffset =
        (curPos.x - this.startPos.x) * sideAxis.x + (curPos.z - this.startPos.z) * sideAxis.z;
      targetPos.addScaledVector(sideAxis, -latOffset * 0.7);

      const hasBackup = this.candidateIndex + 1 < this.candidates.length;
      const forceCap = hasBackup ? 36.0 : 54.0;
      const rampForce = Math.min(forceCap, 21.0 + this.timer * 12.0);

      const res = this.physics.applyPullForce(this.currentBlockId, new THREE.Vector3(), targetPos, {
        axialStiffness: 44,
        axialDamping: 17.5,
        lateralStiffness: 28,
        lateralDamping: 14,
        maxForce: rampForce,
        addTremor: false,
        useCenterOfMass: true,
      });

      // Check extraction clearance
      if (this.physics.isBlockExtracted(this.currentBlockId)) {
        this.physics.clearBlockForces(this.currentBlockId);
        return { done: true, blockId: this.currentBlockId, ...res };
      }

      // Guard against pinched blocks: if stalled for 0.85s and another candidate exists, back off & switch
      const progress = curPos.distanceTo(this.lastProgressPos);
      if (progress > 0.03) {
        this.lastProgressPos.copy(curPos);
        this.stallTimer = 0;
      } else {
        this.stallTimer += dt;
      }

      if (this.stallTimer > 0.85 && hasBackup) {
        this.physics.clearBlockForces(this.currentBlockId);
        this.phase = 'switch_pause';
        this.timer = 0;
      }

      return { done: false, blockId: this.currentBlockId, ...res };
    }

    return { done: false, blockId: this.currentBlockId, forceMag: 0, slipSpeed: 0 };
  }

  // Plan strategic counterbalancing top placement and begin smooth lift animation
  beginPlace(blockId) {
    this.currentBlockId = blockId;
    const tf = this.physics.getBlockWorldTransform(blockId);
    this.liftStartPos.copy(tf.position);
    this.liftStartQuat.copy(tf.quaternion);

    const surface = this.physics.getPlacementSurfaceInfo();
    this.targetLayer = surface.targetLayer;
    const isOdd = this.targetLayer % 2 === 1;

    // Identify free slots (-1, 0, +1) on the top layer
    const occupied = new Set();
    for (const b of surface.existingBlocks) {
      const t = b.body.translation();
      const lat = isOdd ? t.x - surface.centerX : t.z - surface.centerZ;
      if (lat < -BLOCK_WIDTH * 0.45) occupied.add(-1);
      else if (lat > BLOCK_WIDTH * 0.45) occupied.add(1);
      else occupied.add(0);
    }

    const freeSlots = [-1, 0, 1].filter((s) => !occupied.has(s));
    const tilt = this.physics.getTowerTilt();
    const tiltLat = isOdd ? tilt.dx : tilt.dz;

    // Pick the free slot that best counterbalances the tower's current lean!
    let chosenSlot = freeSlots.length > 0 ? freeSlots[0] : 0;
    let bestBalanceScore = -Infinity;

    for (const slot of freeSlots) {
      const slotOffset = slot * BLOCK_WIDTH;
      // Placing opposite to current tilt shifts CoM back toward center!
      const resultingOffset = tiltLat + slotOffset * 0.18;
      let score = -Math.abs(resultingOffset) * 10;
      // Slight preference for outer slots first or center when balanced
      if (slot === 0 && Math.abs(tiltLat) < 0.04) score += 0.4;
      if (score > bestBalanceScore) {
        bestBalanceScore = score;
        chosenSlot = slot;
      }
    }

    this.targetSlot = chosenSlot;
    const block = this.physics.getBlock(blockId);

    // Subtle organic imperfection so CPU feels realistic, not laser-teleported
    const microLat = (Math.random() * 2 - 1) * 0.012;
    const microAxial = (Math.random() * 2 - 1) * 0.016;
    const microYaw = (Math.random() * 2 - 1) * 0.012;

    const slotDist = chosenSlot * BLOCK_WIDTH + microLat;
    const x = surface.centerX + (isOdd ? slotDist : microAxial);
    const z = surface.centerZ + (isOdd ? microAxial : slotDist);
    const releaseY = surface.surfaceY + block.height * 0.5 + PLACE.RELEASE_CLEARANCE;

    this.targetPlacePos.set(x, releaseY, z);
    this.hoverPos.set(x, releaseY + PLACE.HOVER_HEIGHT + 0.14, z);
    this.targetPlaceQuat.setFromAxisAngle(_up, surface.yaw + microYaw);

    this.physics.detachBlockForPlacement(blockId);
    this.phase = 'lift';
    this.timer = 0;
  }

  // Animate kinematic lift -> hover -> gentle lower -> release into gravity
  // Returns true once released into physics
  stepPlace(dt) {
    if (!this.currentBlockId) return true;
    this.timer += dt;

    if (this.phase === 'lift') {
      const duration = 0.88;
      const u = Math.min(1, this.timer / duration);
      // Smooth ease-in-out cubic
      const ease = u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;

      // Arc outward & high above tower so transfer looks natural and physical
      const pos = new THREE.Vector3().lerpVectors(this.liftStartPos, this.hoverPos, ease);
      const arcBoost = Math.sin(u * Math.PI) * 0.85;
      pos.y += arcBoost;
      // Swing clear outside the tower during first half
      const swingOut = Math.sin(u * Math.PI) * 0.75;
      pos.addScaledVector(this.pullDir, swingOut * (1 - u * 0.5));

      const quat = new THREE.Quaternion().slerpQuaternions(
        this.liftStartQuat,
        this.targetPlaceQuat,
        ease
      );

      this.physics.setKinematicPose(this.currentBlockId, pos, quat);

      if (u >= 1) {
        this.phase = 'lower';
        this.timer = 0;
      }
      return false;
    }

    if (this.phase === 'lower') {
      const duration = 0.36;
      const u = Math.min(1, this.timer / duration);
      const ease = 1 - Math.pow(1 - u, 2);

      const pos = new THREE.Vector3().lerpVectors(this.hoverPos, this.targetPlacePos, ease);
      this.physics.setKinematicPose(this.currentBlockId, pos, this.targetPlaceQuat);

      if (u >= 1) {
        this.physics.releasePlacedBlock(
          this.currentBlockId,
          this.targetLayer,
          this.targetSlot,
          this.targetPlacePos,
          this.targetPlaceQuat
        );
        this.phase = 'idle';
        return true;
      }
      return false;
    }

    return true;
  }
}

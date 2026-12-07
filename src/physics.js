import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import {
  BLOCK_WIDTH,
  BLOCK_LENGTH,
  BLOCK_HEIGHT,
  BLOCK_GAP,
  INITIAL_LAYERS,
  BLOCKS_PER_LAYER,
  PHYSICS,
  PULL,
} from './constants.js';

const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _longAxis = new THREE.Vector3();
const _sideAxis = new THREE.Vector3();
const _grabWorld = new THREE.Vector3();
const _q1 = new THREE.Quaternion();
const _up = new THREE.Vector3(0, 1, 0);

export class JengaPhysics {
  constructor() {
    this.RAPIER = null;
    this.world = null;
    this.eventQueue = null;
    this.tableColliderHandle = null;
    this.blocks = new Map(); // id -> block record
    this.colliderToBlockId = new Map();
    this.nextBlockId = 1;
    this.accumulator = 0;
    this.tremorTime = 0;
    this._lastWakeTime = -1;

    // Collision audio callback: (intensity, isTableHit) => void
    this.onImpact = null;
  }

  async init() {
    if (!this.RAPIER) {
      await RAPIER.init();
      this.RAPIER = RAPIER;
    }
  }

  disposeWorld() {
    if (this.eventQueue) {
      this.eventQueue.free();
      this.eventQueue = null;
    }
    if (this.world) {
      this.world.free();
      this.world = null;
    }
    this.blocks.clear();
    this.colliderToBlockId.clear();
    this.tableColliderHandle = null;
  }

  resetTower() {
    this.disposeWorld();
    this.nextBlockId = 1;
    this.accumulator = 0;
    this.tremorTime = 0;
    this._lastWakeTime = -1;

    const R = this.RAPIER;
    this.world = new R.World({ x: 0, y: PHYSICS.GRAVITY, z: 0 });
    this.world.integrationParameters.dt = PHYSICS.TIMESTEP;
    this.world.integrationParameters.normalizedAllowedLinearError = 0.0008;
    this.world.integrationParameters.numSolverIterations = PHYSICS.SOLVER_ITERATIONS;
    this.world.integrationParameters.numAdditionalFrictionIterations = PHYSICS.FRICTION_ITERATIONS;
    this.world.integrationParameters.numInternalPgsIterations = PHYSICS.INTERNAL_PGS_ITERATIONS;

    this.eventQueue = new R.EventQueue(true);

    // Fixed tabletop surface precisely at y = 0
    const tableBodyDesc = R.RigidBodyDesc.fixed().setTranslation(0, -PHYSICS.TABLE_THICKNESS / 2, 0);
    const tableBody = this.world.createRigidBody(tableBodyDesc);
    const tableColliderDesc = R.ColliderDesc.cylinder(
      PHYSICS.TABLE_THICKNESS / 2,
      PHYSICS.TABLE_RADIUS
    )
      .setFriction(PHYSICS.TABLE_FRICTION)
      .setRestitution(PHYSICS.TABLE_RESTITUTION)
      .setActiveEvents(R.ActiveEvents.CONTACT_FORCE_EVENTS)
      .setContactForceEventThreshold(6.0);
    const tableCollider = this.world.createCollider(tableColliderDesc, tableBody);
    this.tableColliderHandle = tableCollider.handle;

    // Spawn 18 layers x 3 blocks with authentic wood tolerances
    let currentY = 0.0;
    for (let layer = 0; layer < INITIAL_LAYERS; layer++) {
      const isOdd = layer % 2 === 1;
      const yaw = isOdd ? Math.PI / 2 : 0;

      // Pre-roll subtle individual heights for the 3 blocks in this layer
      // Gives authentic Jenga tight-vs-loose load distribution on every layer
      const spread = [
        -PHYSICS.HEIGHT_VARIANCE * (0.45 + Math.random() * 0.55),
        (Math.random() * 2 - 1) * PHYSICS.HEIGHT_VARIANCE * 0.45,
        PHYSICS.HEIGHT_VARIANCE * (0.45 + Math.random() * 0.55),
      ];
      for (let i = spread.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [spread[i], spread[j]] = [spread[j], spread[i]];
      }
      const layerHeights = spread.map((d) => BLOCK_HEIGHT + d);
      const maxH = Math.max(...layerHeights);

      for (let s = 0; s < BLOCKS_PER_LAYER; s++) {
        const slot = s - 1; // -1, 0, +1
        const h = layerHeights[s];
        const offset = slot * BLOCK_WIDTH;

        const jitterX = (Math.random() * 2 - 1) * PHYSICS.SPAWN_JITTER_POS;
        const jitterZ = (Math.random() * 2 - 1) * PHYSICS.SPAWN_JITTER_POS;
        const jitterYaw = (Math.random() * 2 - 1) * PHYSICS.SPAWN_JITTER_YAW;

        const x = (isOdd ? offset : 0) + jitterX;
        const z = (isOdd ? 0 : offset) + jitterZ;
        const y = currentY + h * 0.5 + 0.0005;

        const quat = new THREE.Quaternion().setFromAxisAngle(_up, yaw + jitterYaw);
        const friction =
          PHYSICS.FRICTION_MIN + Math.random() * (PHYSICS.FRICTION_MAX - PHYSICS.FRICTION_MIN);
        const mass = PHYSICS.MASS_BASE + (Math.random() * 2 - 1) * PHYSICS.MASS_VARIANCE;

        const id = this.nextBlockId++;
        const rbDesc = R.RigidBodyDesc.dynamic()
          .setTranslation(x, y, z)
          .setRotation({ x: quat.x, y: quat.y, z: quat.z, w: quat.w })
          .setLinearDamping(PHYSICS.LINEAR_DAMPING)
          .setAngularDamping(PHYSICS.ANGULAR_DAMPING);
        const body = this.world.createRigidBody(rbDesc);

        const colDesc = R.ColliderDesc.cuboid(
          BLOCK_LENGTH / 2,
          h / 2,
          (BLOCK_WIDTH - BLOCK_GAP) / 2
        )
          .setMass(mass)
          .setFriction(friction)
          .setFrictionCombineRule(R.CoefficientCombineRule.Average)
          .setRestitution(PHYSICS.RESTITUTION)
          .setActiveEvents(R.ActiveEvents.CONTACT_FORCE_EVENTS)
          .setContactForceEventThreshold(5.5);

        const collider = this.world.createCollider(colDesc, body);

        const record = {
          id,
          body,
          collider,
          colliderHandle: collider.handle,
          layer,
          slot,
          height: h,
          friction,
          mass,
          materialIndex: Math.floor(Math.random() * 8),
          extracted: false,
          inTransit: false,
          spawnY: y,
        };

        this.blocks.set(id, record);
        this.colliderToBlockId.set(collider.handle, id);
      }

      currentY += maxH + 0.0005;
    }

    // Settle tower cleanly into natural static equilibrium before play starts
    for (let i = 0; i < 32; i++) {
      this.world.step();
    }
    // Zero any residual micro-velocities and let resting tower sleep cleanly
    for (const block of this.blocks.values()) {
      block.body.setLinvel({ x: 0, y: 0, z: 0 }, false);
      block.body.setAngvel({ x: 0, y: 0, z: 0 }, false);
      block.spawnY = block.body.translation().y;
    }

    return Array.from(this.blocks.values());
  }

  step(deltaSeconds, beforeSubstep = null) {
    if (!this.world) return;
    const clampedDt = Math.min(deltaSeconds, 0.05);
    this.accumulator += clampedDt;
    this.tremorTime += clampedDt;

    const fixedDt = PHYSICS.TIMESTEP;
    let steps = 0;
    const maxSteps = 3;

    while (this.accumulator >= fixedDt && steps < maxSteps) {
      if (beforeSubstep) {
        beforeSubstep(fixedDt);
      }
      this.world.step(this.eventQueue);

      // Process collision force events for wooden audio feedback
      if (this.onImpact) {
        this.eventQueue.drainContactForceEvents((ev) => {
          const mag = ev.maxForceMagnitude();
          if (mag > 9.0) {
            const h1 = ev.collider1();
            const h2 = ev.collider2();
            const isTable = h1 === this.tableColliderHandle || h2 === this.tableColliderHandle;
            // Filter out resting gravity weight by checking relative speed of bodies
            const b1 = this.blocks.get(this.colliderToBlockId.get(h1));
            const b2 = this.blocks.get(this.colliderToBlockId.get(h2));
            let relSpeed = 0;
            let impactPos = null;
            let impactVel = { x: 0, y: 0, z: 0 };
            if (b1 && b2) {
              const v1 = b1.body.linvel();
              const v2 = b2.body.linvel();
              relSpeed = Math.hypot(v1.x - v2.x, v1.y - v2.y, v1.z - v2.z);
              const t1 = b1.body.translation();
              const t2 = b2.body.translation();
              impactPos = {
                x: (t1.x + t2.x) * 0.5,
                y: (t1.y + t2.y) * 0.5,
                z: (t1.z + t2.z) * 0.5,
              };
              impactVel = {
                x: (v1.x + v2.x) * 0.5,
                y: (v1.y + v2.y) * 0.5,
                z: (v1.z + v2.z) * 0.5,
              };
            } else if (b1) {
              const v1 = b1.body.linvel();
              relSpeed = Math.hypot(v1.x, v1.y, v1.z);
              const t1 = b1.body.translation();
              impactPos = { x: t1.x, y: isTable ? 0.05 : t1.y, z: t1.z };
              impactVel = { x: v1.x, y: v1.y, z: v1.z };
            } else if (b2) {
              const v2 = b2.body.linvel();
              relSpeed = Math.hypot(v2.x, v2.y, v2.z);
              const t2 = b2.body.translation();
              impactPos = { x: t2.x, y: isTable ? 0.05 : t2.y, z: t2.z };
              impactVel = { x: v2.x, y: v2.y, z: v2.z };
            }
            if (relSpeed > 0.32 && impactPos) {
              const intensity = THREE.MathUtils.clamp((relSpeed - 0.25) / 5.5, 0.06, 1.0);
              this.onImpact(intensity, isTable, impactPos, impactVel);
            }
          }
        });
      } else {
        this.eventQueue.clear();
      }

      this.accumulator -= fixedDt;
      steps++;
    }
  }

  wakeAllBlocks() {
    for (const block of this.blocks.values()) {
      if (!block.inTransit && block.body.isDynamic()) {
        block.body.wakeUp();
      }
    }
  }

  wakeTowerFromLayer(minLayer) {
    // Throttle wakeups during continuous dragging to avoid redundant WASM calls
    if (this.tremorTime - this._lastWakeTime < 0.08) return;
    this._lastWakeTime = this.tremorTime;
    const floorLayer = Math.max(0, minLayer - 1);
    for (const block of this.blocks.values()) {
      if (!block.inTransit && block.layer >= floorLayer && block.body.isDynamic()) {
        block.body.wakeUp();
      }
    }
  }

  getBlock(id) {
    return this.blocks.get(id) || null;
  }

  getBlockWorldTransform(id) {
    const b = this.blocks.get(id);
    if (!b) return null;
    const t = b.body.translation();
    const r = b.body.rotation();
    return {
      position: new THREE.Vector3(t.x, t.y, t.z),
      quaternion: new THREE.Quaternion(r.x, r.y, r.z, r.w),
    };
  }

  // Returns horizontal unit vectors for a block's long axis (+X local) and side axis (+Z local)
  getBlockAxes(id) {
    const b = this.blocks.get(id);
    if (!b) return null;
    const r = b.body.rotation();
    _q1.set(r.x, r.y, r.z, r.w);
    const longAxis = new THREE.Vector3(1, 0, 0).applyQuaternion(_q1);
    longAxis.y = 0;
    if (longAxis.lengthSq() < 1e-6) longAxis.set(1, 0, 0);
    longAxis.normalize();

    const sideAxis = new THREE.Vector3(0, 0, 1).applyQuaternion(_q1);
    sideAxis.y = 0;
    if (sideAxis.lengthSq() < 1e-6) sideAxis.set(0, 0, 1);
    sideAxis.normalize();

    return { longAxis, sideAxis };
  }

  // Group all currently-in-tower blocks by logical layer index
  getLayerMap() {
    const map = new Map();
    for (const block of this.blocks.values()) {
      if (block.extracted || block.inTransit) continue;
      if (!map.has(block.layer)) map.set(block.layer, []);
      map.get(block.layer).push(block);
    }
    return map;
  }

  // Standard Jenga rule: highest layer that currently has 3 complete blocks
  getHighestCompletedLayer() {
    const map = this.getLayerMap();
    let highest = -1;
    for (const [layer, list] of map.entries()) {
      if (list.length >= BLOCKS_PER_LAYER && layer > highest) {
        highest = layer;
      }
    }
    return highest;
  }

  // Next layer where an extracted block should be placed
  getTopPlacementLayer() {
    const map = this.getLayerMap();
    let maxLayer = -1;
    for (const layer of map.keys()) {
      if (layer > maxLayer) maxLayer = layer;
    }
    if (maxLayer < 0) return 0;
    const topBlocks = map.get(maxLayer) || [];
    return topBlocks.length >= BLOCKS_PER_LAYER ? maxLayer + 1 : maxLayer;
  }

  isBlockLegalToExtract(blockId) {
    const block = this.blocks.get(blockId);
    if (!block || block.extracted || block.inTransit) return false;
    const highestCompleted = this.getHighestCompletedLayer();
    return block.layer < highestCompleted;
  }

  getLegalBlocks() {
    const highestCompleted = this.getHighestCompletedLayer();
    const result = [];
    for (const block of this.blocks.values()) {
      if (!block.extracted && !block.inTransit && block.layer < highestCompleted) {
        result.push(block);
      }
    }
    return result;
  }

  // Live top surface Y of the supporting layer directly beneath the target placement layer
  getPlacementSurfaceInfo() {
    const targetLayer = this.getTopPlacementLayer();
    const supportLayer = Math.max(0, targetLayer - 1);
    const map = this.getLayerMap();
    const supportBlocks = map.get(supportLayer) || [];

    let maxTopY = targetLayer * BLOCK_HEIGHT;
    let cx = 0;
    let cz = 0;

    if (supportBlocks.length > 0) {
      maxTopY = -Infinity;
      for (const b of supportBlocks) {
        const pos = b.body.translation();
        const topY = pos.y + b.height * 0.5;
        if (topY > maxTopY) maxTopY = topY;
        cx += pos.x;
        cz += pos.z;
      }
      cx /= supportBlocks.length;
      cz /= supportBlocks.length;
    }

    const existingOnTop = map.get(targetLayer) || [];
    const yaw = targetLayer % 2 === 1 ? Math.PI / 2 : 0;

    return {
      targetLayer,
      surfaceY: maxTopY,
      centerX: cx,
      centerZ: cz,
      yaw,
      existingBlocks: existingOnTop,
    };
  }

  // Approximate center of the tower around a given layer
  getLayerCenterXZ(layerIndex) {
    const map = this.getLayerMap();
    const layerBlocks = map.get(layerIndex);
    if (layerBlocks && layerBlocks.length > 0) {
      let x = 0;
      let z = 0;
      for (const b of layerBlocks) {
        const t = b.body.translation();
        x += t.x;
        z += t.z;
      }
      return { x: x / layerBlocks.length, z: z / layerBlocks.length };
    }
    return { x: 0, z: 0 };
  }

  // Center of mass of tower blocks at or above minLayer
  getTowerCenterOfMass(minLayer = 0) {
    let sx = 0;
    let sy = 0;
    let sz = 0;
    let totalMass = 0;
    for (const b of this.blocks.values()) {
      if (b.extracted || b.inTransit || b.layer < minLayer) continue;
      const t = b.body.translation();
      const m = b.mass;
      sx += t.x * m;
      sy += t.y * m;
      sz += t.z * m;
      totalMass += m;
    }
    if (totalMass <= 0) return { x: 0, y: 0, z: 0, totalMass: 0 };
    return {
      x: sx / totalMass,
      y: sy / totalMass,
      z: sz / totalMass,
      totalMass,
    };
  }

  getTowerHeight() {
    let maxY = INITIAL_LAYERS * BLOCK_HEIGHT;
    for (const b of this.blocks.values()) {
      if (b.extracted || b.inTransit) continue;
      const y = b.body.translation().y + b.height * 0.5;
      if (y > maxY) maxY = y;
    }
    return maxY;
  }

  // Estimate how tightly pinched a block is under real physics contacts & tolerances (0 = loose, 1 = heavily pinched)
  estimateBlockPinch(blockId) {
    const block = this.blocks.get(blockId);
    if (!block) return 1;

    const map = this.getLayerMap();
    const siblings = map.get(block.layer) || [block];
    const maxSiblingH = Math.max(...siblings.map((s) => s.height));
    const minSiblingH = Math.min(...siblings.map((s) => s.height));
    const hRange = Math.max(0.001, maxSiblingH - minSiblingH);
    const heightRank = (block.height - minSiblingH) / hRange; // 1 = tallest in layer (carries more load!)

    // Count actual contact manifolds with blocks in layer+1
    let upperContacts = 0;
    this.world.contactPairsWith(block.collider, (other) => {
      const otherId = this.colliderToBlockId.get(other.handle);
      if (otherId == null) return;
      const ob = this.blocks.get(otherId);
      if (ob && ob.layer === block.layer + 1) {
        this.world.contactPair(block.collider, other, (manifold) => {
          if (manifold.numContacts() > 0) upperContacts++;
        });
      }
    });

    // Lower layers carry more overburden weight
    const maxLayer = this.getHighestCompletedLayer();
    const depthFactor = THREE.MathUtils.clamp((maxLayer - block.layer) / Math.max(1, maxLayer), 0, 1);

    // Friction contribution
    const frictionFactor =
      (block.friction - PHYSICS.FRICTION_MIN) /
      Math.max(0.01, PHYSICS.FRICTION_MAX - PHYSICS.FRICTION_MIN);

    // Fewer siblings in layer means much higher load per remaining block!
    const siblingLoad = siblings.length === 3 ? 0.35 : siblings.length === 2 ? 0.72 : 1.0;

    const upperLoad = Math.min(1, upperContacts / 3);
    const pinch =
      heightRank * 0.54 +
      upperLoad * 0.14 +
      depthFactor * 0.12 +
      frictionFactor * 0.12 +
      siblingLoad * 0.08;

    return THREE.MathUtils.clamp(pinch, 0, 1);
  }

  // Apply realistic physical spring-damper pulling force to a grabbed block
  applyPullForce(blockId, grabLocalPoint, targetWorldPos, options = {}) {
    const block = this.blocks.get(blockId);
    if (!block || !block.body.isDynamic()) return { forceMag: 0, slipSpeed: 0 };

    const {
      axialStiffness = PULL.AXIAL_STIFFNESS,
      axialDamping = PULL.AXIAL_DAMPING,
      lateralStiffness = PULL.LATERAL_STIFFNESS,
      lateralDamping = PULL.LATERAL_DAMPING,
      maxForce = PULL.MAX_FORCE,
      addTremor = true,
      useCenterOfMass = false,
    } = options;

    this.wakeTowerFromLayer(block.layer);

    const t = block.body.translation();
    const r = block.body.rotation();
    _q1.set(r.x, r.y, r.z, r.w);

    // World position of the grab anchor on the block (reusing scratch vector)
    if (useCenterOfMass) {
      _grabWorld.set(t.x, t.y, t.z);
    } else {
      _grabWorld.copy(grabLocalPoint).applyQuaternion(_q1);
      _grabWorld.x += t.x;
      _grabWorld.y += t.y;
      _grabWorld.z += t.z;
    }

    _longAxis.set(1, 0, 0).applyQuaternion(_q1);
    _longAxis.y = 0;
    if (_longAxis.lengthSq() < 1e-6) _longAxis.set(1, 0, 0);
    _longAxis.normalize();

    _sideAxis.set(0, 0, 1).applyQuaternion(_q1);
    _sideAxis.y = 0;
    if (_sideAxis.lengthSq() < 1e-6) _sideAxis.set(0, 0, 1);
    _sideAxis.normalize();

    const longAxis = _longAxis;
    const sideAxis = _sideAxis;
    const grabWorld = _grabWorld;

    const errX = targetWorldPos.x - grabWorld.x;
    const errZ = targetWorldPos.z - grabWorld.z;

    const errLong = errX * longAxis.x + errZ * longAxis.z;
    const errSide = errX * sideAxis.x + errZ * sideAxis.z;

    // Velocity at grab point: v + w x r_arm
    const lv = block.body.linvel();
    const av = block.body.angvel();
    const rx = grabWorld.x - t.x;
    const ry = grabWorld.y - t.y;
    const rz = grabWorld.z - t.z;

    const vx = lv.x + (av.y * rz - av.z * ry);
    const vz = lv.z + (av.x * ry - av.y * rx);

    const velLong = vx * longAxis.x + vz * longAxis.z;
    const velSide = vx * sideAxis.x + vz * sideAxis.z;

    let fLong = errLong * axialStiffness - velLong * axialDamping;
    let fSide = errSide * lateralStiffness - velSide * lateralDamping;

    // Subtle physiological tension tremor when forcing a pinched/heavy block
    const rawMag = Math.hypot(fLong, fSide);
    if (addTremor && rawMag > PULL.TREMOR_THRESHOLD) {
      const stress = THREE.MathUtils.clamp(
        (rawMag - PULL.TREMOR_THRESHOLD) / (maxForce - PULL.TREMOR_THRESHOLD),
        0,
        1
      );
      const wave =
        Math.sin(this.tremorTime * 41.0) * 0.6 + Math.sin(this.tremorTime * 67.3) * 0.4;
      fSide += wave * stress * PULL.TREMOR_AMPLITUDE;
    }

    // Clamp grip force so heavily pinched blocks resist rather than exploding
    const totalMag = Math.hypot(fLong, fSide);
    if (totalMag > maxForce) {
      const scale = maxForce / totalMag;
      fLong *= scale;
      fSide *= scale;
    }

    const fx = longAxis.x * fLong + sideAxis.x * fSide;
    const fz = longAxis.z * fLong + sideAxis.z * fSide;

    // Realistic finger support: zero upward lift while inside the tower (never increases upper friction),
    // then smoothly supports block weight only once its center overhangs past the tower edge
    const refLayer = block.layer > 0 ? block.layer - 1 : block.layer + 1;
    const refCenter = this.getLayerCenterXZ(refLayer);
    const overhangDist = Math.abs(
      (t.x - refCenter.x) * longAxis.x + (t.z - refCenter.z) * longAxis.z
    );
    const overhangRatio = THREE.MathUtils.clamp((overhangDist - 0.52) / 0.58, 0, 1);
    const supportWeight = -PHYSICS.GRAVITY * block.mass * overhangRatio * 0.96;
    const fy = supportWeight - lv.y * (overhangRatio > 0.05 ? 7.5 : 2.5);

    block.body.resetForces(true);
    block.body.resetTorques(true);

    if (useCenterOfMass) {
      block.body.addForce({ x: fx, y: fy, z: fz }, true);
      block.body.addTorque({ x: -av.x * 2.2, y: -av.y * 2.0, z: -av.z * 2.2 }, true);
    } else {
      block.body.addForceAtPoint(
        { x: fx, y: fy, z: fz },
        { x: grabWorld.x, y: t.y, z: grabWorld.z },
        true
      );
      // Natural finger pinch resists unwanted pitch/roll droop while still permitting yaw twist
      block.body.addTorque({ x: -av.x * 2.0, y: 0, z: -av.z * 2.0 }, true);
    }

    return {
      forceMag: Math.min(totalMag, maxForce),
      slipSpeed: Math.hypot(lv.x, lv.z),
      pos: { x: t.x, y: t.y, z: t.z },
      vel: { x: lv.x, y: lv.y, z: lv.z },
    };
  }

  clearBlockForces(blockId) {
    const block = this.blocks.get(blockId);
    if (!block || !block.body.isDynamic()) return;
    block.body.resetForces(false);
    block.body.resetTorques(false);
  }

  // Check if a pulled block has cleanly cleared the tower footprint
  isBlockExtracted(blockId) {
    const block = this.blocks.get(blockId);
    if (!block || block.extracted) return false;

    const t = block.body.translation();
    const { longAxis } = this.getBlockAxes(blockId);

    // Measure displacement relative to neighboring layers' horizontal center
    const refLayer = block.layer > 0 ? block.layer - 1 : block.layer + 1;
    const center = this.getLayerCenterXZ(refLayer);

    const dx = t.x - center.x;
    const dz = t.z - center.z;
    const along = Math.abs(dx * longAxis.x + dz * longAxis.z);
    const radial = Math.hypot(dx, dz);

    // Ensure it is no longer supporting any block in the layer above
    let supportsAbove = false;
    this.world.contactPairsWith(block.collider, (other) => {
      const otherId = this.colliderToBlockId.get(other.handle);
      if (otherId == null) return;
      const ob = this.blocks.get(otherId);
      if (ob && ob.layer > block.layer) {
        this.world.contactPair(block.collider, other, (manifold) => {
          if (manifold.numContacts() > 0) supportsAbove = true;
        });
      }
    });

    if (radial > BLOCK_LENGTH * 0.96 || along >= BLOCK_LENGTH * 0.86) return true;
    return along >= PULL.EXTRACT_CLEARANCE && !supportsAbove;
  }

  // Transition an extracted block into kinematic hover/lift mode
  detachBlockForPlacement(blockId) {
    const block = this.blocks.get(blockId);
    if (!block) return;
    block.extracted = true;
    block.inTransit = true;
    block.body.resetForces(false);
    block.body.resetTorques(false);
    block.body.setLinvel({ x: 0, y: 0, z: 0 }, false);
    block.body.setAngvel({ x: 0, y: 0, z: 0 }, false);
    block.body.setBodyType(this.RAPIER.RigidBodyType.KinematicPositionBased, true);
    // Turn into sensor while smoothly lifting & hovering above tower so it won't clip the tower side
    block.collider.setSensor(true);
    this.wakeAllBlocks();
  }

  setKinematicPose(blockId, pos, quat) {
    const block = this.blocks.get(blockId);
    if (!block) return;
    block.body.setNextKinematicTranslation({ x: pos.x, y: pos.y, z: pos.z });
    block.body.setNextKinematicRotation({ x: quat.x, y: quat.y, z: quat.z, w: quat.w });
  }

  // Release hovered block back into full dynamic physics on the top layer
  releasePlacedBlock(blockId, targetLayer, slotEstimate, finalPos, finalQuat) {
    const block = this.blocks.get(blockId);
    if (!block) return;

    block.body.setTranslation({ x: finalPos.x, y: finalPos.y, z: finalPos.z }, true);
    block.body.setRotation(
      { x: finalQuat.x, y: finalQuat.y, z: finalQuat.z, w: finalQuat.w },
      true
    );
    block.collider.setSensor(false);
    block.body.setBodyType(this.RAPIER.RigidBodyType.Dynamic, true);
    block.body.setLinvel({ x: 0, y: -0.15, z: 0 }, true);
    block.body.setAngvel({ x: 0, y: 0, z: 0 }, true);

    block.layer = targetLayer;
    block.slot = slotEstimate;
    block.extracted = false;
    block.inTransit = false;
    block.spawnY = finalPos.y;
    this.wakeAllBlocks();
  }

  // Check if the tower has collapsed (skips sleeping bodies for fast idle frames)
  checkCollapse(activePullBlockId = null) {
    const tableThreshold = BLOCK_HEIGHT * 0.82;
    let fallenCount = 0;

    for (const block of this.blocks.values()) {
      if (block.inTransit || block.extracted) continue;
      if (block.id !== activePullBlockId && block.body.isSleeping()) continue;
      if (block.id === activePullBlockId) {
        // Even the actively pulled block shouldn't fall onto the table if it's from layer > 0
        const t = block.body.translation();
        if (block.layer > 0 && t.y < tableThreshold) {
          return true;
        }
        continue;
      }

      const t = block.body.translation();
      const r = block.body.rotation();
      _q1.set(r.x, r.y, r.z, r.w);
      _v1.set(0, 1, 0).applyQuaternion(_q1);

      // 1. Any non-ground-layer block touching the table = instant collapse
      if (block.layer > 0 && t.y < tableThreshold) {
        return true;
      }

      // 2. Any block dropped more than ~1.55 layers below its resting level = collapse
      const expectedY = (block.layer + 0.5) * BLOCK_HEIGHT;
      if (block.layer >= 2 && t.y < expectedY - BLOCK_HEIGHT * 1.55) {
        return true;
      }

      // 3. Severe toppling tilt (> 44 degrees off horizontal)
      if (_v1.y < 0.72) {
        fallenCount++;
        if (fallenCount >= 1) return true;
      }

      // 4. Block fell off the table / far away from tower center
      if (Math.hypot(t.x, t.z) > BLOCK_LENGTH * 1.55 && block.layer > 0) {
        return true;
      }
    }

    return false;
  }

  // Check whether tower velocities have calmed down after a placement
  isTowerSettled() {
    for (const block of this.blocks.values()) {
      if (block.inTransit || block.extracted) continue;
      const lv = block.body.linvel();
      const av = block.body.angvel();
      const linSpeed = Math.hypot(lv.x, lv.y, lv.z);
      const angSpeed = Math.hypot(av.x, av.y, av.z);
      if (linSpeed > 0.085 || angSpeed > 0.14) {
        return false;
      }
    }
    return true;
  }

  // Overall tower sway/tilt metric (useful for subtle audio/AI awareness)
  getTowerTilt() {
    const com = this.getTowerCenterOfMass(2);
    const base = this.getLayerCenterXZ(0);
    return {
      dx: com.x - base.x,
      dz: com.z - base.z,
      magnitude: Math.hypot(com.x - base.x, com.z - base.z),
    };
  }
}

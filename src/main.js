import * as THREE from 'three';
import {
  BLOCK_WIDTH,
  BLOCK_LENGTH,
  BLOCK_HEIGHT,
  PLACE,
  GAME_STATE,
  TURN,
} from './constants.js';
import { JengaGraphics } from './graphics.js';
import { JengaPhysics } from './physics.js';
import { OrbitalCamera } from './camera.js';
import { WoodAudio } from './audio.js';
import { JengaCPU } from './cpu.js';
import { JengaParticles } from './particles.js';

const _up = new THREE.Vector3(0, 1, 0);

class JengaGame {
  constructor() {
    this.canvas = document.getElementById('scene');
    this.overlayEl = document.getElementById('gameover-overlay');
    this.gameoverMessageEl = document.getElementById('gameover-message');

    this.graphics = new JengaGraphics(this.canvas);
    this.particles = new JengaParticles(this.graphics.scene);
    this.physics = new JengaPhysics();
    this.camera = new OrbitalCamera(this.graphics.camera);
    this.audio = new WoodAudio();
    this.cpu = new JengaCPU(this.physics);

    this.raycaster = new THREE.Raycaster();
    this.pointerNDC = new THREE.Vector2();
    this._dustRaycaster = new THREE.Raycaster();
    this._camRight = new THREE.Vector3();
    this._camUp = new THREE.Vector3();
    this._pointerAirVel = new THREE.Vector3();
    this._lastAirMoveTime = performance.now();
    this._cachedTowerHeight = 5.4;

    // Game state
    this.state = GAME_STATE.PLAYER_EXTRACT;
    this.turn = TURN.PLAYER;

    // Player pull state
    this.dragMode = 'none'; // 'none' | 'orbit' | 'pan' | 'pull' | 'place_or_orbit'
    this.lastPointer = { x: 0, y: 0 };
    this.downPointer = { x: 0, y: 0 };
    this.hoveredBlockId = null;
    this.grabbedBlockId = null;
    this.grabLocalPoint = new THREE.Vector3();
    this.grabPlaneY = 0;
    this.pullTargetWorld = new THREE.Vector3();

    // Player placement state
    this.placingBlockId = null;
    this.placeSubphase = 'idle'; // 'lift' | 'hover' | 'lower'
    this.placeTimer = 0;
    this.placeLiftStartPos = new THREE.Vector3();
    this.placeLiftStartQuat = new THREE.Quaternion();
    this.placeCurrentPos = new THREE.Vector3();
    this.placeDesiredPos = new THREE.Vector3();
    this.placeQuat = new THREE.Quaternion();
    this.placeSurface = null;
    this.placeLowerStartPos = new THREE.Vector3();
    this.placeReleasePos = new THREE.Vector3();

    // Settling & CPU timers
    this.settlingActor = TURN.PLAYER;
    this.settleTimer = 0;
    this.cpuThinkTimer = 0;
    this.collapseOverlayTimer = null;

    // Multi-touch pinch & two-finger vertical pan state
    this.activeTouches = new Map();
    this.lastPinchDist = 0;
    this.lastPinchMidY = 0;
    this.lastWasPortrait = window.innerWidth < window.innerHeight;

    // Hover raycast throttling (max 1 raycast per rAF) & adaptive DPR monitor
    this.pendingHoverPos = null;
    this.frameTimeAccum = 0;
    this.frameCountAccum = 0;

    this.lastFrameTime = performance.now();
  }

  async start() {
    await this.physics.init();

    this.physics.onImpact = (intensity, isTable, pos, vel) => {
      this.audio.playWoodImpact(intensity, isTable);
      if (pos && vel) {
        this.particles.emitImpactSawdust(pos, vel, intensity, isTable);
      }
    };

    this.graphics.onResize = (w, h) => {
      const isPortrait = w < h;
      if (isPortrait !== this.lastWasPortrait) {
        this.lastWasPortrait = isPortrait;
        this.camera.adaptToViewport(w, h, false);
      }
    };

    this._bindEvents();
    this.startNewGame();

    this.lastFrameTime = performance.now();
    requestAnimationFrame((t) => this._loop(t));
  }

  startNewGame() {
    if (this.collapseOverlayTimer) {
      clearTimeout(this.collapseOverlayTimer);
      this.collapseOverlayTimer = null;
    }

    this.audio.stopScrape();
    this.particles.clearSawdust();
    this.overlayEl.classList.add('hidden');
    this.graphics.clearBlocks();

    const blocks = this.physics.resetTower();
    this.graphics.setBlocks(blocks);
    this._syncAllMeshes(true);
    this.graphics.markShadowsDirty();

    this.state = GAME_STATE.PLAYER_EXTRACT;
    this.turn = TURN.PLAYER;

    this.dragMode = 'none';
    this.hoveredBlockId = null;
    this.grabbedBlockId = null;
    this.placingBlockId = null;
    this.placeSubphase = 'idle';
    this.cpu.reset();

    const h = this.physics.getTowerHeight();
    this._cachedTowerHeight = h;
    this.camera.reset(h);
    this.graphics.updateLightingFocus(h * 0.5);
    this._updateCursor();
  }

  _updateCursor() {
    this.canvas.classList.remove('grabbing', 'can-pull', 'placing');
    if (this.dragMode === 'orbit' || this.dragMode === 'pan' || this.dragMode === 'pull') {
      this.canvas.classList.add('grabbing');
    } else if (this.state === GAME_STATE.PLAYER_PLACE && this.placeSubphase === 'hover') {
      this.canvas.classList.add('placing');
    } else if (this.state === GAME_STATE.PLAYER_EXTRACT && this.hoveredBlockId !== null) {
      this.canvas.classList.add('can-pull');
    }
  }

  _bindEvents() {
    const c = this.canvas;

    c.addEventListener('contextmenu', (e) => e.preventDefault());

    c.addEventListener('pointerdown', (e) => this._onPointerDown(e));
    window.addEventListener('pointermove', (e) => this._onPointerMove(e));
    window.addEventListener('pointerup', (e) => this._onPointerUp(e));
    window.addEventListener('pointercancel', (e) => this._onPointerUp(e));

    c.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        this.camera.zoomByWheel(e.deltaY);
      },
      { passive: false }
    );

    this.overlayEl.addEventListener('click', () => {
      if (this.state === GAME_STATE.COLLAPSED) {
        this.audio.unlock();
        this.startNewGame();
      }
    });

    window.addEventListener('keydown', (e) => {
      if (this.state === GAME_STATE.COLLAPSED && (e.code === 'Space' || e.code === 'Enter')) {
        e.preventDefault();
        this.startNewGame();
      }
    });
  }

  _updatePointerNDC(clientX, clientY) {
    const rect = this.canvas.getBoundingClientRect();
    this.pointerNDC.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    this.pointerNDC.y = -((clientY - rect.top) / rect.height) * 2 + 1;
  }

  _raycastBlocks(clientX, clientY) {
    this._updatePointerNDC(clientX, clientY);
    this.raycaster.setFromCamera(this.pointerNDC, this.graphics.camera);
    const meshes = this.graphics.getBlockMeshArray();
    const hits = this.raycaster.intersectObjects(meshes, false);
    if (hits.length === 0) return null;
    const hit = hits[0];
    const blockId = this.graphics.resolveBlockIdFromHit(hit);
    if (blockId == null) return null;
    return {
      blockId,
      point: hit.point.clone(),
      mesh: hit.object,
    };
  }

  // Robust horizontal-plane raycast with anti-infinity fallback for low side-on camera angles
  _intersectHorizontalPlane(clientX, clientY, planeY, referencePoint) {
    this._updatePointerNDC(clientX, clientY);
    this.raycaster.setFromCamera(this.pointerNDC, this.graphics.camera);
    const ray = this.raycaster.ray;

    if (Math.abs(ray.direction.y) > 0.20) {
      const t = (planeY - ray.origin.y) / ray.direction.y;
      if (t > 0 && t < 40) {
        const pt = ray.origin.clone().addScaledVector(ray.direction, t);
        // Clamp reach radius around reference point
        const dx = pt.x - referencePoint.x;
        const dz = pt.z - referencePoint.z;
        const dist = Math.hypot(dx, dz);
        const maxDist = 2.8;
        if (dist > maxDist) {
          pt.x = referencePoint.x + (dx / dist) * maxDist;
          pt.z = referencePoint.z + (dz / dist) * maxDist;
        }
        return pt;
      }
    }

    // Fallback when viewing nearly level with the block: intersect camera-facing plane through referencePoint
    const camForward = new THREE.Vector3();
    this.graphics.camera.getWorldDirection(camForward);
    camForward.y = 0;
    if (camForward.lengthSq() < 1e-4) camForward.set(0, 0, -1);
    camForward.normalize();

    const fallbackPlane = new THREE.Plane().setFromNormalAndCoplanarPoint(
      camForward,
      referencePoint
    );
    const out = new THREE.Vector3();
    if (ray.intersectPlane(fallbackPlane, out)) {
      out.y = planeY;
      return out;
    }
    return referencePoint.clone();
  }

  _onPointerDown(e) {
    this.audio.unlock();

    // Track multi-touch for pinch zoom + 2-finger vertical pan
    if (e.pointerType === 'touch') {
      this.activeTouches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.activeTouches.size === 2) {
        this._cancelActivePull();
        this.dragMode = 'none';
        const pts = Array.from(this.activeTouches.values());
        this.lastPinchDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
        this.lastPinchMidY = (pts[0].y + pts[1].y) * 0.5;
        return;
      }
    }

    this.lastPointer.x = e.clientX;
    this.lastPointer.y = e.clientY;
    this.downPointer.x = e.clientX;
    this.downPointer.y = e.clientY;

    // Right-click always rotates camera
    if (e.button === 2) {
      this.dragMode = 'orbit';
      this._updateCursor();
      return;
    }

    // Middle-click or Shift+Left pans camera height vertically
    if (e.button === 1 || (e.button === 0 && e.shiftKey)) {
      this.dragMode = 'pan';
      this._updateCursor();
      return;
    }

    if (e.button !== 0) return;

    // Left-click during player extract: grab legal block OR orbit camera on background/illegal
    if (this.state === GAME_STATE.PLAYER_EXTRACT) {
      const hit = this._raycastBlocks(e.clientX, e.clientY);
      if (hit && this.physics.isBlockLegalToExtract(hit.blockId)) {
        const tf = this.physics.getBlockWorldTransform(hit.blockId);
        const invQuat = tf.quaternion.clone().invert();
        this.grabLocalPoint.copy(hit.point).sub(tf.position).applyQuaternion(invQuat);
        this.grabPlaneY = hit.point.y;
        this.pullTargetWorld.copy(hit.point);
        this.grabbedBlockId = hit.blockId;
        this.hoveredBlockId = hit.blockId;
        this.dragMode = 'pull';
        this.graphics.setHighlights({ activeId: hit.blockId });
        this._updateCursor();
        return;
      }
      // Clicked empty space, table, or illegal top block -> smooth click-drag rotation!
      this.dragMode = 'orbit';
      this._updateCursor();
      return;
    }

    // Left-click / touch during player place:
    // - Desktop mouse: move hovers block, drag orbits camera, clean click drops block
    // - Mobile touch: touch on hovering block (or upper tower) drags block position;
    //                 touch on empty background drags camera orbit; clean tap anywhere drops block!
    if (this.state === GAME_STATE.PLAYER_PLACE) {
      if (e.pointerType === 'touch' && this.placeSubphase === 'hover' && this.placingBlockId !== null) {
        const hit = this._raycastBlocks(e.clientX, e.clientY);
        const touchedHoverBlock =
          hit &&
          (hit.blockId === this.placingBlockId ||
            (this.placeSurface &&
              hit.point.y >= this.placeSurface.surfaceY - BLOCK_HEIGHT * 1.2));
        this.dragMode = touchedHoverBlock ? 'place_drag_or_drop' : 'place_or_orbit';
        return;
      }
      this.dragMode = 'place_or_orbit';
      return;
    }

    // In all other states (CPU turn, Settling, Collapsed), left-drag rotates the tower view
    this.dragMode = 'orbit';
    this._updateCursor();
  }

  _onPointerMove(e) {
    // Handle 2-finger pinch zoom & vertical pan on touch devices
    if (e.pointerType === 'touch' && this.activeTouches.has(e.pointerId)) {
      this.activeTouches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.activeTouches.size === 2) {
        const pts = Array.from(this.activeTouches.values());
        const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
        const midY = (pts[0].y + pts[1].y) * 0.5;
        if (this.lastPinchDist > 10 && dist > 10) {
          this.camera.zoomByPinch(dist / this.lastPinchDist);
        }
        if (this.lastPinchMidY > 0) {
          this.camera.panVertical(midY - this.lastPinchMidY);
        }
        this.lastPinchDist = dist;
        this.lastPinchMidY = midY;
        return;
      }
    }

    const dx = e.clientX - this.lastPointer.x;
    const dy = e.clientY - this.lastPointer.y;
    this.lastPointer.x = e.clientX;
    this.lastPointer.y = e.clientY;

    // Feed mouse air-wake interaction to spotlight dust particles
    const moveDist = Math.hypot(dx, dy);
    if (moveDist > 0.5) {
      const now = performance.now();
      const dtMove = Math.max(0.008, Math.min(0.06, (now - this._lastAirMoveTime) / 1000));
      this._lastAirMoveTime = now;

      this._updatePointerNDC(e.clientX, e.clientY);
      this._dustRaycaster.setFromCamera(this.pointerNDC, this.graphics.camera);

      // Map screen-space pointer velocity onto camera-aligned world Right & Up axes
      this._camRight.setFromMatrixColumn(this.graphics.camera.matrixWorld, 0);
      this._camUp.setFromMatrixColumn(this.graphics.camera.matrixWorld, 1);

      const scale = 0.011 / dtMove;
      this._pointerAirVel
        .copy(this._camRight)
        .multiplyScalar(dx * scale)
        .addScaledVector(this._camUp, -dy * scale);

      const maxAirSpeed = 10.0;
      if (this._pointerAirVel.length() > maxAirSpeed) {
        this._pointerAirVel.setLength(maxAirSpeed);
      }

      const speedNorm = THREE.MathUtils.clamp((moveDist / dtMove) / 750, 0.12, 1.0);
      this.particles.setPointerInteraction(
        this._dustRaycaster.ray.origin,
        this._dustRaycaster.ray.direction,
        this._pointerAirVel,
        speedNorm
      );
    }

    const tapThreshold = e.pointerType === 'touch' ? 9 : 6;

    if (this.dragMode === 'place_or_orbit') {
      const moved = Math.hypot(
        e.clientX - this.downPointer.x,
        e.clientY - this.downPointer.y
      );
      if (moved > tapThreshold) {
        this.dragMode = 'orbit';
        this._updateCursor();
      }
    } else if (this.dragMode === 'place_drag_or_drop') {
      const moved = Math.hypot(
        e.clientX - this.downPointer.x,
        e.clientY - this.downPointer.y
      );
      if (moved > tapThreshold) {
        this.dragMode = 'place_drag';
        this._updateCursor();
      }
    }

    if (this.dragMode === 'place_drag') {
      if (this.state === GAME_STATE.PLAYER_PLACE && this.placeSubphase === 'hover') {
        this._updatePlayerPlaceTarget(e.clientX, e.clientY);
      }
      return;
    }

    if (this.dragMode === 'orbit') {
      this.camera.rotateByPixels(dx, dy, e.pointerType === 'touch');
      return;
    }

    if (this.dragMode === 'pan') {
      this.camera.panVertical(dy);
      return;
    }

    if (this.dragMode === 'pull' && this.grabbedBlockId !== null) {
      const tf = this.physics.getBlockWorldTransform(this.grabbedBlockId);
      if (tf) {
        const pt = this._intersectHorizontalPlane(
          e.clientX,
          e.clientY,
          this.grabPlaneY,
          tf.position
        );
        this.pullTargetWorld.copy(pt);
      }
      return;
    }

    // Free hover updates when not dragging (defer raycast to once per animation frame)
    if (this.dragMode === 'none') {
      if (this.state === GAME_STATE.PLAYER_EXTRACT) {
        this.pendingHoverPos = { x: e.clientX, y: e.clientY };
      } else if (this.state === GAME_STATE.PLAYER_PLACE && this.placeSubphase === 'hover') {
        this._updatePlayerPlaceTarget(e.clientX, e.clientY);
      }
    }
  }

  _onPointerUp(e) {
    if (e.pointerType === 'touch') {
      this.activeTouches.delete(e.pointerId);
      if (this.activeTouches.size < 2) {
        this.lastPinchDist = 0;
        this.lastPinchMidY = 0;
      }
    }

    if (this.dragMode === 'pull') {
      this._cancelActivePull();
    } else if (this.dragMode === 'place_or_orbit' || this.dragMode === 'place_drag_or_drop') {
      // Clean click / tap during PLAYER_PLACE drops the block onto the tower!
      if (this.state === GAME_STATE.PLAYER_PLACE && this.placeSubphase === 'hover') {
        this._commitPlayerPlace();
      }
    }

    this.dragMode = 'none';
    this._updateCursor();
  }

  _cancelActivePull() {
    if (this.grabbedBlockId !== null) {
      this.physics.clearBlockForces(this.grabbedBlockId);
      this.grabbedBlockId = null;
      this.audio.stopScrape();
      this.graphics.setHighlights({ hoveredId: this.hoveredBlockId });
    }
  }

  // Begin player placement phase after clean block extraction
  _beginPlayerPlace(blockId) {
    this.audio.playExtractPop();
    this.audio.stopScrape();

    const tf = this.physics.getBlockWorldTransform(blockId);
    this.placeLiftStartPos.copy(tf.position);
    this.placeLiftStartQuat.copy(tf.quaternion);

    this.physics.detachBlockForPlacement(blockId);

    this.placingBlockId = blockId;
    this.grabbedBlockId = null;
    this.hoveredBlockId = null;
    this.dragMode = 'none';

    this.placeSurface = this.physics.getPlacementSurfaceInfo();
    const block = this.physics.getBlock(blockId);
    const isOdd = this.placeSurface.targetLayer % 2 === 1;

    // Start hovering over the first open slot on the top layer
    const openSlot = this._findPreferredOpenSlot(this.placeSurface);
    const slotOffset = openSlot * BLOCK_WIDTH;
    const hoverY = this.placeSurface.surfaceY + block.height * 0.5 + PLACE.HOVER_HEIGHT;

    const startHoverX = this.placeSurface.centerX + (isOdd ? slotOffset : 0);
    const startHoverZ = this.placeSurface.centerZ + (isOdd ? 0 : slotOffset);

    this.placeDesiredPos.set(startHoverX, hoverY, startHoverZ);
    this.placeCurrentPos.copy(this.placeLiftStartPos);
    this.placeQuat.setFromAxisAngle(_up, this.placeSurface.yaw);

    this.state = GAME_STATE.PLAYER_PLACE;
    this.placeSubphase = 'lift';
    this.placeTimer = 0;

    this.graphics.setHighlights({ activeId: blockId });
    // Smoothly frame the top of the tower so placement is crisp and readable
    this.camera.focusHeight(this.placeSurface.surfaceY - 0.15, Math.min(this.camera.targetPolar, 0.92));
    this._updateCursor();
  }

  _findPreferredOpenSlot(surface) {
    const isOdd = surface.targetLayer % 2 === 1;
    const occupied = new Set();
    for (const b of surface.existingBlocks) {
      const t = b.body.translation();
      const lat = isOdd ? t.x - surface.centerX : t.z - surface.centerZ;
      if (lat < -BLOCK_WIDTH * 0.45) occupied.add(-1);
      else if (lat > BLOCK_WIDTH * 0.45) occupied.add(1);
      else occupied.add(0);
    }
    for (const slot of [0, -1, 1]) {
      if (!occupied.has(slot)) return slot;
    }
    return 0;
  }

  _updatePlayerPlaceTarget(clientX, clientY) {
    if (!this.placeSurface || !this.placingBlockId) return;
    const block = this.physics.getBlock(this.placingBlockId);
    const hoverY = this.placeSurface.surfaceY + block.height * 0.5 + PLACE.HOVER_HEIGHT;

    const ref = new THREE.Vector3(this.placeSurface.centerX, hoverY, this.placeSurface.centerZ);
    const hit = this._intersectHorizontalPlane(clientX, clientY, hoverY, ref);

    const isOdd = this.placeSurface.targetLayer % 2 === 1;
    let lat = isOdd ? hit.x - this.placeSurface.centerX : hit.z - this.placeSurface.centerZ;
    let axial = isOdd ? hit.z - this.placeSurface.centerZ : hit.x - this.placeSurface.centerX;

    // Clamp to realistic placement envelope around the top of the tower
    lat = THREE.MathUtils.clamp(lat, -PLACE.LATERAL_LIMIT, PLACE.LATERAL_LIMIT);
    axial = THREE.MathUtils.clamp(axial, -PLACE.AXIAL_LIMIT, PLACE.AXIAL_LIMIT);

    // Prevent impossible interpenetration with sibling blocks already resting on this same top layer
    lat = this._avoidExistingTopBlocks(lat, this.placeSurface);

    const x = this.placeSurface.centerX + (isOdd ? lat : axial);
    const z = this.placeSurface.centerZ + (isOdd ? axial : lat);
    this.placeDesiredPos.set(x, hoverY, z);
  }

  _avoidExistingTopBlocks(lat, surface) {
    const isOdd = surface.targetLayer % 2 === 1;
    const minSep = BLOCK_WIDTH + 0.012;
    let adjusted = lat;

    // Two relaxation passes guarantee clearance when 2 blocks already sit on top
    for (let pass = 0; pass < 2; pass++) {
      for (const b of surface.existingBlocks) {
        const t = b.body.translation();
        const bLat = isOdd ? t.x - surface.centerX : t.z - surface.centerZ;
        const diff = adjusted - bLat;
        if (Math.abs(diff) < minSep) {
          const dir = diff === 0 ? (bLat >= 0 ? -1 : 1) : Math.sign(diff);
          adjusted = bLat + dir * minSep;
        }
      }
    }

    return THREE.MathUtils.clamp(adjusted, -PLACE.LATERAL_LIMIT, PLACE.LATERAL_LIMIT);
  }

  _commitPlayerPlace() {
    if (!this.placingBlockId || !this.placeSurface) return;
    const block = this.physics.getBlock(this.placingBlockId);
    const releaseY =
      this.placeSurface.surfaceY + block.height * 0.5 + PLACE.RELEASE_CLEARANCE;

    this.placeLowerStartPos.copy(this.placeCurrentPos);
    this.placeReleasePos.set(this.placeCurrentPos.x, releaseY, this.placeCurrentPos.z);
    this.placeSubphase = 'lower';
    this.placeTimer = 0;
    this._updateCursor();
  }

  _stepPlayerPlace(dt) {
    if (!this.placingBlockId || !this.placeSurface) return;
    this.placeTimer += dt;

    if (this.placeSubphase === 'lift') {
      const duration = 0.52;
      const u = Math.min(1, this.placeTimer / duration);
      const ease = u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;

      this.placeCurrentPos.lerpVectors(this.placeLiftStartPos, this.placeDesiredPos, ease);
      this.placeCurrentPos.y += Math.sin(u * Math.PI) * 0.72;

      const curQuat = new THREE.Quaternion().slerpQuaternions(
        this.placeLiftStartQuat,
        this.placeQuat,
        ease
      );
      this.physics.setKinematicPose(this.placingBlockId, this.placeCurrentPos, curQuat);

      if (u >= 1) {
        this.placeSubphase = 'hover';
        this.placeTimer = 0;
        this._updateCursor();
      }
      return;
    }

    if (this.placeSubphase === 'hover') {
      // Smooth tactile following of cursor across the top layer
      const alpha = 1 - Math.exp(-16 * dt);
      this.placeCurrentPos.lerp(this.placeDesiredPos, alpha);
      this.physics.setKinematicPose(this.placingBlockId, this.placeCurrentPos, this.placeQuat);

      this.graphics.updatePlacementGuide(
        this.placeCurrentPos.x,
        this.placeSurface.surfaceY,
        this.placeCurrentPos.z,
        this.placeSurface.yaw,
        true
      );
      return;
    }

    if (this.placeSubphase === 'lower') {
      const duration = 0.22;
      const u = Math.min(1, this.placeTimer / duration);
      const ease = 1 - Math.pow(1 - u, 2);

      this.placeCurrentPos.lerpVectors(this.placeLowerStartPos, this.placeReleasePos, ease);
      this.physics.setKinematicPose(this.placingBlockId, this.placeCurrentPos, this.placeQuat);

      this.graphics.updatePlacementGuide(
        this.placeCurrentPos.x,
        this.placeSurface.surfaceY,
        this.placeCurrentPos.z,
        this.placeSurface.yaw,
        true
      );

      if (u >= 1) {
        const isOdd = this.placeSurface.targetLayer % 2 === 1;
        const lat = isOdd
          ? this.placeReleasePos.x - this.placeSurface.centerX
          : this.placeReleasePos.z - this.placeSurface.centerZ;
        const slotEstimate =
          lat < -BLOCK_WIDTH * 0.45 ? -1 : lat > BLOCK_WIDTH * 0.45 ? 1 : 0;

        this.physics.releasePlacedBlock(
          this.placingBlockId,
          this.placeSurface.targetLayer,
          slotEstimate,
          this.placeReleasePos,
          this.placeQuat
        );

        this.graphics.hidePlacementGuide();
        this.graphics.setHighlights({});
        this.placingBlockId = null;
        this.placeSubphase = 'idle';
        this._enterSettling(TURN.PLAYER);
      }
    }
  }

  _enterSettling(actor) {
    this.state = GAME_STATE.SETTLING;
    this.settlingActor = actor;
    this.settleTimer = 0;
    this._updateCursor();
  }

  _triggerCollapse(culpritTurn) {
    if (this.state === GAME_STATE.COLLAPSED) return;

    this._cancelActivePull();
    this.audio.stopScrape();
    this.graphics.hidePlacementGuide();
    this.graphics.setHighlights({});

    // If a block was currently in kinematic hover when the tower below fell, drop it into physics too!
    if (this.placingBlockId !== null) {
      const b = this.physics.getBlock(this.placingBlockId);
      if (b && b.inTransit) {
        const tf = this.physics.getBlockWorldTransform(this.placingBlockId);
        this.physics.releasePlacedBlock(
          this.placingBlockId,
          this.physics.getTopPlacementLayer(),
          0,
          tf.position,
          tf.quaternion
        );
      }
      this.placingBlockId = null;
    }

    if (this.cpu.currentBlockId !== null) {
      const cb = this.physics.getBlock(this.cpu.currentBlockId);
      if (cb && cb.inTransit) {
        const tf = this.physics.getBlockWorldTransform(this.cpu.currentBlockId);
        this.physics.releasePlacedBlock(
          this.cpu.currentBlockId,
          this.physics.getTopPlacementLayer(),
          0,
          tf.position,
          tf.quaternion
        );
      }
      this.physics.clearBlockForces(this.cpu.currentBlockId);
    }

    this.state = GAME_STATE.COLLAPSED;
    this.dragMode = 'none';
    this._updateCursor();

    const playerWon = culpritTurn === TURN.CPU;

    // Show simple translucent black overlay with win/loss message after watching the collapse
    this.collapseOverlayTimer = setTimeout(() => {
      if (this.state !== GAME_STATE.COLLAPSED) return;
      this.gameoverMessageEl.textContent = playerWon ? '이겼습니다.' : '패배했습니다.';
      this.overlayEl.classList.remove('hidden');
    }, 1450);
  }

  _syncAllMeshes(forceAll = false) {
    let anyMoved = false;
    for (const block of this.physics.blocks.values()) {
      if (!forceAll && !block.inTransit && block.body.isSleeping()) {
        continue;
      }
      const t = block.body.translation();
      const r = block.body.rotation();
      if (this.graphics.syncBlockTransform(block.id, t, r, forceAll)) {
        anyMoved = true;
      }
    }
    return anyMoved;
  }

  _loop(now) {
    requestAnimationFrame((t) => this._loop(t));

    const rawDtMs = now - this.lastFrameTime;
    const dt = Math.min(rawDtMs / 1000, 0.05);
    this.lastFrameTime = now;

    // Lightweight adaptive pixel-ratio guard for integrated GPUs / HiDPI displays
    if (rawDtMs > 0 && rawDtMs < 500) {
      this.frameTimeAccum += rawDtMs;
      this.frameCountAccum++;
      if (this.frameCountAccum >= 15) {
        const avgMs = this.frameTimeAccum / this.frameCountAccum;
        if (avgMs > 24 && this.graphics.currentPixelRatio > 1.02) {
          this.graphics.setAdaptivePixelRatio(this.graphics.currentPixelRatio - 0.25);
        }
        this.frameTimeAccum = 0;
        this.frameCountAccum = 0;
      }
    }

    // Throttled hover raycast (at most once per rAF instead of every high-frequency pointermove)
    if (
      this.pendingHoverPos !== null &&
      this.dragMode === 'none' &&
      this.state === GAME_STATE.PLAYER_EXTRACT
    ) {
      const { x, y } = this.pendingHoverPos;
      this.pendingHoverPos = null;
      const hit = this._raycastBlocks(x, y);
      const nextHover =
        hit && this.physics.isBlockLegalToExtract(hit.blockId) ? hit.blockId : null;
      if (nextHover !== this.hoveredBlockId) {
        this.hoveredBlockId = nextHover;
        this.graphics.setHighlights({ hoveredId: nextHover });
        this._updateCursor();
      }
    }

    // 1. State-specific non-physics updates & transitions
    if (this.state === GAME_STATE.PLAYER_PLACE) {
      this._stepPlayerPlace(dt);
    } else if (this.state === GAME_STATE.CPU_THINK) {
      this.cpuThinkTimer -= dt;
      if (this.cpuThinkTimer <= 0) {
        const chosenId = this.cpu.planMove();
        if (chosenId === null) {
          this.state = GAME_STATE.PLAYER_EXTRACT;
          this.turn = TURN.PLAYER;
        } else {
          this.state = GAME_STATE.CPU_EXTRACT;
          this.graphics.setHighlights({ cpuId: chosenId });
        }
      }
    } else if (this.state === GAME_STATE.CPU_PLACE) {
      const released = this.cpu.stepPlace(dt);
      if (released) {
        this.graphics.setHighlights({});
        this._enterSettling(TURN.CPU);
      }
    }

    // 2. Fixed-timestep Rapier3D physics with per-substep force application
    let latestScrapeSpeed = 0;
    let latestLoadRatio = 0;
    let latestSlidePos = null;
    let latestSlideVel = null;
    let extractedBlockId = null;

    this.physics.step(dt, (fixedDt) => {
      if (
        this.state === GAME_STATE.PLAYER_EXTRACT &&
        this.dragMode === 'pull' &&
        this.grabbedBlockId !== null
      ) {
        const res = this.physics.applyPullForce(
          this.grabbedBlockId,
          this.grabLocalPoint,
          this.pullTargetWorld,
          { addTremor: true, useCenterOfMass: false }
        );
        latestScrapeSpeed = res.slipSpeed;
        latestLoadRatio = res.forceMag / 38.0;
        if (res.pos) {
          latestSlidePos = res.pos;
          latestSlideVel = res.vel;
        }

        if (this.physics.isBlockExtracted(this.grabbedBlockId)) {
          extractedBlockId = this.grabbedBlockId;
        }
      } else if (this.state === GAME_STATE.CPU_EXTRACT) {
        const res = this.cpu.stepExtract(fixedDt);
        if (res.blockId !== null) {
          this.graphics.setHighlights({ cpuId: res.blockId });
        }
        latestScrapeSpeed = res.slipSpeed;
        latestLoadRatio = res.forceMag / 36.0;
        if (res.pos) {
          latestSlidePos = res.pos;
          latestSlideVel = res.vel;
        }

        if (res.done && res.blockId !== null) {
          extractedBlockId = res.blockId;
        }
      }
    });

    // Modulate wood-on-wood sliding sound & emit directional sawdust shavings along motion vector
    if (
      (this.state === GAME_STATE.PLAYER_EXTRACT && this.dragMode === 'pull') ||
      this.state === GAME_STATE.CPU_EXTRACT
    ) {
      this.audio.setScrape(latestScrapeSpeed, latestLoadRatio);
      if (latestSlidePos && latestSlideVel) {
        this.particles.emitSlidingSawdust(dt, latestSlidePos, latestSlideVel, latestLoadRatio);
      }
    } else {
      this.audio.stopScrape();
    }

    // 3. Handle block extraction transitions
    if (extractedBlockId !== null) {
      if (latestSlidePos && latestSlideVel) {
        this.particles.emitSawdust({
          x: latestSlidePos.x,
          y: latestSlidePos.y,
          z: latestSlidePos.z,
          vx: latestSlideVel.x,
          vy: latestSlideVel.y + 0.15,
          vz: latestSlideVel.z,
          count: 10,
          spreadPos: 0.30,
          spreadVel: 0.62,
          speedBias: 0.9,
          sizeScale: 1.05,
        });
      }
      if (this.state === GAME_STATE.PLAYER_EXTRACT) {
        this._beginPlayerPlace(extractedBlockId);
      } else if (this.state === GAME_STATE.CPU_EXTRACT) {
        this.audio.playExtractPop();
        this.audio.stopScrape();
        this.cpu.beginPlace(extractedBlockId);
        this.state = GAME_STATE.CPU_PLACE;
        const h = this.physics.getTowerHeight();
        this.camera.focusHeight(h * 0.72);
      }
    }

    // 4. Collapse detection (active in every playing state)
    if (this.state !== GAME_STATE.COLLAPSED) {
      const activeId =
        this.state === GAME_STATE.PLAYER_EXTRACT
          ? this.grabbedBlockId
          : this.state === GAME_STATE.CPU_EXTRACT
            ? this.cpu.currentBlockId
            : null;

      if (this.physics.checkCollapse(activeId)) {
        const culprit =
          this.state === GAME_STATE.CPU_EXTRACT ||
          this.state === GAME_STATE.CPU_PLACE ||
          (this.state === GAME_STATE.SETTLING && this.settlingActor === TURN.CPU)
            ? TURN.CPU
            : TURN.PLAYER;
        this._triggerCollapse(culprit);
      }
    }

    // 5. Settling verification after placement
    if (this.state === GAME_STATE.SETTLING) {
      this.settleTimer += dt;
      const settled =
        this.settleTimer >= PLACE.SETTLE_TIME &&
        (this.physics.isTowerSettled() || this.settleTimer >= 2.6);

      if (settled) {
        const towerH = this.physics.getTowerHeight();
        this._cachedTowerHeight = towerH;
        this.graphics.updateLightingFocus(towerH * 0.5);

        if (this.settlingActor === TURN.PLAYER) {
          this.turn = TURN.CPU;
          this.state = GAME_STATE.CPU_THINK;
          this.cpuThinkTimer = 0.55;
          this.camera.focusHeight(towerH * 0.52);
        } else {
          this.turn = TURN.PLAYER;
          this.state = GAME_STATE.PLAYER_EXTRACT;
          this.camera.focusHeight(towerH * 0.52);
        }
        this._updateCursor();
      }
    }

    // 6. Sync awake physics -> 3D meshes, refresh shadows ONLY if blocks moved, update particles & camera, render!
    const anyMoved = this._syncAllMeshes(false);
    if (anyMoved) {
      this.graphics.markShadowsDirty();
    }
    this.camera.update(dt);
    this.particles.update(
      dt,
      this.graphics.keyLight.position,
      this.graphics.keyLight.target.position,
      this.graphics.currentPixelRatio,
      this.graphics.camera.position,
      this._cachedTowerHeight
    );
    this.graphics.render();
  }
}

const game = new JengaGame();
game.start().catch((err) => {
  console.error('Failed to initialize 3D Jenga:', err);
});

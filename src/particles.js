import * as THREE from 'three';

const MAX_SAWDUST = 360;
const DUST_COUNT = 200;

// Procedural irregular tiny wood-chip / sawdust flake sprite texture
function createSawdustTexture() {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, size, size);

  // Irregular jagged wood shaving / sawdust speck (not a generic circle!)
  ctx.save();
  ctx.translate(size / 2, size / 2);
  ctx.beginPath();
  ctx.moveTo(-22, -6);
  ctx.lineTo(-8, -17);
  ctx.lineTo(14, -12);
  ctx.lineTo(24, 2);
  ctx.lineTo(10, 15);
  ctx.lineTo(-14, 12);
  ctx.closePath();

  const grad = ctx.createRadialGradient(-2, -2, 2, 0, 0, 24);
  grad.addColorStop(0, 'rgba(255, 248, 232, 1.0)');
  grad.addColorStop(0.55, 'rgba(232, 202, 154, 0.92)');
  grad.addColorStop(1, 'rgba(180, 138, 86, 0.0)');
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.restore();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export class JengaParticles {
  constructor(scene) {
    this.scene = scene;
    this.time = 0;

    this._setupSpotlightDust();
    this._setupSawdust();
  }

  // 1. Floating dust motes with smooth mouse-wake air physics & camera-to-tower sightline clearing
  _setupSpotlightDust() {
    this.dustHomePos = new Float32Array(DUST_COUNT * 3);
    this.dustPositions = new Float32Array(DUST_COUNT * 3);
    this.dustVelocities = new Float32Array(DUST_COUNT * 3);
    this.dustSeeds = new Float32Array(DUST_COUNT * 3); // x: phase, y: speed, z: size

    for (let i = 0; i < DUST_COUNT; i++) {
      // Distribute inside the overhead spotlight cone around & above the Jenga tower
      const y = 0.30 + Math.random() * 11.2;
      const coneRadius = 1.15 + (1 - y / 13.0) * 3.85;
      // Bias slightly outside the tight tower core when at tower height so motes frame the tower naturally
      const minR = y < 6.5 ? 0.95 : 0.0;
      const r = minR + Math.sqrt(Math.random()) * Math.max(0.4, coneRadius - minR);
      const theta = Math.random() * Math.PI * 2;

      const x = Math.cos(theta) * r + 0.55 * (y / 11.5);
      const z = Math.sin(theta) * r + 0.60 * (y / 11.5);

      this.dustHomePos[i * 3] = x;
      this.dustHomePos[i * 3 + 1] = y;
      this.dustHomePos[i * 3 + 2] = z;

      this.dustPositions[i * 3] = x;
      this.dustPositions[i * 3 + 1] = y;
      this.dustPositions[i * 3 + 2] = z;

      this.dustSeeds[i * 3] = Math.random() * Math.PI * 2;
      this.dustSeeds[i * 3 + 1] = 0.35 + Math.random() * 0.75;
      this.dustSeeds[i * 3 + 2] = 0.55 + Math.random() * 1.15;
    }

    // Mouse air-wake state updated from main.js
    this.pointerRayOrigin = new THREE.Vector3();
    this.pointerRayDir = new THREE.Vector3(0, 0, -1);
    this.pointerVelWorld = new THREE.Vector3();
    this.pointerEnergy = 0;

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(this.dustPositions, 3));
    geom.setAttribute('aSeed', new THREE.BufferAttribute(this.dustSeeds, 3));
    this.dustGeom = geom;

    this.dustUniforms = {
      uTime: { value: 0 },
      uPixelRatio: { value: 1 },
      uLightPos: { value: new THREE.Vector3(1.85, 13.4, 2.05) },
      uLightDir: { value: new THREE.Vector3(-0.15, -0.97, -0.17).normalize() },
      uInnerCos: { value: Math.cos(0.22) },
      uOuterCos: { value: Math.cos(0.42) },
      uCamPos: { value: new THREE.Vector3(6, 5, 8) },
      uTowerTopY: { value: 5.5 },
      uColor: { value: new THREE.Color('#ffe28a') },
    };

    const mat = new THREE.ShaderMaterial({
      uniforms: this.dustUniforms,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        attribute vec3 aSeed;
        uniform float uTime;
        uniform float uPixelRatio;
        uniform vec3 uLightPos;
        uniform vec3 uLightDir;
        uniform float uInnerCos;
        uniform float uOuterCos;
        uniform vec3 uCamPos;
        uniform float uTowerTopY;
        varying float vAlpha;

        void main() {
          float phase = aSeed.x;
          float spd = aSeed.y;
          float sz = aSeed.z;
          vec3 p = position;

          // 1. Real spotlight cone illumination
          vec3 fromLight = p - uLightPos;
          float distLight = length(fromLight);
          vec3 dirToP = fromLight / max(distLight, 0.001);
          float cosAngle = dot(dirToP, uLightDir);
          float coneFactor = smoothstep(uOuterCos, uInnerCos, cosAngle);

          // 2. Keep the viewing corridor directly in front of the Jenga tower completely clear!
          // Project particle onto the segment from camera to the Jenga tower's vertical spine
          float spineY = clamp(p.y, 0.25, uTowerTopY + 0.35);
          vec3 towerAnchor = vec3(0.0, spineY, 0.0);
          vec3 camToTower = towerAnchor - uCamPos;
          float towerDist = length(camToTower);
          vec3 viewDir = camToTower / max(towerDist, 0.001);

          vec3 camToP = p - uCamPos;
          float camDist = length(camToP);
          float projDepth = dot(camToP, viewDir);
          float depthRatio = projDepth / max(towerDist, 0.001);

          // Perpendicular distance from the camera->tower sightline
          vec3 perpVec = camToP - viewDir * projDepth;
          float sightlineDist = length(perpVec);

          // Fade out motes sitting in front of the tower silhouette (depthRatio < 0.94 & within tower width)
          // while keeping motes above, beside, and behind the tower glowing clearly!
          float inFrontOfTower = 1.0 - smoothstep(0.84, 1.02, depthRatio);
          float insideTowerWidth = 1.0 - smoothstep(1.25, 2.15, sightlineDist);
          float belowTopBeam = 1.0 - smoothstep(uTowerTopY + 0.15, uTowerTopY + 1.15, p.y);
          float frontClearance = 1.0 - (inFrontOfTower * insideTowerWidth * belowTopBeam);

          // Also fade out very close near-lens motes so nothing giant floats across the camera
          float nearCamFade = smoothstep(2.6, 4.4, camDist);

          float distAtten = clamp(1.45 - distLight * 0.068, 0.15, 1.0);
          float floorFade = smoothstep(0.08, 0.65, p.y);
          float twinkle = 0.64 + 0.36 * sin(uTime * (1.3 + spd * 1.4) + phase * 3.7);

          vAlpha = coneFactor * distAtten * floorFade * twinkle * frontClearance * nearCamFade * 0.60;

          vec4 mvPosition = modelViewMatrix * vec4(p, 1.0);
          gl_Position = projectionMatrix * mvPosition;
          float perspectiveSize = (32.0 * sz * uPixelRatio) / max(-mvPosition.z, 1.0);
          gl_PointSize = vAlpha > 0.006 ? clamp(perspectiveSize, 1.5, 10.5) : 0.0;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor;
        varying float vAlpha;

        void main() {
          if (vAlpha < 0.006) discard;
          vec2 c = gl_PointCoord - 0.5;
          float d = length(c);
          if (d > 0.5) discard;
          float core = exp(-d * d * 18.0);
          float halo = smoothstep(0.5, 0.0, d) * 0.45;
          float a = (core + halo) * vAlpha;
          gl_FragColor = vec4(uColor, a);
        }
      `,
    });

    this.dustPoints = new THREE.Points(geom, mat);
    this.dustPoints.frustumCulled = false;
    this.dustPoints.renderOrder = 2;
    this.scene.add(this.dustPoints);
  }

  // Feed mouse ray & 3D air-wake velocity so floating dust motes gently swirl & drift with cursor motion
  setPointerInteraction(rayOrigin, rayDir, worldVel, speed) {
    this.pointerRayOrigin.copy(rayOrigin);
    this.pointerRayDir.copy(rayDir).normalize();
    this.pointerVelWorld.copy(worldVel);
    this.pointerEnergy = Math.min(1.0, Math.max(this.pointerEnergy, speed));
  }

  // 2. Directional wood sawdust & shavings particle pool (single draw call, zero per-frame allocations)
  _setupSawdust() {
    this.sawPositions = new Float32Array(MAX_SAWDUST * 3);
    this.sawVelocities = new Float32Array(MAX_SAWDUST * 3);
    this.sawAges = new Float32Array(MAX_SAWDUST);
    this.sawLifetimes = new Float32Array(MAX_SAWDUST);
    this.sawSizes = new Float32Array(MAX_SAWDUST);
    this.sawAlphas = new Float32Array(MAX_SAWDUST);
    this.sawAngles = new Float32Array(MAX_SAWDUST);
    this.sawSpin = new Float32Array(MAX_SAWDUST);
    this.sawColors = new Float32Array(MAX_SAWDUST * 3);

    for (let i = 0; i < MAX_SAWDUST; i++) {
      this.sawPositions[i * 3 + 1] = -100;
      this.sawAges[i] = 999;
      this.sawLifetimes[i] = 1;
      this.sawAlphas[i] = 0;
    }

    this.sawCursor = 0;
    this.activeSawCount = 0;
    this._emitAccum = 0;

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(this.sawPositions, 3));
    geom.setAttribute('aSize', new THREE.BufferAttribute(this.sawSizes, 1));
    geom.setAttribute('aAlpha', new THREE.BufferAttribute(this.sawAlphas, 1));
    geom.setAttribute('aAngle', new THREE.BufferAttribute(this.sawAngles, 1));
    geom.setAttribute('aColor', new THREE.BufferAttribute(this.sawColors, 3));

    this.sawGeom = geom;

    const sawTex = createSawdustTexture();
    this.sawUniforms = {
      uMap: { value: sawTex },
      uPixelRatio: { value: 1 },
      uLightPos: { value: new THREE.Vector3(1.85, 13.4, 2.05) },
      uLightDir: { value: new THREE.Vector3(-0.15, -0.97, -0.17).normalize() },
      uLightColor: { value: new THREE.Color('#ffd978') },
    };

    const mat = new THREE.ShaderMaterial({
      uniforms: this.sawUniforms,
      transparent: true,
      depthWrite: false,
      vertexShader: /* glsl */ `
        attribute float aSize;
        attribute float aAlpha;
        attribute float aAngle;
        attribute vec3 aColor;

        uniform float uPixelRatio;
        uniform vec3 uLightPos;
        uniform vec3 uLightDir;
        uniform vec3 uLightColor;

        varying float vAlpha;
        varying float vAngle;
        varying vec3 vColor;

        void main() {
          vAlpha = aAlpha;
          vAngle = aAngle;

          // Light sawdust flakes according to spotlight cone so they match the scene illumination!
          vec3 fromLight = position - uLightPos;
          float dist = length(fromLight);
          float cosAngle = dot(fromLight / max(dist, 0.001), uLightDir);
          float spot = smoothstep(0.86, 0.96, cosAngle);
          vec3 lit = aColor * (0.35 + spot * 0.95 * uLightColor);
          vColor = lit;

          vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mvPosition;
          float ptSize = (aSize * 210.0 * uPixelRatio) / max(-mvPosition.z, 1.0);
          gl_PointSize = aAlpha > 0.004 ? clamp(ptSize, 1.5, 18.0) : 0.0;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D uMap;
        varying float vAlpha;
        varying float vAngle;
        varying vec3 vColor;

        void main() {
          if (vAlpha <= 0.004) discard;
          vec2 uv = gl_PointCoord - 0.5;
          float c = cos(vAngle);
          float s = sin(vAngle);
          vec2 rotUv = vec2(uv.x * c - uv.y * s, uv.x * s + uv.y * c) + 0.5;
          vec4 tex = texture2D(uMap, rotUv);
          float a = tex.a * vAlpha;
          if (a < 0.01) discard;
          gl_FragColor = vec4(tex.rgb * vColor, a);
        }
      `,
    });

    this.sawPoints = new THREE.Points(geom, mat);
    this.sawPoints.frustumCulled = false;
    this.sawPoints.renderOrder = 3;
    this.scene.add(this.sawPoints);
  }

  // Spawn directional sawdust particles aligned with a block's movement vector
  emitSawdust({
    x,
    y,
    z,
    vx = 0,
    vy = 0,
    vz = 0,
    count = 3,
    spreadPos = 0.24,
    spreadVel = 0.42,
    speedBias = 0.72,
    sizeScale = 1.0,
  }) {
    const speed = Math.hypot(vx, vy, vz);
    const dirX = speed > 0.01 ? vx / speed : 0;
    const dirY = speed > 0.01 ? vy / speed : 0;
    const dirZ = speed > 0.01 ? vz / speed : 0;

    for (let k = 0; k < count; k++) {
      const i = this.sawCursor;
      this.sawCursor = (this.sawCursor + 1) % MAX_SAWDUST;

      // Spawn slightly trailing/around the block friction seam
      const rx = (Math.random() * 2 - 1) * spreadPos;
      const ry = (Math.random() * 2 - 1) * (spreadPos * 0.42);
      const rz = (Math.random() * 2 - 1) * spreadPos;

      this.sawPositions[i * 3] = x + rx;
      this.sawPositions[i * 3 + 1] = Math.max(0.03, y + ry);
      this.sawPositions[i * 3 + 2] = z + rz;

      // Inherit movement direction + realistic shear scatter & slight upward puff
      const forwardBoost = (0.35 + Math.random() * 0.75) * speed * speedBias;
      const lateralBurst = (0.3 + Math.random() * 0.7) * spreadVel;
      this.sawVelocities[i * 3] =
        dirX * forwardBoost + (Math.random() * 2 - 1) * lateralBurst;
      this.sawVelocities[i * 3 + 1] =
        dirY * forwardBoost * 0.5 + (0.12 + Math.random() * 0.42) * lateralBurst;
      this.sawVelocities[i * 3 + 2] =
        dirZ * forwardBoost + (Math.random() * 2 - 1) * lateralBurst;

      this.sawAges[i] = 0;
      this.sawLifetimes[i] = 0.65 + Math.random() * 1.15;
      // Mix of fine powdery dust specks and slightly larger wood shavings
      const isFlake = Math.random() < 0.35;
      this.sawSizes[i] = (isFlake ? 0.16 + Math.random() * 0.14 : 0.07 + Math.random() * 0.09) * sizeScale;
      this.sawAlphas[i] = isFlake ? 0.88 : 0.62;
      this.sawAngles[i] = Math.random() * Math.PI * 2;
      this.sawSpin[i] = (Math.random() * 2 - 1) * 7.5;

      // Natural varied hardwood sawdust palette (pale birch dust to toasted alder shavings)
      const shade = 0.78 + Math.random() * 0.28;
      this.sawColors[i * 3] = Math.min(1, 0.94 * shade);
      this.sawColors[i * 3 + 1] = Math.min(1, 0.78 * shade);
      this.sawColors[i * 3 + 2] = Math.min(1, 0.52 * shade);
    }

    this.activeSawCount = Math.min(MAX_SAWDUST, this.activeSawCount + count);
  }

  // Continuous emission helper while sliding a block under friction
  emitSlidingSawdust(dt, pos, vel, loadRatio) {
    const speed = Math.hypot(vel.x, vel.y, vel.z);
    if (speed < 0.045) return;

    // Rate proportional to sliding speed & normal friction load
    const rate = Math.min(82, (speed * 32.0) * (0.5 + loadRatio * 1.45));
    this._emitAccum += rate * dt;
    const toEmit = Math.floor(this._emitAccum);
    if (toEmit <= 0) return;
    this._emitAccum -= toEmit;

    this.emitSawdust({
      x: pos.x,
      y: pos.y,
      z: pos.z,
      vx: vel.x,
      vy: vel.y,
      vz: vel.z,
      count: Math.min(toEmit, 7),
      spreadPos: 0.34,
      spreadVel: 0.38 + speed * 0.24,
      speedBias: 0.85,
      sizeScale: 1.08 + loadRatio * 0.38,
    });
  }

  // Burst emission helper on block impacts & tower collapse
  emitImpactSawdust(pos, vel, intensity, isTable) {
    const count = Math.round(3 + intensity * (isTable ? 14 : 9));
    this.emitSawdust({
      x: pos.x,
      y: pos.y,
      z: pos.z,
      vx: vel.x,
      vy: isTable ? Math.abs(vel.y) * 0.35 : vel.y,
      vz: vel.z,
      count,
      spreadPos: 0.28,
      spreadVel: 0.55 + intensity * 1.45,
      speedBias: 0.65,
      sizeScale: 0.95 + intensity * 0.45,
    });
  }

  clearSawdust() {
    for (let i = 0; i < MAX_SAWDUST; i++) {
      this.sawPositions[i * 3 + 1] = -100;
      this.sawAges[i] = 999;
      this.sawAlphas[i] = 0;
    }
    this.activeSawCount = 0;
    this._emitAccum = 0;
    this.sawGeom.attributes.position.needsUpdate = true;
    this.sawGeom.attributes.aAlpha.needsUpdate = true;
  }

  update(dt, lightPos, lightTarget, pixelRatio, camPos = null, towerTopY = 5.5) {
    this.time += dt;

    // Sync spotlight & view-corridor uniforms
    const dirX = lightTarget.x - lightPos.x;
    const dirY = lightTarget.y - lightPos.y;
    const dirZ = lightTarget.z - lightPos.z;
    const len = Math.hypot(dirX, dirY, dirZ) || 1;

    this.dustUniforms.uTime.value = this.time;
    this.dustUniforms.uPixelRatio.value = pixelRatio;
    this.dustUniforms.uLightPos.value.copy(lightPos);
    this.dustUniforms.uLightDir.value.set(dirX / len, dirY / len, dirZ / len);
    this.dustUniforms.uTowerTopY.value = towerTopY;
    if (camPos) {
      this.dustUniforms.uCamPos.value.copy(camPos);
    }

    this.sawUniforms.uPixelRatio.value = pixelRatio;
    this.sawUniforms.uLightPos.value.copy(lightPos);
    this.sawUniforms.uLightDir.value.set(dirX / len, dirY / len, dirZ / len);

    // Step 200 floating dust motes with organic convection + responsive mouse air-wake swirl
    const dragDust = Math.exp(-2.1 * dt);
    const hasWake = this.pointerEnergy > 0.015;
    const rox = this.pointerRayOrigin.x;
    const roy = this.pointerRayOrigin.y;
    const roz = this.pointerRayOrigin.z;
    const rdx = this.pointerRayDir.x;
    const rdy = this.pointerRayDir.y;
    const rdz = this.pointerRayDir.z;
    const pvx = this.pointerVelWorld.x;
    const pvy = this.pointerVelWorld.y;
    const pvz = this.pointerVelWorld.z;
    const wakeRadius = 2.4;
    const wakeRadiusSq = wakeRadius * wakeRadius;

    for (let i = 0; i < DUST_COUNT; i++) {
      const i3 = i * 3;
      const phase = this.dustSeeds[i3];
      const spd = this.dustSeeds[i3 + 1];
      const t = this.time * spd;

      // Target ambient convection drift point
      const hx =
        this.dustHomePos[i3] +
        Math.sin(t * 0.42 + phase) * 0.34 +
        Math.cos(t * 0.19 + phase * 1.7) * 0.18;
      const hy =
        this.dustHomePos[i3 + 1] +
        Math.sin(t * 0.28 + phase * 1.3) * 0.25;
      const hz =
        this.dustHomePos[i3 + 2] +
        Math.cos(t * 0.38 + phase * 0.9) * 0.34 +
        Math.sin(t * 0.23 + phase * 2.1) * 0.18;

      let px = this.dustPositions[i3];
      let py = this.dustPositions[i3 + 1];
      let pz = this.dustPositions[i3 + 2];
      let vx = this.dustVelocities[i3];
      let vy = this.dustVelocities[i3 + 1];
      let vz = this.dustVelocities[i3 + 2];

      // Gentle restoring spring back toward ambient convection current
      vx += (hx - px) * 0.65 * dt;
      vy += (hy - py) * 0.65 * dt;
      vz += (hz - pz) * 0.65 * dt;

      // Mouse air-wake interaction (drag along cursor motion + gentle radial parting + swirl)
      if (hasWake) {
        const ax = px - rox;
        const ay = py - roy;
        const az = pz - roz;
        const proj = ax * rdx + ay * rdy + az * rdz;
        if (proj > 1.5 && proj < 22.0) {
          // Perpendicular vector from mouse ray to dust mote
          const ox = ax - rdx * proj;
          const oy = ay - rdy * proj;
          const oz = az - rdz * proj;
          const distSq = ox * ox + oy * oy + oz * oz;

          if (distSq < wakeRadiusSq) {
            const dist = Math.sqrt(distSq) + 0.001;
            const falloff = 1.0 - dist / wakeRadius;
            const strength = falloff * falloff * this.pointerEnergy;

            // 1. Air wake carried along mouse movement direction
            vx += pvx * strength * 2.2 * dt;
            vy += pvy * strength * 2.2 * dt;
            vz += pvz * strength * 2.2 * dt;

            // 2. Soft outward parting away from cursor ray
            const push = strength * 2.4 * dt / dist;
            vx += ox * push;
            vy += oy * push;
            vz += oz * push;

            // 3. Delicate vortex swirl around the cursor ray (cross(rayDir, offset))
            const sx = rdy * oz - rdz * oy;
            const sy = rdz * ox - rdx * oz;
            const sz = rdx * oy - rdy * ox;
            const swirl = strength * 1.45 * dt / dist;
            vx += sx * swirl;
            vy += sy * swirl;
            vz += sz * swirl;
          }
        }
      }

      vx *= dragDust;
      vy *= dragDust;
      vz *= dragDust;

      px += vx * dt;
      py = Math.max(0.18, py + vy * dt);
      pz += vz * dt;

      this.dustPositions[i3] = px;
      this.dustPositions[i3 + 1] = py;
      this.dustPositions[i3 + 2] = pz;
      this.dustVelocities[i3] = vx;
      this.dustVelocities[i3 + 1] = vy;
      this.dustVelocities[i3 + 2] = vz;
    }

    // Decay pointer air wake smoothly after mouse stops moving
    this.pointerEnergy *= Math.exp(-5.5 * dt);
    this.pointerVelWorld.multiplyScalar(Math.exp(-6.0 * dt));
    this.dustGeom.attributes.position.needsUpdate = true;

    // Step active sawdust particles with gravity, air drag, and table settling
    if (this.activeSawCount > 0) {
      let alive = 0;
      const drag = Math.exp(-2.3 * dt);
      const gravity = -7.8;

      for (let i = 0; i < MAX_SAWDUST; i++) {
        const age = this.sawAges[i];
        const life = this.sawLifetimes[i];
        if (age >= life) continue;

        const nextAge = age + dt;
        this.sawAges[i] = nextAge;
        if (nextAge >= life) {
          this.sawAlphas[i] = 0;
          this.sawPositions[i * 3 + 1] = -100;
          continue;
        }

        alive++;
        const i3 = i * 3;
        let vx = this.sawVelocities[i3] * drag;
        let vy = (this.sawVelocities[i3 + 1] + gravity * dt) * drag;
        let vz = this.sawVelocities[i3 + 2] * drag;

        let px = this.sawPositions[i3] + vx * dt;
        let py = this.sawPositions[i3 + 1] + vy * dt;
        let pz = this.sawPositions[i3 + 2] + vz * dt;

        // Rest & scatter softly on the walnut tabletop surface (y = 0.015)
        if (py <= 0.015) {
          py = 0.015;
          vx *= 0.45;
          vz *= 0.45;
          vy = Math.abs(vy) * 0.14;
          this.sawSpin[i] *= 0.4;
        }

        this.sawVelocities[i3] = vx;
        this.sawVelocities[i3 + 1] = vy;
        this.sawVelocities[i3 + 2] = vz;

        this.sawPositions[i3] = px;
        this.sawPositions[i3 + 1] = py;
        this.sawPositions[i3 + 2] = pz;

        this.sawAngles[i] += this.sawSpin[i] * dt;

        // Smooth fade-out during last 40% of lifetime
        const u = nextAge / life;
        const fade = u < 0.6 ? 1.0 : 1.0 - (u - 0.6) / 0.4;
        this.sawAlphas[i] = fade * 0.85;
      }

      this.activeSawCount = alive;
      this.sawGeom.attributes.position.needsUpdate = true;
      this.sawGeom.attributes.aSize.needsUpdate = true;
      this.sawGeom.attributes.aAlpha.needsUpdate = true;
      this.sawGeom.attributes.aAngle.needsUpdate = true;
      this.sawGeom.attributes.aColor.needsUpdate = true;
    }
  }
}

import * as THREE from 'three';

export class OrbitalCamera {
  constructor(camera) {
    this.camera = camera;

    // Spherical orbit coordinates around target (framed with clean headroom for top-center score & tall stacks)
    this.azimuth = Math.PI * 0.23;
    this.polar = 1.15; // radians from +Y pole (lower = more top-down, higher = more side-on)
    this.radius = 11.4;

    this.targetAzimuth = this.azimuth;
    this.targetPolar = this.polar;
    this.targetRadius = this.radius;

    this.target = new THREE.Vector3(0, 3.05, 0);
    this.desiredTarget = new THREE.Vector3(0, 3.05, 0);

    this.minPolar = 0.20;
    this.maxPolar = 1.46;
    this.minRadius = 4.6;
    this.maxRadius = 21.0;
    this.minTargetY = 0.9;
    this.maxTargetY = 12.0;

    this.damping = 10.5;
    this.rotateSpeed = 0.0068;
    this.touchRotateSpeed = 0.0094;
    this.zoomSpeed = 0.0014;

    this.adaptToViewport(window.innerWidth, window.innerHeight, true);
    this._applyImmediate();
  }

  // Compute ideal viewing distance for portrait phones (e.g., 20:9 Galaxy S21+), ultra-wide landscape phones, and desktop
  getIdealRadius(width, height) {
    const aspect = width / Math.max(1, height);
    if (aspect < 0.95) {
      // Narrow portrait screens need extra horizontal breathing room to pull blocks cleanly & orbit
      return THREE.MathUtils.clamp(11.4 + (0.95 - aspect) * 8.2, 11.4, 16.2);
    }
    if (aspect > 1.9) {
      // Ultra-wide landscape mobile screens (e.g., 854x340) need slight headroom for tall stacks
      return THREE.MathUtils.clamp(11.4 + (aspect - 1.9) * 1.9, 11.4, 13.4);
    }
    return 11.4;
  }

  adaptToViewport(width, height, immediate = false) {
    const ideal = this.getIdealRadius(width, height);
    this.targetRadius = ideal;
    if (immediate) {
      this.radius = ideal;
    }
  }

  rotateByPixels(dx, dy, isTouch = false) {
    const speed = isTouch ? this.touchRotateSpeed : this.rotateSpeed;
    this.targetAzimuth -= dx * speed;
    this.targetPolar = THREE.MathUtils.clamp(
      this.targetPolar - dy * speed,
      this.minPolar,
      this.maxPolar
    );
  }

  panVertical(dy) {
    this.desiredTarget.y = THREE.MathUtils.clamp(
      this.desiredTarget.y + dy * 0.012,
      this.minTargetY,
      this.maxTargetY
    );
  }

  zoomByWheel(deltaY) {
    const factor = 1 + deltaY * this.zoomSpeed;
    this.targetRadius = THREE.MathUtils.clamp(
      this.targetRadius * factor,
      this.minRadius,
      this.maxRadius
    );
  }

  zoomByPinch(ratio) {
    this.targetRadius = THREE.MathUtils.clamp(
      this.targetRadius / ratio,
      this.minRadius,
      this.maxRadius
    );
  }

  focusHeight(y, optionalPolar = null) {
    this.desiredTarget.y = THREE.MathUtils.clamp(y, this.minTargetY, this.maxTargetY);
    if (optionalPolar !== null) {
      this.targetPolar = THREE.MathUtils.clamp(optionalPolar, this.minPolar, this.maxPolar);
    }
  }

  reset(towerHeight = 5.4) {
    this.targetAzimuth = Math.PI * 0.23;
    this.targetPolar = 1.15;
    this.targetRadius = this.getIdealRadius(window.innerWidth, window.innerHeight);
    this.desiredTarget.set(0, towerHeight * 0.56, 0);
  }

  _applyImmediate() {
    const sinP = Math.sin(this.polar);
    const cosP = Math.cos(this.polar);
    const x = this.target.x + this.radius * sinP * Math.sin(this.azimuth);
    const y = Math.max(0.28, this.target.y + this.radius * cosP);
    const z = this.target.z + this.radius * sinP * Math.cos(this.azimuth);

    this.camera.position.set(x, y, z);
    this.camera.lookAt(this.target);
  }

  update(dt) {
    const alpha = 1 - Math.exp(-this.damping * Math.min(dt, 0.05));
    this.azimuth += (this.targetAzimuth - this.azimuth) * alpha;
    this.polar += (this.targetPolar - this.polar) * alpha;
    this.radius += (this.targetRadius - this.radius) * alpha;
    this.target.lerp(this.desiredTarget, alpha * 0.65);

    this._applyImmediate();
  }
}

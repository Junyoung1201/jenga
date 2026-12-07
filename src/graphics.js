import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import {
  BLOCK_WIDTH,
  BLOCK_LENGTH,
  BLOCK_HEIGHT,
  BLOCK_GAP,
  BLOCK_CHAMFER,
  PHYSICS,
} from './constants.js';

const _mat4 = new THREE.Matrix4();
const _pos = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _scale = new THREE.Vector3();
const _color = new THREE.Color();

// Fast deterministic PRNG (Mulberry32)
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Smooth 2D value noise for procedural wood grain & height fields
function createNoise2D(seed) {
  const rand = mulberry32(seed);
  const size = 128;
  const grid = new Float32Array(size * size);
  for (let i = 0; i < grid.length; i++) {
    grid[i] = rand();
  }

  function sample(x, y) {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const xf = x - xi;
    const yf = y - yi;
    const u = xf * xf * (3 - 2 * xf);
    const v = yf * yf * (3 - 2 * yf);

    const x0 = ((xi % size) + size) % size;
    const x1 = (x0 + 1) % size;
    const y0 = ((yi % size) + size) % size;
    const y1 = (y0 + 1) % size;

    const a = grid[y0 * size + x0];
    const b = grid[y0 * size + x1];
    const c = grid[y1 * size + x0];
    const d = grid[y1 * size + x1];

    return (a + (b - a) * u) * (1 - v) + (c + (d - c) * u) * v;
  }

  return function fbm(x, y, octaves = 3) {
    let value = 0;
    let amp = 0.5;
    let freq = 1;
    let norm = 0;
    for (let i = 0; i < octaves; i++) {
      value += sample(x * freq, y * freq) * amp;
      norm += amp;
      amp *= 0.5;
      freq *= 2.02;
    }
    return value / norm;
  };
}

// Bake tangent-space RGB Normal Map + grayscale Height Map from a Float32Array height field via Sobel filter
function createNormalAndHeightTextures(heightData, width, height, strength = 2.6, clampYRange = null) {
  const normCanvas = document.createElement('canvas');
  normCanvas.width = width;
  normCanvas.height = height;
  const normCtx = normCanvas.getContext('2d');
  const normImg = normCtx.createImageData(width, height);

  const heightCanvas = document.createElement('canvas');
  heightCanvas.width = width;
  heightCanvas.height = height;
  const heightCtx = heightCanvas.getContext('2d');
  const heightImg = heightCtx.createImageData(width, height);

  const sampleH = (x, y) => {
    const cx = Math.max(0, Math.min(width - 1, x));
    let cy = Math.max(0, Math.min(height - 1, y));
    if (clampYRange) {
      // Prevent Sobel kernel from bleeding across side-grain / end-grain atlas boundary
      if (y < clampYRange.split) {
        cy = Math.max(0, Math.min(clampYRange.split - 1, y));
      } else {
        cy = Math.max(clampYRange.split, Math.min(height - 1, y));
      }
    }
    return heightData[cy * width + cx];
  };

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const h = heightData[y * width + x];
      const idx = (y * width + x) * 4;

      // Height map (grayscale)
      const hv = Math.round(THREE.MathUtils.clamp(h, 0, 1) * 255);
      heightImg.data[idx] = hv;
      heightImg.data[idx + 1] = hv;
      heightImg.data[idx + 2] = hv;
      heightImg.data[idx + 3] = 255;

      // 3x3 Sobel gradients for crisp tangent-space normals
      const tl = sampleH(x - 1, y - 1);
      const tc = sampleH(x, y - 1);
      const tr = sampleH(x + 1, y - 1);
      const ml = sampleH(x - 1, y);
      const mr = sampleH(x + 1, y);
      const bl = sampleH(x - 1, y + 1);
      const bc = sampleH(x, y + 1);
      const br = sampleH(x + 1, y + 1);

      const dx = (tr + 2 * mr + br) - (tl + 2 * ml + bl);
      const dy = (bl + 2 * bc + br) - (tl + 2 * tc + tr);

      let nx = -dx * strength;
      let ny = dy * strength; // OpenGL tangent space (+Y up matches canvas inverted Y)
      let nz = 1.0;
      const invLen = 1.0 / Math.sqrt(nx * nx + ny * ny + nz * nz);
      nx *= invLen;
      ny *= invLen;
      nz *= invLen;

      normImg.data[idx] = Math.round((nx * 0.5 + 0.5) * 255);
      normImg.data[idx + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      normImg.data[idx + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      normImg.data[idx + 3] = 255;
    }
  }

  normCtx.putImageData(normImg, 0, 0);
  heightCtx.putImageData(heightImg, 0, 0);

  const normalMap = new THREE.CanvasTexture(normCanvas);
  normalMap.anisotropy = 4;

  const heightMap = new THREE.CanvasTexture(heightCanvas);
  heightMap.anisotropy = 2;

  return { normalMap, heightMap };
}

// Combined hardwood PBR texture set: albedo + roughness + Sobel normalMap + heightMap (displacement)
// Top 62.5% = longitudinal side-grain, bottom 37.5% = cross-cut end-grain -> 1 draw call per InstancedMesh
function createUnifiedHardwoodTextures(seed, baseRgb, darkRgb, grainScale = 1.0) {
  const width = 256;
  const height = 256;
  const splitY = 160;

  const colorCanvas = document.createElement('canvas');
  colorCanvas.width = width;
  colorCanvas.height = height;
  const colorCtx = colorCanvas.getContext('2d');
  const colorImg = colorCtx.createImageData(width, height);

  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = width;
  roughCanvas.height = height;
  const roughCtx = roughCanvas.getContext('2d');
  const roughImg = roughCtx.createImageData(width, height);

  const heightField = new Float32Array(width * height);

  const fbm = createNoise2D(seed);
  const fbmFine = createNoise2D(seed + 7919);
  const rand = mulberry32(seed + 3571);

  const ringFreq = (7.5 + rand() * 5.0) * grainScale;
  const ringOffset = rand() * 12.0;
  const cathedralCenterY = 0.2 + rand() * 0.6;
  const cathedralStrength = 0.4 + rand() * 0.65;

  const endCx = (rand() - 0.5) * 1.4 + 0.5;
  const endCy = rand() > 0.5 ? -0.45 - rand() * 0.7 : 1.45 + rand() * 0.7;
  const endFreq = 13 + rand() * 7;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const hIdx = y * width + x;

      if (y < splitY) {
        // Longitudinal hardwood side-grain
        const nx = x / width;
        const ny = y / splitY;

        const warp = fbm(nx * 2.4, ny * 6.5, 3) * 0.42;
        const fineStreak = fbmFine(nx * 14.0, ny * 92.0, 2);
        const poreNoise = fbmFine(nx * 42.0, ny * 160.0, 2);

        const dy = (ny - cathedralCenterY) * 2.0;
        const arch = Math.sqrt(dy * dy + 0.14 * nx * nx) * cathedralStrength;
        const ringVal = Math.sin((ny * ringFreq + arch * 4.2 + warp * 5.2 + ringOffset) * Math.PI);
        const grain = Math.pow(0.5 + 0.5 * ringVal, 1.85);

        const fibers = (fineStreak - 0.5) * 0.24;
        const pores = poreNoise < 0.25 ? (0.25 - poreNoise) * 1.6 : 0.0;
        const endFade = Math.min(nx, 1 - nx);
        const endShade = endFade < 0.06 ? (0.06 - endFade) * 1.25 : 0;

        const t = THREE.MathUtils.clamp(grain * 0.72 + fibers + pores * 0.68 + endShade, 0, 1);

        colorImg.data[idx] = Math.round(THREE.MathUtils.lerp(baseRgb[0], darkRgb[0], t));
        colorImg.data[idx + 1] = Math.round(THREE.MathUtils.lerp(baseRgb[1], darkRgb[1], t));
        colorImg.data[idx + 2] = Math.round(THREE.MathUtils.lerp(baseRgb[2], darkRgb[2], t));
        colorImg.data[idx + 3] = 255;

        // Higher roughness inside dark grain pores, smoother sheen on raised earlywood ridges
        const roughVal = Math.round(
          THREE.MathUtils.clamp(98 + grain * 42 + pores * 95 + (fineStreak - 0.5) * 24, 72, 228)
        );
        roughImg.data[idx] = roughVal;
        roughImg.data[idx + 1] = roughVal;
        roughImg.data[idx + 2] = roughVal;
        roughImg.data[idx + 3] = 255;

        // Rich micro-relief height field: raised earlywood bands, recessed latewood grooves & wood pores
        heightField[hIdx] = THREE.MathUtils.clamp(
          0.62 - grain * 0.28 - pores * 0.45 + (fineStreak - 0.5) * 0.24,
          0.02,
          0.98
        );
      } else {
        // Cross-cut end-grain (concentric annual rings & rougher porous relief)
        const nx = x / width;
        const ny = (y - splitY) / (height - splitY);
        const dx = nx - endCx;
        const dy = ny - endCy;
        const dist = Math.sqrt(dx * dx + dy * dy);
        const warp = fbm(nx * 6, ny * 6, 2) * 0.08;
        const rings = 0.5 + 0.5 * Math.sin((dist + warp) * endFreq * Math.PI);
        const porous = fbmFine(nx * 46, ny * 46, 2);

        const t = THREE.MathUtils.clamp(Math.pow(rings, 1.35) * 0.36 + (1 - porous) * 0.34 + 0.22, 0, 1);

        colorImg.data[idx] = Math.round(THREE.MathUtils.lerp(baseRgb[0] * 0.87, darkRgb[0] * 0.82, t));
        colorImg.data[idx + 1] = Math.round(THREE.MathUtils.lerp(baseRgb[1] * 0.85, darkRgb[1] * 0.80, t));
        colorImg.data[idx + 2] = Math.round(THREE.MathUtils.lerp(baseRgb[2] * 0.83, darkRgb[2] * 0.78, t));
        colorImg.data[idx + 3] = 255;

        const roughVal = Math.round(THREE.MathUtils.clamp(172 + (1 - porous) * 52, 148, 236));
        roughImg.data[idx] = roughVal;
        roughImg.data[idx + 1] = roughVal;
        roughImg.data[idx + 2] = roughVal;
        roughImg.data[idx + 3] = 255;

        // Cross-cut end-grain has pronounced concentric ridges and porous vessels
        heightField[hIdx] = THREE.MathUtils.clamp(
          0.56 - rings * 0.24 + (porous - 0.5) * 0.42,
          0.02,
          0.98
        );
      }
    }
  }

  colorCtx.putImageData(colorImg, 0, 0);
  roughCtx.putImageData(roughImg, 0, 0);

  const map = new THREE.CanvasTexture(colorCanvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;

  const roughnessMap = new THREE.CanvasTexture(roughCanvas);
  roughnessMap.anisotropy = 2;

  const { normalMap, heightMap } = createNormalAndHeightTextures(
    heightField,
    width,
    height,
    1.45,
    { split: splitY }
  );

  return { map, roughnessMap, normalMap, heightMap };
}

// Generate rich dark walnut tabletop PBR texture set (albedo + roughness + Sobel normalMap + heightMap)
function createTabletopTextures() {
  const size = 512;
  const colorCanvas = document.createElement('canvas');
  colorCanvas.width = size;
  colorCanvas.height = size;
  const colorCtx = colorCanvas.getContext('2d');
  const colorImg = colorCtx.createImageData(size, size);

  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = size;
  roughCanvas.height = size;
  const roughCtx = roughCanvas.getContext('2d');
  const roughImg = roughCtx.createImageData(size, size);

  const heightField = new Float32Array(size * size);

  const fbm = createNoise2D(424242);
  const fbm2 = createNoise2D(991991);

  for (let y = 0; y < size; y++) {
    const ny = y / size;
    const plankCount = 7;
    const plankPos = ny * plankCount;
    const plankIdx = Math.floor(plankPos);
    const plankFrac = plankPos - plankIdx;
    // Chamfered plank join groove between joined walnut boards
    const distFromEdge = Math.min(plankFrac, 1 - plankFrac);
    const seamDepth = distFromEdge < 0.024 ? Math.pow(1 - distFromEdge / 0.024, 1.6) : 0;
    const plankTone = ((plankIdx * 37) % 5) * 0.035;
    const plankHeightBias = (((plankIdx * 19) % 3) - 1) * 0.03;

    for (let x = 0; x < size; x++) {
      const nx = x / size;
      const warp = fbm(nx * 3.2 + plankIdx * 1.7, ny * 11.5, 3) * 0.42;
      const ring = 0.5 + 0.5 * Math.sin((ny * 24 + warp * 8.5 + plankIdx * 2.1) * Math.PI);
      const streak = fbm2(nx * 20, ny * 130, 2);
      const pore = fbm2(nx * 54, ny * 210, 2);
      const poreGroove = pore < 0.22 ? (0.22 - pore) * 1.9 : 0;

      const t = THREE.MathUtils.clamp(Math.pow(ring, 1.65) * 0.58 + streak * 0.24 + plankTone, 0, 1);

      // Rich warm dark walnut tone (spotlight creates the natural radial contrast!)
      const seamShade = 1 - seamDepth * 0.72;
      const baseR = THREE.MathUtils.lerp(72, 34, t) * seamShade;
      const baseG = THREE.MathUtils.lerp(50, 22, t) * seamShade;
      const baseB = THREE.MathUtils.lerp(36, 15, t) * seamShade;

      const idx = (y * size + x) * 4;
      colorImg.data[idx] = Math.round(baseR);
      colorImg.data[idx + 1] = Math.round(baseG);
      colorImg.data[idx + 2] = Math.round(baseB);
      colorImg.data[idx + 3] = 255;

      // Velvety satin oiled walnut: tactile matte-satin finish (no wet/plastic glare), deep matte seams
      const rough = Math.round(
        THREE.MathUtils.clamp(124 + ring * 44 + streak * 24 + poreGroove * 65 + seamDepth * 105, 112, 246)
      );
      roughImg.data[idx] = rough;
      roughImg.data[idx + 1] = rough;
      roughImg.data[idx + 2] = rough;
      roughImg.data[idx + 3] = 255;

      // Table height field: crisp carved plank seams + refined walnut wood grain relief
      heightField[y * size + x] = THREE.MathUtils.clamp(
        0.74 + plankHeightBias - ring * 0.11 - poreGroove * 0.14 + (streak - 0.5) * 0.08 - seamDepth * 0.66,
        0.02,
        0.98
      );
    }
  }

  colorCtx.putImageData(colorImg, 0, 0);
  roughCtx.putImageData(roughImg, 0, 0);

  const map = new THREE.CanvasTexture(colorCanvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;

  const roughnessMap = new THREE.CanvasTexture(roughCanvas);
  roughnessMap.anisotropy = 2;

  const { normalMap, heightMap } = createNormalAndHeightTextures(heightField, size, size, 1.9);

  return { map, roughnessMap, normalMap, heightMap };
}

// Create a subdivided circular disc geometry mapped cleanly to [0..1] UVs for real displacementMap relief on tabletop
function createDisplacedTableTopGeometry(radius, gridSegments = 72) {
  const geom = new THREE.PlaneGeometry(radius * 2, radius * 2, gridSegments, gridSegments);
  geom.rotateX(-Math.PI / 2);

  // Project square grid onto a smooth circular tabletop using elliptical disc mapping (no pole pinching!)
  const pos = geom.attributes.position;
  const uv = geom.attributes.uv;
  for (let i = 0; i < pos.count; i++) {
    const sx = pos.getX(i) / radius; // [-1, 1]
    const sz = pos.getZ(i) / radius; // [-1, 1]
    const dx = sx * Math.sqrt(Math.max(0, 1 - (sz * sz) * 0.5));
    const dz = sz * Math.sqrt(Math.max(0, 1 - (sx * sx) * 0.5));
    pos.setX(i, dx * radius);
    pos.setZ(i, dz * radius);
    uv.setXY(i, dx * 0.5 + 0.5, dz * 0.5 + 0.5);
  }
  pos.needsUpdate = true;
  uv.needsUpdate = true;
  geom.computeVertexNormals();
  return geom;
}

// Single-material chamfered Jenga block geometry with light length subdivision for subtle height-map displacement
function createChamferedBlockGeometry(length, height, width, chamfer) {
  const innerW = width - chamfer * 2;
  const innerH = height - chamfer * 2;
  const hw = innerW / 2;
  const hh = innerH / 2;
  const c = chamfer * 0.45;

  const shape = new THREE.Shape();
  shape.moveTo(-hw + c, -hh);
  shape.lineTo(hw - c, -hh);
  shape.lineTo(hw, -hh + c);
  shape.lineTo(hw, hh - c);
  shape.lineTo(hw - c, hh);
  shape.lineTo(-hw + c, hh);
  shape.lineTo(-hw, hh - c);
  shape.lineTo(-hw, -hh + c);
  shape.closePath();

  const extrudeDepth = Math.max(0.05, length - chamfer * 2);
  const geom = new THREE.ExtrudeGeometry(shape, {
    depth: extrudeDepth,
    bevelEnabled: true,
    bevelSegments: 1,
    steps: 4, // Supports crisp micro-height displacement while staying very light for InstancedMesh
    bevelSize: chamfer,
    bevelThickness: chamfer,
    curveSegments: 1,
  });

  geom.clearGroups();
  geom.center();
  geom.rotateY(Math.PI / 2);

  const pos = geom.attributes.position;
  const norm = geom.attributes.normal;
  const uv = geom.attributes.uv;

  for (let i = 0; i < pos.count; i++) {
    const px = pos.getX(i);
    const py = pos.getY(i);
    const pz = pos.getZ(i);
    const nx = Math.abs(norm.getX(i));
    const ny = Math.abs(norm.getY(i));
    const nz = Math.abs(norm.getZ(i));

    if (nx > ny && nx > nz) {
      // Short end-grain caps -> canvas bottom strip (V in [0.03..0.34])
      const u = THREE.MathUtils.clamp((pz / width) + 0.5, 0.02, 0.98);
      const vRaw = THREE.MathUtils.clamp((py / height) + 0.5, 0, 1);
      uv.setXY(i, u, 0.03 + vRaw * 0.31);
    } else if (ny >= nz) {
      // Top & bottom faces -> canvas top strip (V in [0.41..0.97])
      const u = THREE.MathUtils.clamp((px / length) + 0.5, 0.01, 0.99);
      const vRaw = THREE.MathUtils.clamp((pz / width) + 0.5, 0, 1);
      uv.setXY(i, u, 0.41 + vRaw * 0.56);
    } else {
      // Long side faces -> canvas top strip (V in [0.41..0.97])
      const u = THREE.MathUtils.clamp((px / length) + 0.5, 0.01, 0.99);
      const vRaw = THREE.MathUtils.clamp((py / height) + 0.5, 0, 1);
      uv.setXY(i, u, 0.41 + vRaw * 0.56);
    }
  }
  uv.needsUpdate = true;
  geom.computeVertexNormals();
  return geom;
}

export class JengaGraphics {
  constructor(canvas) {
    this.canvas = canvas;
    this.scene = new THREE.Scene();
    // Deep nocturnal studio backdrop to maximize dramatic orange spotlight contrast
    this.scene.background = new THREE.Color('#090605');
    this.scene.fog = new THREE.FogExp2('#090605', 0.056);

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.maxPixelRatio = Math.min(window.devicePixelRatio || 1, 1.5);
    this.currentPixelRatio = this.maxPixelRatio;
    this.renderer.setPixelRatio(this.currentPixelRatio);
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.shadowMap.needsUpdate = true;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.30;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    this.camera = new THREE.PerspectiveCamera(
      38,
      window.innerWidth / window.innerHeight,
      0.1,
      90
    );

    this._setupEnvironment();
    this._setupLights();
    this._setupTable();
    this._setupWoodPalette();
    this._setupPlacementGuide();

    // InstancedMesh batching: 8 wood variants = ONLY 8 draw calls for all 54 blocks!
    this.instancedBatches = [];
    this.blockInstanceMap = new Map();
    this._hoveredId = null;
    this._activeId = null;
    this._cpuHighlightId = null;
    this.onResize = null;

    const handleResize = () => this.resize();
    window.addEventListener('resize', handleResize);
    window.addEventListener('orientationchange', () => {
      setTimeout(handleResize, 120);
    });
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', handleResize);
    }
  }

  _setupEnvironment() {
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const roomEnv = new RoomEnvironment();
    const envRT = pmrem.fromScene(roomEnv, 0.04);
    this.scene.environment = envRT.texture;
    // Restrained ambient IBL so shadows stay deep and high-contrast under bright spotlight
    this.scene.environmentIntensity = 0.16;
    roomEnv.dispose();
    pmrem.dispose();
  }

  _setupLights() {
    // Subtle warm-yellow shadow bounce preserving strong chiaroscuro contrast
    const hemi = new THREE.HemisphereLight('#ffe28a', '#100b07', 0.24);
    this.scene.add(hemi);

    // Bright, focused overhead warm-yellow spotlight (~3200K golden halogen) aimed down at the Jenga tower
    this.keyLight = new THREE.SpotLight(
      '#ffd15c', // Bright warm golden-yellow light
      365.0,
      38.0,
      0.33,      // Concentrated overhead beam focused on the Jenga tower
      0.60,      // Smooth theatre-spotlight falloff edge into darkness
      1.30       // Natural physical light falloff
    );
    this.keyLight.position.set(1.85, 13.4, 2.05);
    this.keyLight.target.position.set(0, 2.4, 0);
    this.keyLight.castShadow = true;
    this.keyLight.shadow.mapSize.set(1024, 1024);
    this.keyLight.shadow.camera.near = 3.0;
    this.keyLight.shadow.camera.far = 26.0;
    this.keyLight.shadow.focus = 0.78;
    this.keyLight.shadow.bias = -0.00025;
    this.keyLight.shadow.normalBias = 0.015;
    this.scene.add(this.keyLight);
    this.scene.add(this.keyLight.target);

    // Subtle cool-blue back-rim separation light (complementary contrast against warm yellow key!)
    this.rimLight = new THREE.DirectionalLight('#6c92c8', 0.56);
    this.rimLight.position.set(-7.2, 6.2, -6.8);
    this.scene.add(this.rimLight);
  }

  _setupTable() {
    const tableTex = createTabletopTextures();
    const radius = PHYSICS.TABLE_RADIUS;
    const thickness = PHYSICS.TABLE_THICKNESS;

    // Subdivided circular tabletop surface at y = 0 with full PBR Normal Map + Height Displacement Map
    const topMat = new THREE.MeshStandardMaterial({
      map: tableTex.map,
      roughnessMap: tableTex.roughnessMap,
      normalMap: tableTex.normalMap,
      normalScale: new THREE.Vector2(0.88, 0.88),
      displacementMap: tableTex.heightMap,
      displacementScale: 0.022,
      displacementBias: -0.016, // Keeps flat walnut surface flush at y = 0 while plank seams carve down
      roughness: 0.88,
      metalness: 0.02,
      envMapIntensity: 0.65,
    });

    const topGeo = createDisplacedTableTopGeometry(radius, 76);
    const topMesh = new THREE.Mesh(topGeo, topMat);
    topMesh.position.y = 0;
    topMesh.receiveShadow = true;
    topMesh.name = 'table';
    this.scene.add(topMesh);
    this.tableMesh = topMesh;

    // Dark walnut table apron / solid rim underneath the displaced top surface
    const edgeMat = new THREE.MeshStandardMaterial({
      color: '#170f0b',
      roughness: 0.78,
      metalness: 0.04,
    });
    const rimGeo = new THREE.CylinderGeometry(radius, radius * 0.985, thickness, 48, 1, false);
    const rimMesh = new THREE.Mesh(rimGeo, edgeMat);
    rimMesh.position.y = -thickness / 2 - 0.008;
    rimMesh.receiveShadow = true;
    this.scene.add(rimMesh);

    // Subtle contact AO disc directly beneath the tower base
    const aoCanvas = document.createElement('canvas');
    aoCanvas.width = 128;
    aoCanvas.height = 128;
    const aoCtx = aoCanvas.getContext('2d');
    const grad = aoCtx.createRadialGradient(64, 64, 6, 64, 64, 63);
    grad.addColorStop(0, 'rgba(0, 0, 0, 0.56)');
    grad.addColorStop(0.50, 'rgba(0, 0, 0, 0.25)');
    grad.addColorStop(1, 'rgba(0, 0, 0, 0.0)');
    aoCtx.fillStyle = grad;
    aoCtx.fillRect(0, 0, 128, 128);

    const aoTex = new THREE.CanvasTexture(aoCanvas);
    const aoMat = new THREE.MeshBasicMaterial({
      map: aoTex,
      transparent: true,
      depthWrite: false,
    });
    const aoDisc = new THREE.Mesh(new THREE.PlaneGeometry(3.2, 3.2), aoMat);
    aoDisc.rotation.x = -Math.PI / 2;
    aoDisc.position.y = 0.004;
    this.scene.add(aoDisc);
  }

  _setupWoodPalette() {
    const variants = [
      { base: [224, 193, 148], dark: [158, 112, 66], seed: 101 },
      { base: [216, 181, 134], dark: [146, 102, 58], seed: 202 },
      { base: [230, 202, 160], dark: [168, 124, 78], seed: 303 },
      { base: [208, 171, 124], dark: [138, 94, 52], seed: 404 },
      { base: [220, 187, 141], dark: [152, 108, 62], seed: 505 },
      { base: [212, 177, 132], dark: [144, 100, 58], seed: 606 },
      { base: [228, 196, 152], dark: [162, 118, 72], seed: 707 },
      { base: [204, 166, 118], dark: [134, 90, 50], seed: 808 },
    ];

    this.woodMaterials = variants.map((v, i) => {
      const tex = createUnifiedHardwoodTextures(v.seed, v.base, v.dark, 0.9 + (i % 3) * 0.12);
      return new THREE.MeshStandardMaterial({
        map: tex.map,
        roughnessMap: tex.roughnessMap,
        normalMap: tex.normalMap,
        normalScale: new THREE.Vector2(0.65, 0.65),
        displacementMap: tex.heightMap,
        displacementScale: 0.0024,
        displacementBias: -0.0012,
        roughness: 0.82,
        metalness: 0.0,
      });
    });

    this.baseBlockGeometry = createChamferedBlockGeometry(
      BLOCK_LENGTH,
      BLOCK_HEIGHT,
      BLOCK_WIDTH - BLOCK_GAP,
      BLOCK_CHAMFER
    );
  }

  _setupPlacementGuide() {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 128;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, 256, 128);

    ctx.fillStyle = 'rgba(0, 0, 0, 0.34)';
    ctx.fillRect(10, 10, 236, 108);
    ctx.strokeStyle = 'rgba(255, 224, 136, 0.60)';
    ctx.lineWidth = 3;
    ctx.strokeRect(10, 10, 236, 108);

    const tex = new THREE.CanvasTexture(canvas);
    const mat = new THREE.MeshBasicMaterial({
      map: tex,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    });
    this.placementGuide = new THREE.Mesh(
      new THREE.PlaneGeometry(BLOCK_LENGTH, BLOCK_WIDTH),
      mat
    );
    this.placementGuide.rotation.x = -Math.PI / 2;
    this.placementGuide.visible = false;
    this.scene.add(this.placementGuide);
  }

  // Build 8 InstancedMesh batches from the tower's blocks (8 draw calls total!)
  setBlocks(blocks) {
    this.clearBlocks();

    const grouped = Array.from({ length: this.woodMaterials.length }, () => []);
    for (const block of blocks) {
      const idx = block.materialIndex % this.woodMaterials.length;
      grouped[idx].push(block);
    }

    const white = new THREE.Color(1, 1, 1);

    for (let bIdx = 0; bIdx < grouped.length; bIdx++) {
      const group = grouped[bIdx];
      if (group.length === 0) continue;

      const mesh = new THREE.InstancedMesh(
        this.baseBlockGeometry,
        this.woodMaterials[bIdx],
        group.length
      );
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      mesh.userData.instanceToBlockId = [];

      const batchIdx = this.instancedBatches.length;

      for (let i = 0; i < group.length; i++) {
        const block = group[i];
        mesh.userData.instanceToBlockId.push(block.id);
        mesh.setColorAt(i, white);

        const t = block.body.translation();
        const r = block.body.rotation();
        const scaleY = block.height / BLOCK_HEIGHT;

        _pos.set(t.x, t.y, t.z);
        _quat.set(r.x, r.y, r.z, r.w);
        _scale.set(1, scaleY, 1);
        _mat4.compose(_pos, _quat, _scale);
        mesh.setMatrixAt(i, _mat4);

        this.blockInstanceMap.set(block.id, {
          batchIdx,
          instanceIdx: i,
          scaleY,
          lx: t.x,
          ly: t.y,
          lz: t.z,
          qx: r.x,
          qy: r.y,
          qz: r.z,
          qw: r.w,
        });
      }

      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      this.scene.add(mesh);
      this.instancedBatches.push(mesh);
    }

    this.markShadowsDirty();
  }

  clearBlocks() {
    for (const mesh of this.instancedBatches) {
      this.scene.remove(mesh);
      mesh.dispose();
    }
    this.instancedBatches.length = 0;
    this.blockInstanceMap.clear();
    this._hoveredId = null;
    this._activeId = null;
    this._cpuHighlightId = null;
    this.hidePlacementGuide();
    this.markShadowsDirty();
  }

  markShadowsDirty() {
    this.renderer.shadowMap.needsUpdate = true;
  }

  setAdaptivePixelRatio(dpr) {
    const clamped = THREE.MathUtils.clamp(dpr, 1.0, this.maxPixelRatio);
    if (Math.abs(clamped - this.currentPixelRatio) > 0.05) {
      this.currentPixelRatio = clamped;
      this.renderer.setPixelRatio(clamped);
      this.renderer.setSize(window.innerWidth, window.innerHeight);
    }
  }

  syncBlockTransform(blockId, pos, quat, force = false) {
    const entry = this.blockInstanceMap.get(blockId);
    if (!entry) return false;

    if (!force) {
      const moved =
        Math.abs(pos.x - entry.lx) +
        Math.abs(pos.y - entry.ly) +
        Math.abs(pos.z - entry.lz) +
        Math.abs(quat.x - entry.qx) +
        Math.abs(quat.y - entry.qy) +
        Math.abs(quat.z - entry.qz) +
        Math.abs(quat.w - entry.qw);
      if (moved < 0.0005) return false;
    }

    entry.lx = pos.x;
    entry.ly = pos.y;
    entry.lz = pos.z;
    entry.qx = quat.x;
    entry.qy = quat.y;
    entry.qz = quat.z;
    entry.qw = quat.w;

    const mesh = this.instancedBatches[entry.batchIdx];
    _pos.set(pos.x, pos.y, pos.z);
    _quat.set(quat.x, quat.y, quat.z, quat.w);
    _scale.set(1, entry.scaleY, 1);
    _mat4.compose(_pos, _quat, _scale);
    mesh.setMatrixAt(entry.instanceIdx, _mat4);
    mesh.instanceMatrix.needsUpdate = true;
    return true;
  }

  setHighlights({ hoveredId = null, activeId = null, cpuId = null }) {
    if (
      hoveredId === this._hoveredId &&
      activeId === this._activeId &&
      cpuId === this._cpuHighlightId
    ) {
      return;
    }

    const prev = [this._hoveredId, this._activeId, this._cpuHighlightId];
    this._hoveredId = hoveredId;
    this._activeId = activeId;
    this._cpuHighlightId = cpuId;
    const next = [hoveredId, activeId, cpuId];

    const affected = new Set([...prev, ...next]);
    for (const id of affected) {
      if (id == null) continue;
      const entry = this.blockInstanceMap.get(id);
      if (!entry) continue;

      if (id === activeId) {
        _color.setRGB(1.30, 1.15, 0.96);
      } else if (id === hoveredId) {
        _color.setRGB(1.18, 1.10, 1.00);
      } else if (id === cpuId) {
        _color.setRGB(0.92, 1.10, 1.32);
      } else {
        _color.setRGB(1, 1, 1);
      }

      const mesh = this.instancedBatches[entry.batchIdx];
      mesh.setColorAt(entry.instanceIdx, _color);
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
  }

  updatePlacementGuide(x, y, z, yaw, visible) {
    this.placementGuide.visible = visible;
    if (visible) {
      this.placementGuide.position.set(x, y + 0.004, z);
      this.placementGuide.quaternion.setFromEuler(new THREE.Euler(0, yaw, 0));
      this.placementGuide.rotateX(-Math.PI / 2);
    }
  }

  hidePlacementGuide() {
    this.placementGuide.visible = false;
  }

  // Keep overhead orange spotlight aimed cleanly from directly above the growing tower
  updateLightingFocus(towerCenterY) {
    this.keyLight.target.position.set(0, towerCenterY * 0.85, 0);
    this.keyLight.position.set(1.85, towerCenterY + 10.8, 2.05);
    this.keyLight.target.updateMatrixWorld();
    this.markShadowsDirty();
  }

  getBlockMeshArray() {
    return this.instancedBatches;
  }

  resolveBlockIdFromHit(hit) {
    if (!hit || hit.instanceId == null) return null;
    const list = hit.object.userData.instanceToBlockId;
    return list ? list[hit.instanceId] ?? null : null;
  }

  resize() {
    const w = window.visualViewport ? Math.round(window.visualViewport.width) : window.innerWidth;
    const h = window.visualViewport ? Math.round(window.visualViewport.height) : window.innerHeight;
    if (w <= 0 || h <= 0) return;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    if (this.onResize) this.onResize(w, h);
  }

  render() {
    this.renderer.render(this.scene, this.camera);
  }
}

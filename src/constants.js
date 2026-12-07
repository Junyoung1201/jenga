// Authentic Jenga 1 : 3 : 0.6 proportions (scaled 20x for optimal Rapier3D precision)
export const BLOCK_WIDTH = 0.50;
export const BLOCK_LENGTH = 1.50;
export const BLOCK_HEIGHT = 0.30;

// Slight physical clearance between side-by-side blocks so layers don't artificially jam at spawn
export const BLOCK_GAP = 0.006;
export const BLOCK_CHAMFER = 0.013;

// Standard 18-layer Jenga tower (54 blocks)
export const INITIAL_LAYERS = 18;
export const BLOCKS_PER_LAYER = 3;

// Physics tuning — challenging, tense, realistic hardwood mechanics (tuned for high FPS)
export const PHYSICS = {
  GRAVITY: -14.0,
  TIMESTEP: 1 / 60,
  SOLVER_ITERATIONS: 12,
  FRICTION_ITERATIONS: 6,
  INTERNAL_PGS_ITERATIONS: 1,

  // Authentic manufacturing micro-tolerances (creates real loose vs load-bearing blocks all the way to layer 0!)
  HEIGHT_VARIANCE: 0.0075, // ±2.5% height tolerance (clears solver slop so unloaded blocks truly glide)
  MASS_BASE: 1.0,
  MASS_VARIANCE: 0.08,
  FRICTION_MIN: 0.16,
  FRICTION_MAX: 0.29,
  RESTITUTION: 0.05,

  // Slight realistic initial imperfection so the tower has live load paths from turn 1
  SPAWN_JITTER_POS: 0.0045,
  SPAWN_JITTER_YAW: 0.0032,

  // Damping low enough for lively realistic collapses, high enough to stop micro-jitter
  LINEAR_DAMPING: 0.24,
  ANGULAR_DAMPING: 0.38,

  // Table surface properties
  TABLE_FRICTION: 0.62,
  TABLE_RESTITUTION: 0.08,
  TABLE_RADIUS: 15.0,
  TABLE_THICKNESS: 0.8,
};

// Player interaction tuning (demanding steady hands!)
export const PULL = {
  // Spring-damper along the block's long axis
  AXIAL_STIFFNESS: 44.0,
  AXIAL_DAMPING: 14.5,
  // Off-axis lateral transfer (too much sideways drift twists & disturbs neighbors!)
  LATERAL_STIFFNESS: 18.0,
  LATERAL_DAMPING: 9.5,
  // Maximum grip force (tightly pinched blocks genuinely resist!)
  MAX_FORCE: 38.0,
  // Subtle physiological hand tremor when forcing a pinched block
  TREMOR_THRESHOLD: 14.0,
  TREMOR_AMPLITUDE: 1.6,
  // Distance along block's long axis required to cleanly detach from tower
  EXTRACT_CLEARANCE: BLOCK_LENGTH * 0.80,
  // Vertical drift allowed while pulling
  VERTICAL_STABILIZE: 14.0,
};

export const PLACE = {
  HOVER_HEIGHT: 0.20,
  RELEASE_CLEARANCE: 0.025,
  LATERAL_LIMIT: BLOCK_WIDTH * 1.45,
  AXIAL_LIMIT: BLOCK_LENGTH * 0.32,
  SETTLE_TIME: 1.35,
};

export const GAME_STATE = {
  PLAYER_EXTRACT: 'PLAYER_EXTRACT',
  PLAYER_PLACE: 'PLAYER_PLACE',
  CPU_THINK: 'CPU_THINK',
  CPU_EXTRACT: 'CPU_EXTRACT',
  CPU_PLACE: 'CPU_PLACE',
  SETTLING: 'SETTLING',
  COLLAPSED: 'COLLAPSED',
};

export const TURN = {
  PLAYER: 'player',
  CPU: 'cpu',
};

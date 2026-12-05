// Pure cloud refresh decision logic, kept free of WebGL so it can be unit
// tested in Node. The renderer owns the textures/throttle clocks and asks this
// module whether the omnidirectional cloud probe and/or the camera-facing
// cloud view must be redrawn for the current frame.

export interface CloudCameraSnapshot {
  pos: [number, number, number];
  forward: [number, number, number];
  right: [number, number, number];
  // Horizontal / vertical tangent of the cloud view frustum (includes overscan
  // and the frame aspect ratio), so FOV and canvas-size changes are captured.
  tanX: number;
  tanY: number;
}

export interface CloudRefreshInput {
  elapsed: number;
  dt: number;
  still: boolean;
  lightning: boolean;
  resize: boolean;
  // Explicit invalidation, e.g. a camera preset teleport or the 4K restore.
  force: boolean;
  camPos: ArrayLike<number>;
  forward: ArrayLike<number>;
  right: ArrayLike<number>;
  tanX: number;
  tanY: number;
  prev: CloudCameraSnapshot | null;
  nextProbeAt: number;
  nextViewAt: number;
}

export interface CloudRefreshDecision {
  refreshProbe: boolean;
  refreshView: boolean;
  probeReasons: string[];
  viewReasons: string[];
  // True when the camera itself changed enough that the throttle must be
  // bypassed (large position jump / preset switch / forced invalidation).
  cameraJump: boolean;
}

// Fixed cadence for the expensive raymarch passes when the camera is quiet.
export const PROBE_REFRESH_INTERVAL = 1 / 24;
export const VIEW_REFRESH_INTERVAL = 1 / 40;

// A position delta above this is treated as a teleport (camera preset), never
// as ordinary free-fly movement (~2 m/frame at 130 m/s and 60 fps).
export const BIG_MOVE_METERS = 60;

// Dot-product threshold for the view basis columns: redraw once the heading
// drifts by more than ~1.6 degrees within a single frame.
const ORIENTATION_DOT_EPS = 0.9996;

// Tangent half-angle tolerance for FOV / aspect changes (~0.25 degrees).
const TAN_EPS = 0.004;

function dot3(a: ArrayLike<number>, b: ArrayLike<number>): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function dist3(a: ArrayLike<number>, b: ArrayLike<number>): number {
  const x = a[0] - b[0];
  const y = a[1] - b[1];
  const z = a[2] - b[2];
  return Math.sqrt(x * x + y * y + z * z);
}

export function decideCloudRefresh(input: CloudRefreshInput): CloudRefreshDecision {
  const probeReasons: string[] = [];
  const viewReasons: string[] = [];
  // Mirrors the historical timing slack so a frame landing just before the
  // throttle boundary still counts as due.
  const now = input.elapsed + input.dt * 0.2;

  if (input.still) {
    probeReasons.push('still');
    viewReasons.push('still');
  }
  if (input.lightning) {
    probeReasons.push('lightning');
    viewReasons.push('lightning');
  }
  if (input.force) {
    probeReasons.push('forced');
    viewReasons.push('forced');
  }
  if (now >= input.nextProbeAt) probeReasons.push('throttle');
  if (now >= input.nextViewAt) viewReasons.push('throttle');
  if (input.resize) viewReasons.push('resize');

  let cameraJump = input.force;
  if (!input.prev) {
    // First frame after construction: both textures are uninitialised.
    probeReasons.push('initial');
    viewReasons.push('initial');
    cameraJump = true;
  } else {
    if (dist3(input.camPos, input.prev.pos) > BIG_MOVE_METERS) {
      // The probe is sampled for sea reflections and terrain cloud shadows,
      // so a teleport invalidates it immediately, bypassing the throttle.
      probeReasons.push('camera-jump');
      viewReasons.push('camera-jump');
      cameraJump = true;
    }
    if (
      dot3(input.forward, input.prev.forward) < ORIENTATION_DOT_EPS ||
      dot3(input.right, input.prev.right) < ORIENTATION_DOT_EPS
    ) {
      viewReasons.push('orientation');
    }
    if (
      Math.abs(input.tanY - input.prev.tanY) > TAN_EPS ||
      Math.abs(input.tanX - input.prev.tanX) > TAN_EPS
    ) {
      viewReasons.push('fov-aspect');
    }
  }

  return {
    refreshProbe: probeReasons.length > 0,
    refreshView: viewReasons.length > 0,
    probeReasons,
    viewReasons,
    cameraJump,
  };
}

export function snapshotCloudCamera(input: {
  camPos: ArrayLike<number>;
  forward: ArrayLike<number>;
  right: ArrayLike<number>;
  tanX: number;
  tanY: number;
}): CloudCameraSnapshot {
  return {
    pos: [input.camPos[0], input.camPos[1], input.camPos[2]],
    forward: [input.forward[0], input.forward[1], input.forward[2]],
    right: [input.right[0], input.right[1], input.right[2]],
    tanX: input.tanX,
    tanY: input.tanY,
  };
}

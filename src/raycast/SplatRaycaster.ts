import { originalSplatIndex } from '../core/indexMapping';

export interface Ray {
  origin: Float32Array;    // vec3 [x, y, z]
  direction: Float32Array; // vec3 [x, y, z]
}

export interface RaycastHit {
  splatIndex: number;
  distance: number;
  position: Float32Array;
}

/**
 * Optional sort permutation: `sortedIndices[orderedPosition] = originalSplatIndex`.
 * When supplied, `splatPositions` is expected in sorted traversal order and
 * every reported `splatIndex` is restored to the original pre-sort index.
 * When omitted, traversal positions are returned directly (legacy behavior).
 */
export type SplatIndexMapping = ArrayLike<number>;

export class SplatRaycaster {
  constructor(private device?: any, private bvhBuffer?: any) {}

  /**
   * Ray-AABB Slab intersection test.
   */
  public intersectBox(
    ray: Ray,
    boxMin: [number, number, number],
    boxMax: [number, number, number]
  ): number | null {
    let tmin = -Infinity;
    let tmax = Infinity;

    for (let i = 0; i < 3; i++) {
      const dir = ray.direction[i];
      if (Math.abs(dir) < 1e-8) {
        // Ray is parallel to slab; if origin is outside slab bounds, no intersection
        if (ray.origin[i] < boxMin[i] || ray.origin[i] > boxMax[i]) {
          return null;
        }
        continue;
      }

      const invD = 1.0 / dir;
      let t0 = (boxMin[i] - ray.origin[i]) * invD;
      let t1 = (boxMax[i] - ray.origin[i]) * invD;

      if (invD < 0.0) {
        const tmp = t0;
        t0 = t1;
        t1 = tmp;
      }

      tmin = Math.max(tmin, t0);
      tmax = Math.min(tmax, t1);

      if (tmax < tmin) return null;
    }

    return tmin >= 0 ? tmin : (tmax >= 0 ? tmax : null);
  }

  /**
   * Intersects a ray against every splat bounding volume.
   *
   * `splatPositions` are the splat centers as consecutive `[x, y, z]`
   * triples in the order the caller wants traversed. With a BVH build this is
   * the Morton-sorted order; pass the build's sorted-index permutation as
   * `sortedIndices` so the reported `splatIndex` is the original (pre-sort)
   * index. Without a mapping the traversal position itself is returned, which
   * preserves the original positional behavior.
   */
  public async intersectRay(
    ray: Ray,
    splatPositions?: Float32Array,
    sortedIndices?: SplatIndexMapping
  ): Promise<RaycastHit | null> {
    if (!splatPositions || splatPositions.length === 0) {
      return null;
    }

    let closestDist = Infinity;
    let hitPosition = -1;
    const numSplats = splatPositions.length / 3;

    for (let i = 0; i < numSplats; i++) {
      const px = splatPositions[i * 3];
      const py = splatPositions[i * 3 + 1];
      const pz = splatPositions[i * 3 + 2];
      const radius = 0.5;

      const dist = this.intersectBox(
        ray,
        [px - radius, py - radius, pz - radius],
        [px + radius, py + radius, pz + radius]
      );

      if (dist !== null && dist < closestDist) {
        closestDist = dist;
        // Restore the original splat index through the sort permutation;
        // without a mapping this is just the traversal position `i`.
        hitPosition = i;
      }
    }

    if (hitPosition === -1) return null;

    const hitIndex = originalSplatIndex(sortedIndices, hitPosition);

    const hitPos = new Float32Array([
      ray.origin[0] + ray.direction[0] * closestDist,
      ray.origin[1] + ray.direction[1] * closestDist,
      ray.origin[2] + ray.direction[2] * closestDist
    ]);

    return {
      splatIndex: hitIndex,
      distance: closestDist,
      position: hitPos
    };
  }

  public destroy(): void {
    if (this.bvhBuffer && typeof this.bvhBuffer.destroy === 'function') {
      this.bvhBuffer.destroy();
    }
  }
}

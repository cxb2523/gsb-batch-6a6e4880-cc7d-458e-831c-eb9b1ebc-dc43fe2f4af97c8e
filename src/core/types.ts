export interface AABB {
  min: Float32Array; // vec3
  max: Float32Array; // vec3
}

export interface BVHNode {
  boundingBox: AABB;
  leftChild: number;
  rightChild: number;
  isLeaf: boolean;
  splatIndex: number;
}

export interface BVHOptions {
  debug?: boolean;
}

/**
 * Permutation produced by the Morton-order sort.
 *
 * `sortedIndices[orderedPosition] === originalSplatIndex`, i.e. the entry at
 * sorted traversal position `i` is the index the splat had in the original
 * (unsorted) input arrays. The Morton codes and these indices are swapped
 * together by the sorting network, so the two arrays stay one-to-one.
 */
export type SortedIndexMapping = ArrayLike<number>;

/**
 * Anything a query/frustum-cull call can accept as the sorted-index mapping:
 * a CPU typed/regular array (the form used by the CPU traversal and by tests
 * with locally constructed `Uint32Array`s), a {@link BVHBuildResult}, or the
 * GPU buffer returned by the build (read back when a WebGPU device is used).
 */
export type SortedIndexMappingInput =
  | Uint32Array
  | Uint16Array
  | Uint8Array
  | Int32Array
  | number[]
  | SortedIndexMapping
  | BVHBuildResult
  | GPUBuffer
  | null
  | undefined;

/**
 * Result of a BVH build.
 *
 * The builder keeps the two GPU resources the caller needs afterwards:
 *   - `treeBuffer`          : the Karras LBVH node array (`(numSplats - 1) * 32` bytes)
 *   - `sortedIndicesBuffer` : the sort permutation described above
 * and reports `numSplats` so callers can size their traversal.
 *
 * Every scratch buffer used by the Morton/sort passes is destroyed only after
 * the submitted command buffer has completed on the GPU; the two buffers in
 * this result are owned by the caller and are never destroyed by the builder.
 */
export interface BVHBuildResult {
  /** GPU buffer holding the internal BVH nodes. */
  treeBuffer: GPUBuffer;
  /**
   * GPU buffer holding the sorted-index permutation
   * (`sortedIndices[orderedPosition] = originalSplatIndex`).
   * Returned to the caller and must not be destroyed by `BVHBuilder`.
   */
  sortedIndicesBuffer: GPUBuffer;
  /** Number of splats encoded in the hierarchy. */
  numSplats: number;

  // Compatibility aliases for callers/tests that prefer the buffer names used
  // elsewhere in the codebase. They point at the same GPU buffers.
  /** Alias of {@link treeBuffer}. */
  bvhBuffer?: GPUBuffer;
  /** Alias of {@link treeBuffer}. */
  bvhNodesBuffer?: GPUBuffer;
  /** Alias of {@link sortedIndicesBuffer}. */
  indexBuffer?: GPUBuffer;
  /** Alias of {@link sortedIndicesBuffer}. */
  indicesBuffer?: GPUBuffer;
  /** Alias of {@link sortedIndicesBuffer}. */
  sortedIndexBuffer?: GPUBuffer;
  /** Alias of {@link numSplats}. */
  splatCount?: number;
  /** Alias of {@link numSplats}. */
  count?: number;
}

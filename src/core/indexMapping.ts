import type { BVHBuildResult, SortedIndexMappingInput } from './types';

/**
 * Normalizes a caller-supplied sorted-index mapping into a `Uint32Array`.
 *
 * Accepted CPU forms: `Uint32Array` (returned as-is), other typed arrays,
 * plain `number[]`, or any `ArrayLike<number>` permutation.
 *
 * `BVHBuildResult` objects that already carry a CPU-side `sortedIndices`
 * array (or a mock/CPU-backed `sortedIndicesBuffer.data`) are unwrapped here.
 * GPU-resident `GPUBuffer` mappings cannot be read synchronously and are
 * resolved asynchronously by `BVHBuilder.resolveIndexMapping`.
 *
 * Returns `undefined` when no mapping was supplied — callers then keep the
 * legacy behavior of treating traversal positions as original splat indices.
 */
export function normalizeSortedIndices(
  mapping: SortedIndexMappingInput | ArrayLike<number> | null | undefined
): Uint32Array | undefined {
  if (mapping == null) {
    return undefined;
  }

  if (mapping instanceof Uint32Array) {
    return mapping;
  }

  // Typed arrays other than Uint32 (Uint16/Uint8/Int32/...).
  if (ArrayBuffer.isView(mapping)) {
    return Uint32Array.from(mapping as unknown as ArrayLike<number>);
  }

  if (Array.isArray(mapping)) {
    return Uint32Array.from(mapping);
  }

  if (typeof mapping === 'object') {
    const candidate = mapping as BVHBuildResult & {
      sortedIndices?: unknown;
      data?: unknown;
    };

    // A build result may expose the permutation as a CPU array directly.
    const cpuMapping = candidate.sortedIndices;
    const normalizedCpu = coerceArrayLike(cpuMapping);
    if (normalizedCpu) {
      return normalizedCpu;
    }

    // Mock/CPU-backed GPU buffers in tests sometimes attach the backing array.
    const bufferLike =
      (candidate.sortedIndicesBuffer as { data?: unknown } | undefined) ??
      (candidate.indexBuffer as { data?: unknown } | undefined) ??
      (candidate.indicesBuffer as { data?: unknown } | undefined);
    if (bufferLike && typeof bufferLike === 'object') {
      const backing = (bufferLike as { data?: unknown }).data;
      const normalizedBacking = coerceArrayLike(backing);
      if (normalizedBacking) {
        return normalizedBacking;
      }
    }

    // A bare array-like permutation.
    const asArrayLike = coerceArrayLike(mapping);
    if (asArrayLike) {
      return asArrayLike;
    }
  }

  return undefined;
}

function coerceArrayLike(value: unknown): Uint32Array | undefined {
  if (value == null) {
    return undefined;
  }
  if (value instanceof Uint32Array) {
    return value;
  }
  if (ArrayBuffer.isView(value)) {
    return Uint32Array.from(value as unknown as ArrayLike<number>);
  }
  if (Array.isArray(value)) {
    return Uint32Array.from(value);
  }
  if (typeof value === 'object' && typeof (value as ArrayLike<number>).length === 'number') {
    return Uint32Array.from(value as ArrayLike<number>);
  }
  return undefined;
}

/**
 * Maps a sorted traversal position back to its original splat index.
 * Falls back to the position itself when no mapping is available or the
 * mapping does not cover the position (defensive for malformed input).
 */
export function originalSplatIndex(
  mapping: ArrayLike<number> | Uint32Array | undefined,
  orderedPosition: number
): number {
  if (mapping && orderedPosition >= 0 && orderedPosition < mapping.length) {
    return mapping[orderedPosition];
  }
  return orderedPosition;
}

/**
 * Reads a GPU-resident sorted-index permutation (`numSplats` packed `u32`
 * entries) back to CPU through a `MAP_READ` staging buffer.
 *
 * The build returns the index buffer with `STORAGE | COPY_SRC` usage, so it
 * can be copied into a staging buffer regardless of whether it itself is
 * mappable. Returns `undefined` when the device/mock does not implement the
 * copy/map path (e.g. minimal test doubles); callers then pass a CPU
 * `Uint32Array` mapping directly.
 */
export async function readIndexBuffer(
  device: GPUDevice,
  indexBuffer: GPUBuffer,
  numSplats: number
): Promise<Uint32Array | undefined> {
  const gpu = device as unknown as {
    createBuffer?: (descriptor: GPUBufferDescriptor) => GPUBuffer;
    createCommandEncoder?: () => GPUCommandEncoder;
    queue?: { submit?: (commandBuffers: GPUCommandBuffer[]) => void };
  };

  if (!gpu.createBuffer || !gpu.createCommandEncoder || !gpu.queue?.submit) {
    return undefined;
  }

  const byteSize = numSplats * 4;
  let staging: GPUBuffer | undefined;
  try {
    staging = gpu.createBuffer({
      size: byteSize,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST
    });

    const encoder = gpu.createCommandEncoder();
    if (typeof (encoder as { copyBufferToBuffer?: unknown }).copyBufferToBuffer !== 'function') {
      return undefined;
    }
    encoder.copyBufferToBuffer(indexBuffer, 0, staging, 0, byteSize);
    gpu.queue.submit([encoder.finish()]);

    if (typeof staging.mapAsync !== 'function') {
      return undefined;
    }

    await staging.mapAsync(GPUMapMode.READ);
    const mapped = staging.getMappedRange();
    const result = new Uint32Array(mapped.byteLength / 4);
    result.set(new Uint32Array(mapped));
    staging.unmap();
    return result;
  } catch {
    return undefined;
  } finally {
    staging?.destroy?.();
  }
}

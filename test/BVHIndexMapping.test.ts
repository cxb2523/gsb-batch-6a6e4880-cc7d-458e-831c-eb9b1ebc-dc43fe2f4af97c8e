import { describe, it, expect, vi } from 'vitest';
import { BVHBuilder } from '../src/core/BVHBuilder';
import { SplatRaycaster } from '../src/raycast/SplatRaycaster';

// Minimal WebGPU global constants used by the builder at runtime.
(globalThis as any).GPUBufferUsage = {
  MAP_READ: 1,
  MAP_WRITE: 2,
  COPY_SRC: 4,
  COPY_DST: 8,
  UNIFORM: 64,
  STORAGE: 128
};
(globalThis as any).GPUMapMode = { READ: 1, WRITE: 2 };

/**
 * Tracking mock device: every `createBuffer` call hands out a fresh,
 * individually tracked buffer so the build's buffer ownership/lifecycle can
 * be asserted precisely, and an event log records submission / GPU-done /
 * destruction ordering.
 */
function createTrackingDevice() {
  const events: string[] = [];
  const created: Array<{ name: string; size: number; destroy: ReturnType<typeof vi.fn> }> = [];

  const makePass = () => ({
    setPipeline: vi.fn(),
    setBindGroup: vi.fn(),
    dispatchWorkgroups: vi.fn(),
    end: vi.fn()
  });

  const device: any = {
    createShaderModule: vi.fn().mockReturnValue({}),
    createComputePipeline: vi.fn().mockReturnValue({
      getBindGroupLayout: vi.fn().mockReturnValue({})
    }),
    createBindGroup: vi.fn().mockImplementation((descriptor: unknown) => descriptor),
    createCommandEncoder: vi.fn().mockReturnValue({
      beginComputePass: vi.fn().mockImplementation(() => makePass()),
      finish: vi.fn().mockReturnValue({})
    }),
    createBuffer: vi.fn((descriptor: { size: number }) => {
      const buffer = {
        name: `buffer-${created.length}`,
        size: descriptor.size,
        destroy: vi.fn(() => events.push(`destroy:${buffer.name}`))
      };
      created.push(buffer);
      return buffer;
    }),
    queue: {
      writeBuffer: vi.fn(),
      submit: vi.fn(() => events.push('submit')),
      onSubmittedWorkDone: vi.fn(() => {
        events.push('workdone');
        return Promise.resolve(undefined);
      })
    }
  };

  return { device, events, created };
}

const minimalDevice: any = {
  createComputePipeline: () => ({ getBindGroupLayout: () => ({}) }),
  createShaderModule: () => ({}),
  createBindGroup: () => ({}),
  createCommandEncoder: () => ({
    beginComputePass: () => ({
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      dispatchWorkgroups: vi.fn(),
      end: vi.fn()
    }),
    finish: () => ({})
  }),
  createBuffer: () => ({ destroy: vi.fn() }),
  queue: { writeBuffer: vi.fn(), submit: vi.fn() }
};

const cameraIdentity = {
  projectionMatrix: new Float32Array(16),
  viewMatrix: new Float32Array([
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    0, 0, 0, 1
  ])
};

const rayAlongZ = {
  origin: new Float32Array([0, 0, -5]),
  direction: new Float32Array([0, 0, 1])
};

/** Number of bitonic sort passes the builder runs for `numSplats`. */
function countSortPasses(numSplats: number): number {
  let nextPow2 = 1;
  while (nextPow2 < numSplats) nextPow2 <<= 1;
  let passes = 0;
  for (let stage = 2; stage <= nextPow2; stage <<= 1) {
    for (let step = stage >> 1; step > 0; step >>= 1) passes += 1;
  }
  return passes;
}

describe('BVH build result carries the sorted index mapping', () => {
  it('returns tree buffer, sorted index buffer and splat count', async () => {
    const { device, created } = createTrackingDevice();
    const builder = new BVHBuilder(device);
    const count = 8;

    const result = await builder.buildHierarchy(
      { destroy: vi.fn() } as unknown as GPUBuffer,
      count,
      { destroy: vi.fn() } as unknown as GPUBuffer
    );

    expect(result.numSplats).toBe(count);
    expect(result.treeBuffer).toBe(created[4]); // bvhNodesBuffer
    // count=8 runs 6 passes (even) -> final ordered pair is the first pair.
    expect(result.sortedIndicesBuffer).toBe(created[1]); // indicesBuffer
    // Compatibility aliases point at the same buffers / count.
    expect(result.bvhBuffer).toBe(created[4]);
    expect(result.bvhNodesBuffer).toBe(created[4]);
    expect(result.indexBuffer).toBe(created[1]);
    expect(result.indicesBuffer).toBe(created[1]);
    expect(result.sortedIndexBuffer).toBe(created[1]);
    expect(result.splatCount).toBe(count);
    expect(result.count).toBe(count);
  });

  it('the build() convenience wrapper returns the same result shape', async () => {
    const { device, created } = createTrackingDevice();
    const builder = new BVHBuilder(device);

    const result = await builder.build({
      centerBuffer: { destroy: vi.fn() } as unknown as GPUBuffer,
      count: 4,
      boundsBuffer: { destroy: vi.fn() } as unknown as GPUBuffer
    });

    // Allocation order: 0 morton, 1 indices, 2 mortonOut, 3 indicesOut,
    // 4 bvhNodes (3 internal nodes * 32 bytes), 5 stepUniforms.
    expect(result.numSplats).toBe(4);
    expect(result.treeBuffer).toBe(created[4]);
    // n=4 -> nextPow2=4 -> 3 sort passes (odd) -> final pair is the Out pair.
    expect(result.sortedIndicesBuffer).toBe(created[3]);
    expect(result.sortedIndicesBuffer.destroy).not.toHaveBeenCalled();
    expect(created[1].destroy).toHaveBeenCalledTimes(1); // non-final index buffer
  });

  it.each([1, 2, 3, 4, 8, 16, 1024])(
    'selects the correct final index buffer after the ping-pong for n=%s',
    async (count) => {
      const { device, created } = createTrackingDevice();
      const builder = new BVHBuilder(device);

      const result = await builder.buildHierarchy(
        { destroy: vi.fn() } as unknown as GPUBuffer,
        count,
        { destroy: vi.fn() } as unknown as GPUBuffer
      );

      const passes = countSortPasses(count);
      const finalOnOutPair = passes % 2 === 1;
      // Allocation order: 0 mortonIn, 1 indicesIn, 2 mortonOut, 3 indicesOut,
      // 4 bvhNodes, 5 stepUniforms.
      const expectedIndex = finalOnOutPair ? created[3] : created[1];
      const expectedMorton = finalOnOutPair ? created[2] : created[0];
      const scratchIndex = finalOnOutPair ? created[1] : created[3];

      expect(result.sortedIndicesBuffer).toBe(expectedIndex);
      expect(result.treeBuffer).toBe(created[4]);

      // Returned resources are never destroyed.
      expect(expectedIndex.destroy).not.toHaveBeenCalled();
      expect(created[4].destroy).not.toHaveBeenCalled();

      // Every temporary buffer is destroyed exactly once: both Morton pairs,
      // the non-final index pair and the uniform buffer.
      expect(created[0].destroy).toHaveBeenCalledTimes(1);
      expect(created[2].destroy).toHaveBeenCalledTimes(1);
      expect(expectedMorton.destroy).toHaveBeenCalledTimes(1);
      expect(scratchIndex.destroy).toHaveBeenCalledTimes(1);
      expect(created[5].destroy).toHaveBeenCalledTimes(1);
    }
  );

  it('releases scratch buffers only after submit and GPU completion', async () => {
    const { device, events, created } = createTrackingDevice();
    const builder = new BVHBuilder(device);

    await builder.buildHierarchy(
      { destroy: vi.fn() } as unknown as GPUBuffer,
      8,
      { destroy: vi.fn() } as unknown as GPUBuffer
    );

    const submitAt = events.indexOf('submit');
    const workDoneAt = events.indexOf('workdone');
    const firstDestroyAt = events.findIndex((event) => event.startsWith('destroy:'));

    expect(submitAt).toBeGreaterThanOrEqual(0);
    expect(workDoneAt).toBeGreaterThan(submitAt);
    expect(firstDestroyAt).toBeGreaterThan(workDoneAt);
    // The returned index buffer (created[1] for n=8) never appears in destroy events.
    expect(events.some((event) => event === `destroy:${created[1].name}`)).toBe(false);
    expect(events.some((event) => event === `destroy:${created[4].name}`)).toBe(false);
  });

  it('throws RangeError for invalid counts without allocating buffers', async () => {
    const { device, created } = createTrackingDevice();
    const builder = new BVHBuilder(device);
    const buffer = {} as GPUBuffer;

    await expect(builder.buildHierarchy(buffer, 0, buffer)).rejects.toThrow(RangeError);
    await expect(builder.buildHierarchy(buffer, -10, buffer)).rejects.toThrow(RangeError);
    await expect(builder.buildHierarchy(buffer, 10.5, buffer)).rejects.toThrow(RangeError);
    expect(created).toHaveLength(0);
  });
});

describe('ray queries with the sorted-index mapping', () => {
  it('returns the ORIGINAL splat index for shuffled (out-of-order) input', async () => {
    const builder = new BVHBuilder(minimalDevice);

    // Original input order: original index -> center. The scene is shuffled
    // relative to Morton/sorted traversal order.
    const originalPositions = new Float32Array([
      10, 10, 10, // original 0: off the ray
      0, 0, 0,    // original 1: on the ray, closest (hit at t=4.5)
      0, 0, 2,    // original 2: on the ray, farther (t=6.5)
      0, 0, -2000 // original 3: behind the ray, no hit
    ]);

    // Sort permutation: sorted traversal position k -> original index.
    // This is exactly the permutation the GPU sort keeps alongside Morton keys.
    const order = [1, 2, 0, 3];
    const sortedIndices = new Uint32Array(order);
    const sortedPositions = new Float32Array(originalPositions.length);
    for (let k = 0; k < order.length; k++) {
      const original = order[k];
      sortedPositions[k * 3] = originalPositions[original * 3];
      sortedPositions[k * 3 + 1] = originalPositions[original * 3 + 1];
      sortedPositions[k * 3 + 2] = originalPositions[original * 3 + 2];
    }

    // Sanity: traversal position 0 is the closest hit's position.
    expect(sortedPositions[2]).toBe(0);

    const hit = await builder.query(rayAlongZ, sortedPositions, sortedIndices);
    expect(hit).not.toBeNull();
    // The closest candidate is traversal position 0; mapping restores original 1.
    expect(hit?.splatIndex).toBe(1);
    expect(hit?.distance).toBeCloseTo(4.5, 6);
  });

  it('keeps the legacy positional result when no mapping is provided', async () => {
    const builder = new BVHBuilder(minimalDevice);

    // Classic legacy scenario: two splats in original order, first is the hit.
    const legacyPositions = new Float32Array([0, 0, 0, 10, 10, 10]);
    const hit = await builder.query(rayAlongZ, legacyPositions);
    expect(hit).not.toBeNull();
    expect(hit?.splatIndex).toBe(0);
    expect(hit?.distance).toBeCloseTo(4.5, 6);

    // Same shuffled traversal array as the mapping test, but WITHOUT a mapping:
    // the result must be the traversal position (0), not the original index (1).
    const shuffledTraversal = new Float32Array([
      0, 0, 0,
      0, 0, 2,
      10, 10, 10,
      0, 0, -2000
    ]);
    const legacyHit = await builder.query(rayAlongZ, shuffledTraversal);
    expect(legacyHit?.splatIndex).toBe(0);

    // An identity mapping must be indistinguishable from omitting the mapping.
    const identityHit = await builder.query(
      rayAlongZ,
      shuffledTraversal,
      new Uint32Array([0, 1, 2, 3])
    );
    expect(identityHit?.splatIndex).toBe(0);
  });

  it('works through SplatRaycaster directly with a mapping', async () => {
    const raycaster = new SplatRaycaster();
    const sortedPositions = new Float32Array([
      0, 0, 0, // traversal 0 -> original 4 (closest)
      1, 0, 0, // traversal 1 -> original 1 (parallel slab miss at x=1? box starts 0.5)
      10, 10, 10 // traversal 2 -> original 0 (miss)
    ]);
    const mapping = new Uint32Array([4, 1, 0]);

    const hit = await raycaster.intersectRay(rayAlongZ, sortedPositions, mapping);
    expect(hit).not.toBeNull();
    expect(hit?.splatIndex).toBe(4);
    expect(hit?.distance).toBeCloseTo(4.5, 6);

    const legacy = await raycaster.intersectRay(rayAlongZ, sortedPositions);
    expect(legacy?.splatIndex).toBe(0);
  });

  it('accepts the returned GPU index buffer by reading it back through staging', async () => {
    const mapping = new Uint32Array([7, 3, 0, 9]);
    const returnedIndexBuffer = { destroy: vi.fn() };
    let stagingBuffer: any;

    const readbackDevice: any = {
      createComputePipeline: () => ({ getBindGroupLayout: () => ({}) }),
      createShaderModule: () => ({}),
      createBindGroup: () => ({}),
      createBuffer: vi.fn((descriptor: { size: number; usage: number }) => {
        if ((descriptor.usage & 1) !== 0) {
          // MAP_READ staging buffer whose mapped range already contains the
          // permutation the (mock) GPU copy would have produced.
          const backing = new ArrayBuffer(descriptor.size);
          new Uint32Array(backing).set(mapping);
          stagingBuffer = {
            destroy: vi.fn(),
            mapAsync: vi.fn(async () => undefined),
            getMappedRange: () => backing,
            unmap: vi.fn()
          };
          return stagingBuffer;
        }
        return { destroy: vi.fn() };
      }),
      createCommandEncoder: () => ({
        beginComputePass: () => ({
          setPipeline: vi.fn(),
          setBindGroup: vi.fn(),
          dispatchWorkgroups: vi.fn(),
          end: vi.fn()
        }),
        copyBufferToBuffer: vi.fn(),
        finish: () => ({})
      }),
      queue: { submit: vi.fn(), writeBuffer: vi.fn() }
    };

    const builder = new BVHBuilder(readbackDevice);
    const positions = new Float32Array([
      0, 0, 0,
      0, 0, 2,
      10, 10, 10,
      0, 0, -2000
    ]);

    const hit = await builder.query(rayAlongZ, positions, returnedIndexBuffer as unknown as GPUBuffer);
    expect(hit).not.toBeNull();
    // Traversal position 0 maps through the read-back buffer to original 7.
    expect(hit?.splatIndex).toBe(7);
    expect(stagingBuffer?.mapAsync).toHaveBeenCalled();
    expect(stagingBuffer?.unmap).toHaveBeenCalled();
    expect(stagingBuffer?.destroy).toHaveBeenCalledTimes(1);
  });
});

describe('frustum culling with the sorted-index mapping', () => {
  it('returns the ORIGINAL splat index set when a mapping is provided', async () => {
    const builder = new BVHBuilder(minimalDevice);

    // Original order:
    //   orig 0: (0,0,-5)    visible   (vz=-5 in (-1000, 0.1))
    //   orig 1: (0,0,10)    culled    (vz >= 0.1)
    //   orig 2: (0,0,-2000) culled    (vz <= -1000)
    //   orig 3: (0,0,-50)   visible
    const originalPositions = new Float32Array([
      0, 0, -5,
      0, 0, 10,
      0, 0, -2000,
      0, 0, -50
    ]);

    // Sorted traversal order -> original index.
    const order = [2, 0, 3, 1];
    const sortedIndices = new Uint32Array(order);
    const sortedPositions = new Float32Array(originalPositions.length);
    for (let k = 0; k < order.length; k++) {
      const original = order[k];
      sortedPositions[k * 3] = originalPositions[original * 3];
      sortedPositions[k * 3 + 1] = originalPositions[original * 3 + 1];
      sortedPositions[k * 3 + 2] = originalPositions[original * 3 + 2];
    }

    const visible = await builder.frustumCull(cameraIdentity, sortedPositions, sortedIndices);
    expect(Array.from(visible)).toEqual([0, 3]);
  });

  it('returns traversal positions when the mapping is omitted (legacy)', async () => {
    const builder = new BVHBuilder(minimalDevice);
    const sortedPositions = new Float32Array([
      0, 0, -2000, // traversal 0 culled
      0, 0, -5,    // traversal 1 visible
      0, 0, -50,   // traversal 2 visible
      0, 0, 10     // traversal 3 culled
    ]);

    const visible = await builder.frustumCull(cameraIdentity, sortedPositions);
    expect(Array.from(visible)).toEqual([1, 2]);

    // Empty / missing positions still yield an empty result.
    expect((await builder.frustumCull(cameraIdentity, undefined)).length).toBe(0);
    expect((await builder.frustumCull(cameraIdentity, new Float32Array(0))).length).toBe(0);
  });

  it('preserves the original three-splat legacy filtering result', async () => {
    const builder = new BVHBuilder(minimalDevice);
    const positions = new Float32Array([
      0, 0, -5,
      0, 0, 10,
      0, 0, -2000
    ]);
    const visible = await builder.frustumCull(cameraIdentity, positions);
    expect(Array.from(visible)).toEqual([0]);
  });
});

describe('sort network lockstep key/index swapping (CPU model)', () => {
  /**
   * Faithful small model of `radixSort.wgsl` + the builder's ping-pong
   * bookkeeping: every compare-swap moves the Morton key and its companion
   * original index together. Verifies the invariant A5 relies on — after the
   * network, the final key buffer and index buffer are one-to-one and the
   * permutation restores original indices.
   */
  function runLockstepSort(numSplats: number, keysIn: number[], indicesIn: number[]) {
    let nextPow2 = 1;
    while (nextPow2 < numSplats) nextPow2 <<= 1;

    let currentInKeys = keysIn.slice();
    let currentInIndices = indicesIn.slice();
    let currentOutKeys = new Array<number>(numSplats);
    let currentOutIndices = new Array<number>(numSplats);

    for (let stage = 2; stage <= nextPow2; stage <<= 1) {
      for (let step = stage >> 1; step > 0; step >>= 1) {
        const pairDist = step;
        const outKeys = new Array<number>(numSplats);
        const outIndices = new Array<number>(numSplats);

        for (let i = 0; i < numSplats; i++) {
          const isLeft = (i & pairDist) === 0;
          // Mirrors WGSL `select(i - pairDist, i + pairDist, isLeft)`:
          // the left member pairs with i + pairDist, the right with i - pairDist.
          const partner = isLeft ? i + pairDist : i - pairDist;
          const dirAscending = (i & stage) === 0;

          if (isLeft && partner < numSplats) {
            const keyA = currentInKeys[i];
            const valA = currentInIndices[i];
            const keyB = currentInKeys[partner];
            const valB = currentInIndices[partner];
            const shouldSwap = dirAscending ? keyA > keyB : keyA < keyB;

            if (shouldSwap) {
              outKeys[i] = keyB; outIndices[i] = valB;
              outKeys[partner] = keyA; outIndices[partner] = valA;
            } else {
              outKeys[i] = keyA; outIndices[i] = valA;
              outKeys[partner] = keyB; outIndices[partner] = valB;
            }
          } else if (partner >= numSplats) {
            outKeys[i] = currentInKeys[i];
            outIndices[i] = currentInIndices[i];
          }
        }

        // Mirror the builder's pointer swap: output becomes the next input.
        currentInKeys = outKeys;
        currentInIndices = outIndices;
      }
    }

    return { keys: currentInKeys, indices: currentInIndices };
  }

  it('keeps keys and original indices paired through every swap for shuffled input', () => {
    const n = 8; // full power-of-two network: every comparator is in range
    // Distinct "Morton-like" keys in shuffled input order; indices are identity.
    const keys = [900, 12, 450, 3, 777, 100, 333, 512];
    const indices = [0, 1, 2, 3, 4, 5, 6, 7];

    const { keys: sortedKeys, indices: sortedIndices } = runLockstepSort(n, keys, indices);

    // Keys come out ascending.
    expect(sortedKeys).toEqual([...keys].sort((a, b) => a - b));
    // The permutation is a complete mapping of original indices.
    expect([...sortedIndices].sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    // One-to-one correspondence: sortedKeys[k] === keys[sortedIndices[k]],
    // proving the index buffer and Morton buffer were swapped in lockstep.
    for (let k = 0; k < n; k++) {
      expect(sortedKeys[k]).toBe(keys[sortedIndices[k]]);
    }
    // The permutation actually restores the shuffled originals (not identity).
    expect(sortedIndices).not.toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });

  it('preserves lockstep pairing for a non-power-of-two count as the builder dispatches it', () => {
    const n = 7;
    const keys = [900, 12, 450, 3, 777, 100, 333];
    const indices = [0, 1, 2, 3, 4, 5, 6];

    const { keys: finalKeys, indices: finalIndices } = runLockstepSort(n, keys, indices);

    // Regardless of the truncated network's ordering edge cases, every output
    // slot must still carry a valid original index paired with its own key —
    // the synchronization invariant the build relies on.
    expect(finalIndices).toHaveLength(n);
    expect([...finalIndices].sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    for (let k = 0; k < n; k++) {
      expect(finalKeys[k]).toBe(keys[finalIndices[k]]);
    }
  });
});

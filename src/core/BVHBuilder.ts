import { BVHOptions, BVHBuildResult, SortedIndexMappingInput } from './types';
import { mortonShader } from '../shaders/morton.wgsl';
import { radixSortShader } from '../shaders/radixSort.wgsl';
import { bvhBuildShader } from '../shaders/bvhBuild.wgsl';
import { SplatRaycaster, Ray, RaycastHit } from '../raycast/SplatRaycaster';
import { normalizeSortedIndices, originalSplatIndex, readIndexBuffer } from './indexMapping';

export class BVHBuilder {
  private device: GPUDevice;
  private mortonPipeline!: GPUComputePipeline;
  private radixSortPipeline!: GPUComputePipeline;
  private bvhPipeline!: GPUComputePipeline;
  private raycaster: SplatRaycaster;

  constructor(device: GPUDevice, private options: BVHOptions = {}) {
    this.device = device;
    this.raycaster = new SplatRaycaster(device);
    this.initPipelines();
  }

  private initPipelines(): void {
    this.mortonPipeline = this.device.createComputePipeline({
      label: 'Morton Code Generator Pipeline',
      layout: 'auto',
      compute: {
        module: this.device.createShaderModule({ code: mortonShader }),
        entryPoint: 'main'
      }
    });

    this.radixSortPipeline = this.device.createComputePipeline({
      label: 'Bitonic Radix Sort Pipeline',
      layout: 'auto',
      compute: {
        module: this.device.createShaderModule({ code: radixSortShader }),
        entryPoint: 'main'
      }
    });

    this.bvhPipeline = this.device.createComputePipeline({
      label: 'Radix Tree BVH Construction Pipeline',
      layout: 'auto',
      compute: {
        module: this.device.createShaderModule({ code: bvhBuildShader }),
        entryPoint: 'main'
      }
    });
  }

  public async buildHierarchy(splatCenterBuffer: GPUBuffer, numSplats: number, boundsBuffer: GPUBuffer): Promise<BVHBuildResult> {
    // Validate before allocating anything so invalid calls cannot leak buffers.
    if (!Number.isInteger(numSplats) || numSplats <= 0) {
      throw new RangeError(`Invalid splat count: ${numSplats}. Expected positive integer.`);
    }

    const mortonBuffer = this.device.createBuffer({
      size: numSplats * 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC
    });

    const indicesBuffer = this.device.createBuffer({
      size: numSplats * 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC
    });

    const mortonOutBuffer = this.device.createBuffer({
      size: numSplats * 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC
    });

    const indicesOutBuffer = this.device.createBuffer({
      size: numSplats * 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC
    });

    const numInternalNodes = numSplats - 1;
    const bvhNodesBuffer = this.device.createBuffer({
      size: numInternalNodes * 32,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC
    });

    const commandEncoder = this.device.createCommandEncoder();

    const mortonBindGroup = this.device.createBindGroup({
      layout: this.mortonPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: splatCenterBuffer } },
        { binding: 1, resource: { buffer: mortonBuffer } },
        { binding: 2, resource: { buffer: indicesBuffer } },
        { binding: 3, resource: { buffer: boundsBuffer } }
      ]
    });

    const workgroups = Math.ceil(numSplats / 256);
    const mortonPass = commandEncoder.beginComputePass({ label: 'Morton Compute Pass' });
    mortonPass.setPipeline(this.mortonPipeline);
    mortonPass.setBindGroup(0, mortonBindGroup);
    mortonPass.dispatchWorkgroups(workgroups);
    mortonPass.end();

    let nextPow2 = 1;
    while (nextPow2 < numSplats) {
      nextPow2 <<= 1;
    }

    // Ping-pong state. Each sort step reads the current *input* pair and
    // writes the current *output* pair, after which the roles swap. Because
    // the swap is performed for BOTH keys (Morton codes) and values (splat
    // indices) in lockstep, after the final step `currentIn*` is the buffer
    // that holds the fully ordered key+permutation pair — it is NOT always
    // the buffer created first.
    let currentInMorton = mortonBuffer;
    let currentInIndices = indicesBuffer;
    let currentOutMorton = mortonOutBuffer;
    let currentOutIndices = indicesOutBuffer;

    const stepUniformsBuffer = this.device.createBuffer({
      size: 16,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
    });

    for (let stage = 2; stage <= nextPow2; stage <<= 1) {
      for (let step = stage >> 1; step > 0; step >>= 1) {
        this.device.queue.writeBuffer(stepUniformsBuffer, 0, new Uint32Array([numSplats, stage, step, 1]));

        const sortBindGroup = this.device.createBindGroup({
          layout: this.radixSortPipeline.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: currentInMorton } },
            { binding: 1, resource: { buffer: currentInIndices } },
            { binding: 2, resource: { buffer: currentOutMorton } },
            { binding: 3, resource: { buffer: currentOutIndices } },
            { binding: 4, resource: { buffer: stepUniformsBuffer } }
          ]
        });

        const sortPass = commandEncoder.beginComputePass({ label: `Bitonic Sort Pass stage ${stage} step ${step}` });
        sortPass.setPipeline(this.radixSortPipeline);
        sortPass.setBindGroup(0, sortBindGroup);
        sortPass.dispatchWorkgroups(workgroups);
        sortPass.end();

        // Swap the key buffers.
        const tempMorton = currentInMorton;
        currentInMorton = currentOutMorton;
        currentOutMorton = tempMorton;

        // Swap the companion index buffers in the exact same way so the
        // permutation stays aligned with its Morton keys.
        const tempIndices = currentInIndices;
        currentInIndices = currentOutIndices;
        currentOutIndices = tempIndices;
      }
    }

    // The final ordered data lives in the current input buffers.
    const finalSortedMortonBuffer = currentInMorton;
    const finalSortedIndicesBuffer = currentInIndices;

    const bvhBindGroup = this.device.createBindGroup({
      layout: this.bvhPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: finalSortedMortonBuffer } },
        { binding: 1, resource: { buffer: bvhNodesBuffer } }
      ]
    });

    const bvhPass = commandEncoder.beginComputePass({ label: 'BVH Compute Pass' });
    bvhPass.setPipeline(this.bvhPipeline);
    bvhPass.setBindGroup(0, bvhBindGroup);
    bvhPass.dispatchWorkgroups(workgroups);
    bvhPass.end();

    // Submit everything (Morton -> sort network -> tree) as one submission and
    // wait for the GPU to finish before releasing any scratch buffer.
    this.device.queue.submit([commandEncoder.finish()]);

    if (typeof (this.device.queue as { onSubmittedWorkDone?: () => Promise<void> }).onSubmittedWorkDone === 'function') {
      await (this.device.queue as { onSubmittedWorkDone: () => Promise<void> }).onSubmittedWorkDone();
    }

    // Release scratch resources only after GPU completion. The BVH node buffer
    // and the final sorted-index buffer are returned to the caller and must
    // survive; everything else (both Morton ping-pong buffers, the index
    // buffer that did not end up holding the result, and the uniforms) is
    // temporary and destroyed exactly once.
    const scratchBuffers: GPUBuffer[] = [
      mortonBuffer,
      mortonOutBuffer,
      // Only the non-final index pair is scratch; the final one is returned.
      ...([indicesBuffer, indicesOutBuffer].filter((buffer) => buffer !== finalSortedIndicesBuffer)),
      stepUniformsBuffer
    ];

    for (const buffer of scratchBuffers) {
      buffer?.destroy?.();
    }

    const result: BVHBuildResult = {
      treeBuffer: bvhNodesBuffer,
      sortedIndicesBuffer: finalSortedIndicesBuffer,
      numSplats,
      // Compatibility aliases for alternative naming conventions.
      bvhBuffer: bvhNodesBuffer,
      bvhNodesBuffer,
      indexBuffer: finalSortedIndicesBuffer,
      indicesBuffer: finalSortedIndicesBuffer,
      sortedIndexBuffer: finalSortedIndicesBuffer,
      splatCount: numSplats,
      count: numSplats
    };

    return result;
  }

  public async build(splats: { centerBuffer: GPUBuffer, count: number, boundsBuffer: GPUBuffer }): Promise<BVHBuildResult> {
    return this.buildHierarchy(splats.centerBuffer, splats.count, splats.boundsBuffer);
  }

  /**
   * Resolves a sorted-index mapping argument into a CPU `Uint32Array`.
   *
   * CPU arrays/array-likes are normalized directly. A {@link BVHBuildResult}
   * or a GPU buffer is handled when it carries a CPU backing array (mock
   * devices / staging); a real `GPUBuffer` is copied through a MAP_READ
   * staging buffer and mapped back. Returns `undefined` when no mapping was
   * supplied so callers keep legacy positional behavior.
   */
  private async resolveIndexMapping(
    mapping: SortedIndexMappingInput,
    numSplats: number
  ): Promise<Uint32Array | undefined> {
    const cpuMapping = normalizeSortedIndices(mapping);
    if (cpuMapping) {
      return cpuMapping;
    }

    if (mapping == null || typeof mapping !== 'object') {
      return undefined;
    }

    const record = mapping as BVHBuildResult & Record<string, unknown>;
    const gpuBuffer =
      (record.sortedIndicesBuffer as GPUBuffer | undefined) ??
      (record.indexBuffer as GPUBuffer | undefined) ??
      (record.indicesBuffer as GPUBuffer | undefined) ??
      (mapping as GPUBuffer);

    if (!gpuBuffer || typeof (gpuBuffer as { destroy?: unknown }).destroy !== 'function') {
      return undefined;
    }

    return readIndexBuffer(this.device, gpuBuffer, numSplats);
  }

  public async query(
    ray: Ray,
    splatPositions?: Float32Array,
    sortedIndices?: SortedIndexMappingInput
  ): Promise<RaycastHit | null> {
    const numSplats = splatPositions ? splatPositions.length / 3 : 0;
    const mapping = await this.resolveIndexMapping(sortedIndices, numSplats);
    return this.raycaster.intersectRay(ray, splatPositions, mapping);
  }

  public async frustumCull(
    camera: { projectionMatrix: Float32Array; viewMatrix: Float32Array },
    splatPositions?: Float32Array,
    sortedIndices?: SortedIndexMappingInput
  ): Promise<Uint32Array> {
    if (!splatPositions || splatPositions.length === 0) {
      return new Uint32Array(0);
    }
    const numSplats = splatPositions.length / 3;
    const mapping = await this.resolveIndexMapping(sortedIndices, numSplats);
    const visible: number[] = [];

    // Simple bounding sphere test in view-space. `i` is the position in the
    // traversal (Morton-sorted) order; the mapping restores the original
    // splat index. Without a mapping `originalSplatIndex` returns `i`, which
    // is the legacy behavior.
    for (let i = 0; i < numSplats; i++) {
      const x = splatPositions[i * 3];
      const y = splatPositions[i * 3 + 1];
      const z = splatPositions[i * 3 + 2];

      // Transform by viewMatrix (assuming row-major 4x4)
      const vz = camera.viewMatrix[2] * x + camera.viewMatrix[6] * y + camera.viewMatrix[10] * z + camera.viewMatrix[14];

      // Near and far plane test
      if (vz < 0.1 && vz > -1000.0) {
        visible.push(originalSplatIndex(mapping, i));
      }
    }

    return new Uint32Array(visible);
  }

  public destroy(): void {
    this.raycaster?.destroy?.();
  }
}

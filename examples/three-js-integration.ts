import * as THREE from 'three';
import { BVHBuilder, SplatRaycaster, readIndexBuffer } from 'splat-bvh-core';

// Example integration with antimatter15/splat or mkkellogg/GaussianSplats3D
export async function setupSplatRaycasting(
  device: GPUDevice,
  splatCenters: Float32Array,
  numSplats: number
) {
  // 1. Create GPU buffers for splat centers and bounds
  const centerBuffer = device.createBuffer({
    size: splatCenters.byteLength,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  device.queue.writeBuffer(centerBuffer, 0, splatCenters);

  const boundsBuffer = device.createBuffer({
    size: 24, // min(vec3), max(vec3)
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  // (Compute scene bounds and write to boundsBuffer)

  // 2. Build the BVH. The result carries the tree buffer AND the sorted-index
  //    permutation that maps Morton-sorted traversal positions back to the
  //    original splat indices.
  const builder = new BVHBuilder(device);

  const buildResult = await builder.build({
    centerBuffer,
    count: numSplats,
    boundsBuffer
  });

  // Bring the sort permutation to the CPU for the CPU traversal used by the
  // raycaster/frustum cull. `builder.query` / `builder.frustumCull` also
  // accept `buildResult.sortedIndicesBuffer` directly and read it back.
  const sortedIndices = await readIndexBuffer(
    device,
    buildResult.sortedIndicesBuffer,
    buildResult.numSplats
  );
  // `sortedPositions` must be the centers reordered into the same sorted order
  // as the GPU sort (i.e. sortedPositions[i] is the center whose original
  // index is sortedIndices[i]).
  const sortedPositions = splatCenters; // reordered by the host sort pipeline

  // 3. Setup Raycaster
  const raycaster = new SplatRaycaster(device, buildResult.treeBuffer);

  // 4. Hook into Three.js raycasting
  const threeRaycaster = new THREE.Raycaster();
  const camera = new THREE.PerspectiveCamera();

  window.addEventListener('click', async (event) => {
    // Standard Three.js pointer logic
    const pointer = new THREE.Vector2();
    pointer.x = (event.clientX / window.innerWidth) * 2 - 1;
    pointer.y = -(event.clientY / window.innerHeight) * 2 - 1;
    threeRaycaster.setFromCamera(pointer, camera);

    // Query our BVH-backed splat traversal; the mapping restores the original
    // splat index even though traversal happens in sorted order.
    const hit = await raycaster.intersectRay({
      origin: new Float32Array(threeRaycaster.ray.origin.toArray()),
      direction: new Float32Array(threeRaycaster.ray.direction.toArray())
    }, sortedPositions, sortedIndices);

    if (hit) {
      console.log('Hit original splat index:', hit.splatIndex);
    }
  });

  return buildResult;
}

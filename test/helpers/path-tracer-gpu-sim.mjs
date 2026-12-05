// CPU emulation of the path tracer's GPU plumbing, used by test/path-tracer.test.mjs.
//
// Not a GPU and not a renderer: it runs the *shipped* JS methods (PathTracer.frame / traceSamples /
// readImage / encodeDisplay) against a device whose buffers are plain byte arrays, and executes the
// index arithmetic of the two WGSL modules, translated line for line:
//   cs_trace:  if (gid.x < params.size.x && gid.y < params.size.y)
//                  idx = gid.y * params.stride + gid.x; accum[idx] = sampleCount > 0 ? accum[idx] : 0 + sample
//   fs_main:   pixel = min(frag.position.xy * renderSize / canvasSize, renderSize - 1)
//                  idx = pixel.y * display.stride + pixel.x;  colour = accum[idx].xyz / accum[idx].w
// That is enough to catch a compute/display index mismatch, stale samples left in the accumulator,
// and out-of-range reads at any resolution scale — the resolution-switch failure modes — without a
// browser or a GPU.
//
// The radiance path of tracePath() is not emulated: every invocation of one dispatch writes the
// same synthetic sample derived from (pixel, sampleCount), which is all the index and accumulation
// tests need. Command encoders execute on finish() in recording order (clearBuffer, dispatch, copy),
// and queue.submit executes the finished encoder immediately: submissions run in submission order,
// exactly as WebGPU's single queue guarantees. No timestamp queries: the GPU timer reports nothing
// (tests that need a clock stub performance.now instead).

export const FULL_WIDTH = 800;
export const FULL_HEIGHT = 600;
export const ACCUM_STRIDE = FULL_WIDTH;

const typedBytes = (data) => ArrayBuffer.isView(data)
    ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data);

// GPUBufferUsage bits (mock-gpu.mjs installGPUGlobals() may also define them; values are the spec's).
const USAGE = { MAP_READ: 0x1, COPY_SRC: 0x4, COPY_DST: 0x8, UNIFORM: 0x40, STORAGE: 0x80 };

/** A GPUDevice stand-in: byte-array buffers, ordered submissions, emulated trace/display passes. */
export function simDevice() {
    const buffers = [];
    const writes = [];
    let bindGroupSeq = 0;
    // A test can hold submissions (holder.pending) to model frames that are still in flight while
    // the JS changes resolution, then release them with holder.flush() in submission order.
    const holder = {
        pending: null,      // non-null while holds are active; submitted ops accumulate in `queued`
        queued: [],
        hold() { if (!this.pending) this.pending = []; },
        flush() {
            this.pending = null;
            const ops = this.queued;
            this.queued = [];
            for (const op of ops) op();
        },
    };

    function makeBuffer({ label = '', size, usage = 0 }) {
        const buf = {
            label, size, usage,
            data: new ArrayBuffer(size),
            uniform: null,            // newest queue.writeBuffer payload, for UNIFORM buffers
            mapped: null,
            destroyed: false,
            destroy() { this.destroyed = true; },
            getMappedRange(offset = 0, length) {
                // Like the real API: an ArrayBuffer over the mapped staging range, not a typed view
                if (!this.mapped) this.mapped = this.data.slice(offset, offset + (length ?? this.size - offset));
                return this.mapped;
            },
            unmap() { this.mapped = null; },
            // mapAsync resolves immediately; the reads in tests happen after an await
            mapAsync() { return Promise.resolve(); },
        };
        buffers.push(buf);
        return buf;
    }

    const device = {
        buffers, writes, holder,
        limits: {
            minUniformBufferOffsetAlignment: 256, minStorageBufferOffsetAlignment: 256,
            maxComputeWorkgroupsPerDimension: 65535, maxStorageBufferBindingSize: 1 << 30,
            maxBufferSize: 1 << 30, maxComputeInvocationsPerWorkgroup: 256,
            maxComputeWorkgroupStorageSize: 16384, maxStorageBuffersPerShaderStage: 10,
            maxComputeWorkgroupSizeX: 256, maxComputeWorkgroupSizeY: 256, maxComputeWorkgroupSizeZ: 64,
        },
        features: new Set(),
        createBuffer: makeBuffer,
        createShaderModule: () => ({ getCompilationInfo: () => Promise.resolve({ messages: [] }) }),
        createBindGroupLayout: () => ({ label: 'layout' }),
        createPipelineLayout: () => ({ label: 'layout' }),
        createComputePipeline: ({ compute }) => ({ kind: 'compute', entryPoint: compute.entryPoint }),
        createRenderPipeline: ({ fragment }) => ({ kind: 'render', entryPoint: fragment.entryPoint }),
        createBindGroup({ entries }) {
            return { entries, label: `group${bindGroupSeq++}` };
        },
        createCommandEncoder() {
            const ops = [];
            return {
                clearBuffer(buffer) { ops.push(() => new Uint8Array(buffer.data).fill(0)); },
                beginComputePass() {
                    let pipeline, group;
                    return {
                        setPipeline(p) { pipeline = p; },
                        setBindGroup(_index, g) { group = g; },
                        dispatchWorkgroups(nx, ny) { ops.push(() => traceDispatch(device, pipeline, group, nx, ny)); },
                        end() {},
                    };
                },
                beginRenderPass() {
                    const pass = {
                        setPipeline() {}, setBindGroup(_index, g) { ops.push(() => displayDraw(device, g)); },
                        draw() {}, end() {},
                    };
                    return pass;
                },
                copyBufferToBuffer(src, srcOffset, dst, dstOffset, size) {
                    ops.push(() => new Uint8Array(dst.data).set(new Uint8Array(src.data, srcOffset, size), dstOffset));
                },
                resolveQuerySet() {},
                finish() { return { __ops: ops }; },
            };
        },
        queue: {
            writeBuffer(buffer, offset, data, dataOffset = 0, size) {
                const src = typedBytes(data);
                const bytes = size === undefined ? src : src.subarray(dataOffset, dataOffset + size);
                new Uint8Array(buffer.data).set(bytes, offset);
                if (buffer.usage & USAGE.UNIFORM) buffer.uniform = bytes.slice();
                writes.push({ buffer, offset, bytes: bytes.slice() });
            },
            submit(commands) {
                const batch = commands.flatMap(cmd => cmd.__ops);
                if (holder.pending) holder.queued.push(...batch);
                else for (const op of batch) op();
            },
            onSubmittedWorkDone: () => Promise.resolve(),
        },
        pushErrorScope() {},
        popErrorScope: () => Promise.resolve(null),
        lost: new Promise(() => {}),
        destroy() {},
        /** Last queue.writeBuffer bytes for a buffer, or undefined. */
        lastWrite(buffer) {
            for (let i = writes.length - 1; i >= 0; i--) if (writes[i].buffer === buffer) return writes[i].bytes;
            return undefined;
        },
        /** The accumulator as a Float32Array (vec4 per pixel). */
        accum(buffer) { return new Float32Array(buffer.data); },
    };
    return device;
}

// The value a dispatch writes for pixel (x, y) at sample index n: a stable per-pixel radiance plus
// a per-sample jitter. The weight (w) is always 1, so the display's sum / w counts every dispatch.
export function sampleValue(x, y, n) {
    return [0.5 + (x + 1) / (FULL_WIDTH * 4), 0.5 + (y + 1) / (FULL_HEIGHT * 4), 0.5 + (n + 1) / 1e6, 1];
}

function decodeU32(buffer) {
    if (!buffer?.uniform) throw new Error(`uniform buffer ${buffer?.label ?? '?'} was never written`);
    const bytes = buffer.uniform;
    const words = Math.floor(bytes.byteLength / 4);
    return {
        u32: new Uint32Array(bytes.buffer, bytes.byteOffset, words),
        f32: new Float32Array(bytes.buffer, bytes.byteOffset, words),
    };
}

function binding(group, index) {
    const found = group?.entries?.find(e => e.binding === index);
    return found?.resource?.buffer;
}

/** cs_trace per-invocation body (index math + accumulation), field offsets from the Params table. */
export function traceDispatch(device, pipeline, group, nx, ny) {
    const params = binding(group, 2);
    const accum = binding(group, 0);
    const { u32 } = decodeU32(params);
    const width = u32[0], height = u32[1], sampleCount = u32[2], stride = u32[37];
    const sum = new Float32Array(accum.data);
    if (stride !== ACCUM_STRIDE) throw new Error(`cs_trace stride ${stride} ≠ ${ACCUM_STRIDE}`);
    let invoked = 0;
    for (let wy = 0; wy < ny; wy++) {
        for (let wx = 0; wx < nx; wx++) {
            for (let ly = 0; ly < 8; ly++) {
                for (let lx = 0; lx < 8; lx++) {
                    const gx = wx * 8 + lx, gy = wy * 8 + ly;
                    if (!(gx < width && gy < height)) continue;
                    const idx = gy * stride + gx;
                    if (idx >= sum.length / 4) throw new Error(`cs_trace write out of range: index ${idx}`);
                    const c = sampleValue(gx, gy, sampleCount);
                    const o = 4 * idx;
                    const base = sampleCount > 0 ? [sum[o], sum[o + 1], sum[o + 2], sum[o + 3]] : [0, 0, 0, 0];
                    sum[o] = base[0] + c[0];
                    sum[o + 1] = base[1] + c[1];
                    sum[o + 2] = base[2] + c[2];
                    sum[o + 3] = base[3] + c[3];
                    invoked++;
                }
            }
        }
    }
    return invoked;
}

/** fs_main body (nearest-pixel upscale, fixed stride, average = sum / w). Returns RGBA floats. */
export function displayDraw(device, group) {
    const accum = binding(group, 0);
    const display = binding(group, 1);
    const { u32 } = decodeU32(display);
    const renderWidth = u32[0], renderHeight = u32[1], canvasWidth = u32[2], canvasHeight = u32[3];
    const stride = u32[6];
    const sum = new Float32Array(accum.data);
    if (stride !== ACCUM_STRIDE) throw new Error(`fs_main stride ${stride} ≠ ${ACCUM_STRIDE}`);
    if (renderWidth > canvasWidth || renderHeight > canvasHeight) throw new Error('render larger than the canvas');
    const out = new Float32Array(canvasWidth * canvasHeight * 4);
    for (let fy = 0; fy < canvasHeight; fy++) {
        for (let fx = 0; fx < canvasWidth; fx++) {
            // frag.position.xy is the pixel centre (fx + 0.5, fy + 0.5); the vec2<u32> cast truncates
            const px = Math.min(Math.floor((fx + 0.5) * renderWidth / canvasWidth), renderWidth - 1);
            const py = Math.min(Math.floor((fy + 0.5) * renderHeight / canvasHeight), renderHeight - 1);
            const idx = py * stride + px;
            if (idx >= sum.length / 4) throw new Error(`fs_main read out of range: index ${idx}`);
            const w = sum[4 * idx + 3];
            const o = 4 * (fy * canvasWidth + fx);
            out[o] = w > 0 ? sum[4 * idx] / w : 0;
            out[o + 1] = w > 0 ? sum[4 * idx + 1] / w : 0;
            out[o + 2] = w > 0 ? sum[4 * idx + 2] / w : 0;
            out[o + 3] = 1;
        }
    }
    return out;
}

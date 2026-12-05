/**
 * Race-safe wallpaper chain and backend-fallback regression tests.
 *
 * Browser APIs (Image decode, canvas contexts, WebGPU/WebGL2, rAF,
 * ResizeObserver) are mocked with controllable deferred decodes and loss
 * events. These tests exercise the renderer's state machine and upload path;
 * they do not claim pixel/GPU fidelity.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { Settings } from "../packages/core/index.js";
import { DesktopRenderer, filterPixels } from "../packages/renderer/index.js";

const DEFAULT_WALLPAPER = "/assets/wallpaper.jpg";
const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

/* ---------------------------------- mocks --------------------------------- */

class MockImageData {
  constructor(data, width, height) {
    this.data = data;
    this.width = width;
    this.height = height;
  }
}

function makeMemoryStorage(seed = {}) {
  const map = new Map(Object.entries(seed));
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
  };
}

function makeRecording2D() {
  const calls = [];
  const target = {
    calls,
    drawImage: (...args) => calls.push({ name: "drawImage", args }),
    clearRect: (...args) => calls.push({ name: "clearRect", args }),
  };
  return new Proxy(target, {
    get(t, key) {
      if (key in t) return t[key];
      return (...args) => calls.push({ name: String(key), args });
    },
    set(t, key, value) {
      t[key] = value;
      return true;
    },
  });
}

class MockGL {
  constructor(harness, canvas) {
    this.h = harness;
    this.canvas = canvas;
    this.texImages = [];
    this.bindings = [];
    this.deletedTextures = [];
    this.deletedPrograms = [];
    this.uniformCalls = [];
    this.viewports = [];
    this.draws = 0;
    this.currentProgram = null;
    this.VERTEX_SHADER = 1;
    this.FRAGMENT_SHADER = 2;
    this.COMPILE_STATUS = 3;
    this.LINK_STATUS = 4;
    this.TEXTURE_2D = 5;
    this.RGBA = 6;
    this.UNSIGNED_BYTE = 7;
    this.TEXTURE_MIN_FILTER = 8;
    this.TEXTURE_MAG_FILTER = 9;
    this.LINEAR = 10;
    this.TEXTURE_WRAP_S = 11;
    this.TEXTURE_WRAP_T = 12;
    this.CLAMP_TO_EDGE = 13;
    this.MAX_TEXTURE_SIZE = 14;
    this.TRIANGLES = 15;
  }
  createShader() {
    return { kind: "shader", id: ++this.h._shaderSeq };
  }
  shaderSource() {}
  compileShader() {}
  getShaderParameter() {
    return true;
  }
  getShaderInfoLog() {
    return "";
  }
  createProgram() {
    return { kind: "program", id: ++this.h._programSeq };
  }
  attachShader() {}
  linkProgram() {}
  getProgramParameter() {
    return true;
  }
  getProgramInfoLog() {
    return "";
  }
  deleteShader() {}
  deleteProgram(program) {
    this.deletedPrograms.push(program);
  }
  createTexture() {
    const texture = { kind: "gl-texture", id: ++this.h._textureSeq };
    this.h.glTextures.push(texture);
    return texture;
  }
  deleteTexture(texture) {
    this.deletedTextures.push(texture);
  }
  bindTexture(target, texture) {
    this.bindings.push({ target, texture });
  }
  texParameteri() {}
  texImage2D(...args) {
    this.texImages.push({ args, source: args[args.length - 1] });
  }
  getParameter(parameter) {
    return parameter === this.MAX_TEXTURE_SIZE
      ? this.h.opts.glMaxTextureSize
      : 0;
  }
  getUniformLocation() {
    return { kind: "uniform-location" };
  }
  useProgram(program) {
    this.currentProgram = program;
  }
  viewport(...args) {
    this.viewports.push(args);
  }
  uniform2f(...args) {
    this.uniformCalls.push(args);
  }
  drawArrays() {
    this.draws++;
  }
}

class MockGPUTexture {
  constructor(harness, desc) {
    this.h = harness;
    this.desc = desc;
    this.destroyed = false;
  }
  createView() {
    return { kind: "gpu-texture-view", texture: this };
  }
  destroy() {
    this.destroyed = true;
    this.h.gpuDestroyedTextures.push(this);
  }
}

class MockGPUBuffer {
  constructor(harness, desc) {
    this.h = harness;
    this.desc = desc;
    this.destroyed = false;
  }
  destroy() {
    this.destroyed = true;
    this.h.gpuDestroyedBuffers.push(this);
  }
  mapAsync() {
    return Promise.resolve();
  }
  getMappedRange() {
    return new ArrayBuffer(this.desc.size);
  }
  unmap() {}
}

function makeGPUPass(harness, kind) {
  return {
    kind,
    pipeline: null,
    bindings: [],
    setPipeline(pipeline) {
      this.pipeline = pipeline;
    },
    setBindGroup(index, group) {
      this.bindings.push({ index, group });
    },
    draw(...args) {
      harness.drawCalls.push({ kind: "render", args });
    },
    dispatchWorkgroups(...args) {
      harness.dispatchCalls.push(args);
    },
    end() {
      harness.endedPasses.push(this);
    },
  };
}

function mountHarness(options = {}) {
  const opts = {
    gpu: true,
    gl: true,
    autoDecode: true,
    manualDecode: false,
    failUrls: [],
    deferAdapter: false,
    glMaxTextureSize: 4096,
    renderer: "auto",
    ...options,
  };
  if (opts.manualDecode) opts.autoDecode = false;

  const savedDescriptors = new Map();
  const save = (key, value) => {
    if (!savedDescriptors.has(key))
      savedDescriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      enumerable: true,
      value,
    });
  };

  const h = {
    opts,
    images: [],
    canvases: [],
    glContexts: [],
    glTextures: [],
    twoDContexts: [],
    roInstances: [],
    gpuTextures: [],
    gpuDestroyedTextures: [],
    gpuBuffers: [],
    gpuDestroyedBuffers: [],
    gpuBindGroups: [],
    externalCopies: [],
    writeBufferCalls: [],
    submitCalls: [],
    passes: [],
    endedPasses: [],
    drawCalls: [],
    dispatchCalls: [],
    copyCalls: [],
    configures: [],
    requestAdapterCalls: 0,
    requestDeviceCalls: 0,
    lostPrevented: 0,
    _shaderSeq: 0,
    _programSeq: 0,
    _textureSeq: 0,
    frameQueue: [],
    rafSeq: 0,
  };

  class MockImage {
    constructor() {
      this.naturalWidth = 1920;
      this.naturalHeight = 1200;
      this.width = 1920;
      this.height = 1200;
      this._src = "";
      h.images.push(this);
    }
    set src(value) {
      this._src = value;
      const fails = opts.failUrls.includes(value);
      if (opts.manualDecode) {
        let resolve, reject;
        this._pending = new Promise((res, rej) => {
          resolve = res;
          reject = rej;
        });
        this._resolve = resolve;
        this._reject = reject;
      } else if (fails) {
        this._pending = Promise.reject(new Error(`decode failed: ${value}`));
      } else {
        this._pending = Promise.resolve();
      }
    }
    get src() {
      return this._src;
    }
    decode() {
      return this._pending;
    }
    resolveDecode() {
      this._resolve?.();
    }
    rejectDecode(error) {
      this._reject?.(error ?? new Error(`decode failed: ${this._src}`));
    }
  }
  save("Image", MockImage);

  class MockResizeObserver {
    constructor(callback) {
      this.callback = callback;
      this.disconnected = false;
      h.roInstances.push(this);
    }
    observe(target) {
      this.target = target;
    }
    unobserve() {}
    disconnect() {
      this.disconnected = true;
    }
  }
  save("ResizeObserver", MockResizeObserver);

  save("requestAnimationFrame", (callback) => {
    const id = ++h.rafSeq;
    h.frameQueue.push({ id, callback });
    return id;
  });
  save("cancelAnimationFrame", (id) => {
    const index = h.frameQueue.findIndex((frame) => frame.id === id);
    if (index >= 0) h.frameQueue.splice(index, 1);
  });

  save("devicePixelRatio", 1);
  save("ImageData", MockImageData);
  save("GPUBufferUsage", {
    UNIFORM: 1,
    STORAGE: 2,
    COPY_DST: 4,
    COPY_SRC: 8,
    MAP_READ: 16,
  });
  save("GPUTextureUsage", {
    TEXTURE_BINDING: 1,
    COPY_DST: 2,
    RENDER_ATTACHMENT: 4,
  });
  save("GPUMapMode", { READ: 1 });

  class MockCanvas {
    constructor() {
      this.className = "";
      this.ariaHidden = null;
      this.style = {};
      this.width = 300;
      this.height = 150;
      this.parent = null;
      this.removed = false;
      this.listeners = new Map();
      this.contextCache = new Map();
      h.canvases.push(this);
    }
    setAttribute(name, value) {
      if (name === "aria-hidden") this.ariaHidden = value;
    }
    remove() {
      this.removed = true;
      if (this.parent) {
        const index = this.parent.children.indexOf(this);
        if (index >= 0) this.parent.children.splice(index, 1);
      }
    }
    addEventListener(type, fn, options) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push({ fn, options });
    }
    dispatch(type, event) {
      for (const entry of this.listeners.get(type) ?? []) entry.fn(event);
    }
    getContext(type, attributes) {
      if (this.contextCache.has(type)) return this.contextCache.get(type);
      const context = h.createContext(type, this, attributes);
      this.contextCache.set(type, context);
      return context;
    }
  }

  const host = {
    clientWidth: 1366,
    clientHeight: 768,
    children: [],
    dataset: {},
    prepend(child) {
      child.parent = this;
      this.children.unshift(child);
    },
    append(child) {
      child.parent = this;
      this.children.push(child);
    },
  };
  h.host = host;

  h.gpuContext = {
    configure(descriptor) {
      h.configures.push(descriptor);
    },
    getCurrentTexture() {
      return { createView: () => ({ kind: "current-texture-view" }) };
    },
  };

  h.createContext = (type, canvas) => {
    if (type === "webgpu") {
      h.gpuCanvas = canvas;
      return h.gpuContext;
    }
    if (type === "webgl2") {
      if (!opts.gl) return null;
      const gl = new MockGL(h, canvas);
      h.glContexts.push(gl);
      return gl;
    }
    if (type === "2d") {
      const ctx = makeRecording2D();
      h.twoDContexts.push(ctx);
      return ctx;
    }
    return null;
  };

  if (opts.gpu) {
    const device = {
      kind: "gpu-device",
      limits: {
        maxTextureDimension2D: 8192,
        maxStorageBufferBindingSize: 1 << 30,
        maxBufferSize: 1 << 30,
        maxComputeWorkgroupsPerDimension: 65535,
      },
      destroyed: false,
      destroyCalls: 0,
      destroy() {
        this.destroyed = true;
        this.destroyCalls++;
      },
      pushErrorScope() {},
      popErrorScope: async () => null,
      createShaderModule: () => ({ kind: "shader-module" }),
      createRenderPipelineAsync: async () => ({
        getBindGroupLayout: () => ({ kind: "bind-group-layout" }),
      }),
      createComputePipelineAsync: async () => ({
        getBindGroupLayout: () => ({ kind: "bind-group-layout" }),
      }),
      createBuffer: (descriptor) => {
        const buffer = new MockGPUBuffer(h, descriptor);
        h.gpuBuffers.push(buffer);
        return buffer;
      },
      createSampler: (descriptor) => ({ kind: "sampler", descriptor }),
      createTexture: (descriptor) => {
        const texture = new MockGPUTexture(h, descriptor);
        h.gpuTextures.push(texture);
        return texture;
      },
      createBindGroup: (descriptor) => {
        const group = { kind: "bind-group", descriptor };
        h.gpuBindGroups.push(group);
        return group;
      },
      createCommandEncoder() {
        return {
          beginRenderPass: () => {
            const pass = makeGPUPass(h, "render");
            h.passes.push(pass);
            return pass;
          },
          beginComputePass: () => {
            const pass = makeGPUPass(h, "compute");
            h.passes.push(pass);
            return pass;
          },
          copyBufferToBuffer: (...args) => h.copyCalls.push(args),
          finish: () => ({ kind: "command-buffer" }),
        };
      },
      queue: {
        writeBuffer: (...args) => h.writeBufferCalls.push(args),
        copyExternalImageToTexture: (source, destination, size) =>
          h.externalCopies.push({
            source: source.source,
            texture: destination.texture,
            size,
          }),
        submit: (commands) => h.submitCalls.push(commands),
      },
    };
    h.device = device;
    device.lost = new Promise((resolve) => {
      h.resolveLost = resolve;
    });
    h.loseDevice = (info) =>
      h.resolveLost(info ?? { reason: "unknown", message: "device lost" });

    const adapter = {
      requestDevice: async () => {
        h.requestDeviceCalls++;
        if (opts.deviceThrows) throw new Error("requestDevice failed");
        return device;
      },
    };
    h.adapter = adapter;
    const gpu = {
      getPreferredCanvasFormat: () => "bgra8unorm",
      requestAdapter: () => {
        h.requestAdapterCalls++;
        if (opts.deferAdapter) {
          return new Promise((resolve) => {
            h.resolveAdapter = () => resolve(adapter);
          });
        }
        return Promise.resolve(opts.adapterMissing ? null : adapter);
      },
    };
    h.gpu = gpu;
    save("navigator", { gpu });
  } else {
    save("navigator", {});
  }

  save("document", {
    createElement(tag) {
      if (tag === "canvas") return new MockCanvas();
      return {
        tag,
        style: {},
        setAttribute() {},
        appendChild() {},
        remove() {},
      };
    },
  });

  h.flushFrames = () => {
    let guard = 0;
    while (h.frameQueue.length > 0 && guard++ < 200) {
      const frame = h.frameQueue.shift();
      frame.callback(0);
    }
  };

  h.createSettings = (seed = {}) => {
    const storage = makeMemoryStorage({
      "vista.settings.v1": JSON.stringify({ renderer: opts.renderer, ...seed }),
    });
    return new Settings(storage);
  };

  h.restore = () => {
    for (const [key, descriptor] of savedDescriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  };

  return h;
}

async function createRenderer(h, settings, Host = h.host) {
  const renderer = new DesktopRenderer(Host, settings);
  return renderer;
}

/* ------------------------------ filter parity ------------------------------ */

// JS port of FILTER_SHADER's exact unsigned integer arithmetic.
function shaderReference(bytes, mode) {
  const out = new Uint8ClampedArray(bytes);
  for (let i = 0; i < out.length; i += 4) {
    const r = bytes[i];
    const g = bytes[i + 1];
    const b = bytes[i + 2];
    const a = bytes[i + 3];
    const lum = 299 * r + 587 * g + 114 * b;
    let q;
    if (mode === 0) q = [255 - r, 255 - g, 255 - b];
    else if (mode === 1) {
      const v = Math.floor((lum + 500) / 1000);
      q = [v, v, v];
    } else if (mode === 2) {
      q = [
        Math.min(255, Math.floor((393 * r + 769 * g + 189 * b + 500) / 1000)),
        Math.min(255, Math.floor((349 * r + 686 * g + 168 * b + 500) / 1000)),
        Math.min(255, Math.floor((272 * r + 534 * g + 131 * b + 500) / 1000)),
      ];
    } else {
      const v = lum > 127000 ? 255 : 0;
      q = [v, v, v];
    }
    out[i] = q[0];
    out[i + 1] = q[1];
    out[i + 2] = q[2];
    out[i + 3] = a;
  }
  return out;
}

test("filterPixels is byte-identical to the compute shader arithmetic for all modes", () => {
  const channelValues = [0, 1, 2, 126, 127, 128, 253, 254, 255];
  const pixels = [];
  for (const r of channelValues)
    for (const g of channelValues)
      for (const b of channelValues) pixels.push([r, g, b, 255]);
  // Rounding-threshold targets for the luminance and sepia coefficients.
  for (const [r, g, b] of [
    [0, 0, 0],
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
    [127, 127, 127],
    [128, 128, 128],
    [255, 255, 255],
    [255, 0, 0],
    [0, 255, 0],
    [0, 0, 255],
  ])
    pixels.push([r, g, b, (r * 7 + g * 13 + b * 17) % 256]);
  let seed = 0x5eed1234;
  const random = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let n = 0; n < 4000; n++)
    pixels.push([
      Math.floor(random() * 256),
      Math.floor(random() * 256),
      Math.floor(random() * 256),
      Math.floor(random() * 256),
    ]);
  const bytes = new Uint8ClampedArray(pixels.length * 4);
  pixels.forEach(([r, g, b, a], i) => {
    bytes[i * 4] = r;
    bytes[i * 4 + 1] = g;
    bytes[i * 4 + 2] = b;
    bytes[i * 4 + 3] = a;
  });
  for (const mode of [0, 1, 2, 3]) {
    const actual = filterPixels(bytes, mode);
    const expected = shaderReference(bytes, mode);
    assert.deepEqual(
      [...actual],
      [...expected],
      `mode ${mode} matches WGSL integer math`,
    );
    // Input must not be mutated and alpha is preserved.
    assert.equal(bytes[3], pixels[0][3]);
  }
});

test("renderer.filter uses the CPU filterPixels result when no GPU device is active", async () => {
  const h = mountHarness({ gpu: false, renderer: "canvas2d" });
  try {
    const settings = h.createSettings();
    const r = await createRenderer(h, settings);
    await r.init();
    h.flushFrames();
    assert.equal(r.backend, "Canvas 2D");
    const bytes = new Uint8ClampedArray([
      100, 150, 200, 77, 255, 255, 255, 0, 12, 34, 56, 200,
    ]);
    const result = await r.filter(new MockImageData(bytes, 3, 1), 2);
    assert.deepEqual([...result.data], [...filterPixels(bytes, 2)]);
    assert.equal(result.width, 3);
    assert.equal(result.height, 1);
    r.dispose();
  } finally {
    h.restore();
  }
});

/* ------------------------- settings-driven reload -------------------------- */

test("wallpaper setting changes reload the image through the renderer subscription and redraw", async () => {
  const h = mountHarness({
    gpu: false,
    renderer: "canvas2d",
    failUrls: ["/assets/missing.jpg"],
  });
  try {
    const settings = h.createSettings();
    const r = await createRenderer(h, settings);
    const ready = [];
    r.on("ready", (backend) => ready.push(backend));
    await r.init();
    h.flushFrames();
    assert.deepEqual(ready, ["Canvas 2D"]);
    assert.equal(r.image.src, DEFAULT_WALLPAPER);
    const firstCtx = h.twoDContexts.at(-1);
    assert.ok(
      firstCtx.calls.some((c) => c.name === "drawImage" && c.args[0] === r.image),
      "initial wallpaper is drawn on Canvas 2D",
    );

    settings.set("wallpaper", "/assets/lake.jpg");
    await tick(10);
    h.flushFrames();
    assert.equal(r.image.src, "/assets/lake.jpg");
    const latestCtx = h.twoDContexts.at(-1);
    assert.ok(
      latestCtx.calls.some((c) => c.name === "drawImage" && c.args[0] === r.image),
      "new wallpaper is drawn after the setting change",
    );

    // A decode failure for a custom URL keeps the bundled wallpaper fallback.
    settings.set("wallpaper", "/assets/missing.jpg");
    await tick(10);
    assert.equal(r.image.src, DEFAULT_WALLPAPER);
    r.dispose();
  } finally {
    h.restore();
  }
});

/* ----------------------------- switch race -------------------------------- */

test("rapid wallpaper switches commit only the newest request, even when decodes resolve out of order", async () => {
  const h = mountHarness({
    gpu: true,
    gl: true,
    manualDecode: true,
    renderer: "webgpu",
  });
  try {
    const settings = h.createSettings({ renderer: "webgpu" });
    const r = await createRenderer(h, settings);
    const initPromise = r.init();
    // The initial request is parked on its deferred decode.
    const initial = h.images[0];
    assert.equal(initial.src, DEFAULT_WALLPAPER);
    initial.resolveDecode();
    await initPromise;
    h.flushFrames();
    assert.equal(r.backend, "WebGPU");
    assert.equal(h.externalCopies.length, 1);
    assert.equal(h.externalCopies[0].source, initial);
    const initialTexture = h.gpuTextures[0];

    // Two switches while loads are in flight; the older decode resolves first.
    const older = r.loadImage("/a.jpg");
    const newer = r.loadImage("/b.jpg");
    const imageA = h.images.at(-2);
    const imageB = h.images.at(-1);
    assert.equal(imageA.src, "/a.jpg");
    assert.equal(imageB.src, "/b.jpg");
    assert.equal(r.version, 3);

    imageA.resolveDecode();
    assert.equal(await older, false, "superseded request does not commit");
    assert.equal(r.image, initial, "older request must not overwrite the current image");
    assert.equal(h.externalCopies.length, 1, "stale request never uploads");

    imageB.resolveDecode();
    assert.equal(await newer, true, "newest request commits");
    assert.equal(r.image, imageB);
    assert.equal(h.externalCopies.length, 2);
    assert.equal(h.externalCopies.at(-1).source, imageB);
    const textureB = h.gpuTextures.at(-1);
    assert.equal(h.externalCopies.at(-1).texture, textureB);
    assert.equal(initialTexture.destroyed, true, "previous GPU texture is released");
    assert.equal(textureB.destroyed, false);
    assert.equal(h.gpuBindGroups.at(-1).descriptor.entries[0].resource.texture, textureB);

    // Out-of-order resolution in the other direction: newest resolves first,
    // then the stale older request must still be dropped.
    const c = r.loadImage("/c.jpg");
    const d = r.loadImage("/d.jpg");
    const imageC = h.images.at(-2);
    const imageD = h.images.at(-1);
    imageD.resolveDecode();
    assert.equal(await d, true);
    assert.equal(r.image, imageD);
    imageC.resolveDecode();
    assert.equal(await c, false);
    assert.equal(r.image, imageD, "late older decode cannot overwrite newest");
    assert.equal(h.externalCopies.at(-1).source, imageD);
    h.flushFrames();
    assert.ok(h.drawCalls.length >= 1, "committed image is drawn");
    r.dispose();
  } finally {
    h.restore();
  }
});

test("settings-driven switches are serialized by the same token as direct loadImage calls", async () => {
  const h = mountHarness({
    gpu: true,
    manualDecode: true,
    renderer: "webgpu",
  });
  try {
    const settings = h.createSettings({ renderer: "webgpu" });
    const r = await createRenderer(h, settings);
    const initPromise = r.init();
    h.images[0].resolveDecode();
    await initPromise;

    // A settings write starts a request; a second settings write supersedes it.
    settings.set("wallpaper", "/setting-a.jpg");
    settings.set("wallpaper", "/setting-b.jpg");
    const imageA = h.images.at(-2);
    const imageB = h.images.at(-1);
    assert.equal(imageA.src, "/setting-a.jpg");
    assert.equal(imageB.src, "/setting-b.jpg");
    imageA.resolveDecode();
    await tick(5);
    assert.equal(r.image, h.images[0], "stale settings request does not commit");
    imageB.resolveDecode();
    await tick(5);
    assert.equal(r.image, imageB);
    assert.equal(h.externalCopies.at(-1).source, imageB);
    r.dispose();
  } finally {
    h.restore();
  }
});

/* ------------------------------ fallback ----------------------------------- */

test("WebGPU device loss re-uploads the current image on WebGL2; GL context loss then redraws on Canvas 2D", async () => {
  const h = mountHarness({ gpu: true, gl: true, autoDecode: true });
  try {
    const settings = h.createSettings({ renderer: "auto" });
    const r = await createRenderer(h, settings);
    const ready = [];
    const diagnostics = [];
    r.on("ready", (backend) => ready.push(backend));
    r.on("diagnostic", (message) => diagnostics.push(message));
    await r.init();
    h.flushFrames();
    assert.equal(r.backend, "WebGPU");
    assert.deepEqual(ready, ["WebGPU"]);
    const initialImage = h.images[0];
    assert.equal(h.externalCopies[0].source, initialImage);
    const gpuCanvas = h.gpuCanvas;

    // Switch wallpaper while healthy on WebGPU: new texture/bind group upload.
    settings.set("wallpaper", "/assets/lake.jpg");
    await tick(10);
    h.flushFrames();
    const lakeImage = r.image;
    assert.equal(lakeImage.src, "/assets/lake.jpg");
    assert.equal(h.externalCopies.at(-1).source, lakeImage);

    // Simulate WebGPU device loss.
    h.loseDevice({ reason: "unknown", message: "device lost" });
    await tick(10);
    h.flushFrames();

    assert.equal(r.backend, "WebGL2", "device loss falls back to WebGL2 first");
    assert.ok(ready.includes("WebGL2"), "ready is emitted for the new backend");
    assert.equal(r.device, null, "lost device is released from the renderer");
    assert.equal(h.device.destroyCalls, 1);
    assert.ok(h.gpuTextures.at(-1).destroyed, "dead GPU texture is destroyed");
    assert.notEqual(r.canvas, gpuCanvas, "fallback installs a fresh canvas");
    assert.equal(gpuCanvas.removed, true, "old WebGPU canvas is removed");
    assert.equal(h.glContexts.length, 1);
    const gl = h.glContexts[0];
    assert.equal(gl.texImages.length, 1, "current image uploaded exactly once on GL");
    assert.equal(gl.texImages[0].source, lakeImage, "GL re-uploads the CURRENT image");
    assert.ok(
      gl.bindings.some((binding) => binding.texture === r.glTexture),
      "GL draws bind the new texture",
    );
    h.flushFrames();
    assert.ok(gl.draws >= 1, "GL frame is drawn after recovery");

    // A further switch on the fallback backend re-uploads through the GL path.
    settings.set("wallpaper", "/assets/forest.jpg");
    await tick(10);
    const forestImage = r.image;
    assert.equal(forestImage.src, "/assets/forest.jpg");
    assert.equal(gl.texImages.length, 2);
    assert.equal(gl.texImages.at(-1).source, forestImage);

    // Simulate WebGL2 context loss on the active GL canvas.
    const glCanvas = r.canvas;
    glCanvas.dispatch("webglcontextlost", {
      preventDefault() {
        h.lostPrevented++;
      },
    });
    await tick(10);
    h.flushFrames();

    assert.equal(h.lostPrevented, 1, "context-loss event is cancelable");
    assert.equal(r.backend, "Canvas 2D", "GL loss falls back to Canvas 2D");
    assert.ok(ready.at(-1) === "Canvas 2D");
    assert.equal(gl.deletedPrograms.length, 1, "old GL program is deleted");
    assert.equal(gl.deletedTextures.length, 1, "old GL texture is deleted");
    assert.notEqual(r.canvas, glCanvas, "2D fallback installs another fresh canvas");
    assert.equal(glCanvas.removed, true);
    const ctx2d = h.twoDContexts.at(-1);
    assert.ok(
      ctx2d.calls.some((c) => c.name === "drawImage" && c.args[0] === forestImage),
      "Canvas 2D redraws the retained current image",
    );
    assert.deepEqual(diagnostics, [], "recovery chain emits no diagnostics");
    r.dispose();
  } finally {
    h.restore();
  }
});

test("WebGPU initialization failure falls back to WebGL2 and uploads the loaded image", async () => {
  const h = mountHarness({ gpu: true, gl: true, autoDecode: true, deviceThrows: true });
  try {
    const settings = h.createSettings({ renderer: "auto" });
    const r = await createRenderer(h, settings);
    const diagnostics = [];
    r.on("diagnostic", (message) => diagnostics.push(message));
    await r.init();
    h.flushFrames();
    assert.equal(r.backend, "WebGL2");
    assert.ok(diagnostics.some((m) => m.includes("requestDevice failed")));
    assert.equal(h.glContexts.length, 1);
    const gl = h.glContexts[0];
    assert.equal(gl.texImages.length, 1);
    assert.equal(gl.texImages[0].source, r.image);
    assert.equal(r.image.src, DEFAULT_WALLPAPER);
    r.dispose();
  } finally {
    h.restore();
  }
});

test("forced Canvas 2D backend draws the image without touching GPU resources", async () => {
  const h = mountHarness({ gpu: true, gl: true, autoDecode: true });
  try {
    const settings = h.createSettings({ renderer: "canvas2d" });
    const r = await createRenderer(h, settings);
    await r.init();
    h.flushFrames();
    assert.equal(r.backend, "Canvas 2D");
    assert.equal(h.requestAdapterCalls, 0, "canvas2d preference skips WebGPU");
    assert.equal(h.glContexts.length, 0);
    const ctx = h.twoDContexts.at(-1);
    assert.ok(ctx.calls.some((c) => c.name === "drawImage" && c.args[0] === r.image));
    r.dispose();
  } finally {
    h.restore();
  }
});

/* -------------------------------- dispose ---------------------------------- */

test("dispose stops pending commits, uploads, frames and ready events", async () => {
  const h = mountHarness({ gpu: true, gl: true, manualDecode: true });
  try {
    const settings = h.createSettings({ renderer: "webgpu" });
    const r = await createRenderer(h, settings);
    const ready = [];
    r.on("ready", (backend) => ready.push(backend));
    const initPromise = r.init();
    h.images[0].resolveDecode();
    await initPromise;
    h.flushFrames();
    assert.deepEqual(ready, ["WebGPU"]);
    assert.equal(h.externalCopies.length, 1);
    const drawCountBeforeDispose = h.drawCalls.length;
    const copiesBeforeDispose = h.externalCopies.length;
    const observer = h.roInstances.at(-1);

    // A load is parked in decode when dispose happens.
    const pending = r.loadImage("/pending.jpg");
    const pendingImage = h.images.at(-1);
    assert.equal(pendingImage.src, "/pending.jpg");

    r.dispose();
    assert.equal(r.destroyed, true);
    assert.equal(observer.disconnected, true);
    assert.equal(r.canvas, null);
    assert.equal(h.canvases.at(-1).removed, true);
    assert.equal(h.device.destroyCalls, 1);
    assert.ok(h.gpuDestroyedTextures.length >= 1);
    assert.ok(h.gpuDestroyedBuffers.length >= 1);
    assert.doesNotThrow(() => r.dispose(), "dispose is idempotent");

    // The settings subscription owned by the renderer is aborted.
    settings.set("wallpaper", "/after-dispose.jpg");
    assert.equal(h.images.length, 2, "no image is created after dispose");

    // The parked request resolves late but must not commit or upload.
    pendingImage.resolveDecode();
    assert.equal(await pending, false);
    assert.equal(h.externalCopies.length, copiesBeforeDispose);

    // Queued/late frames and device-loss notifications must not draw or emit.
    h.flushFrames();
    assert.equal(h.drawCalls.length, drawCountBeforeDispose);
    h.loseDevice({ reason: "destroyed" });
    await tick(10);
    assert.deepEqual(ready, ["WebGPU"], "no ready event after dispose");
    assert.equal(h.glContexts.length, 0, "loss after dispose does not fall back");
  } finally {
    h.restore();
  }
});

test("dispose while initialization is awaiting the GPU adapter emits no ready and creates no canvas", async () => {
  const h = mountHarness({
    gpu: true,
    manualDecode: true,
    deferAdapter: true,
    renderer: "webgpu",
  });
  try {
    const settings = h.createSettings({ renderer: "webgpu" });
    const r = await createRenderer(h, settings);
    const ready = [];
    r.on("ready", (backend) => ready.push(backend));
    const initPromise = r.init();
    // Let the initial decode commit and init reach the deferred adapter call.
    h.images[0].resolveDecode();
    await tick(5);
    assert.equal(h.requestAdapterCalls, 1);
    assert.equal(typeof h.resolveAdapter, "function");
    // Dispose while the adapter request is still pending.
    r.dispose();
    h.resolveAdapter();
    await initPromise;
    assert.deepEqual(ready, []);
    assert.equal(h.requestDeviceCalls, 0, "disposed init never requests a device");
    assert.equal(h.canvases.length, 0);
    assert.equal(h.glContexts.length, 0);
  } finally {
    h.restore();
  }
});

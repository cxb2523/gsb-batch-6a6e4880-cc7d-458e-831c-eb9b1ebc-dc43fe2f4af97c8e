import assert from "node:assert/strict";
import { test } from "node:test";
import type { PageRef } from "../src/model.ts";
import type { SheetFrame, SheetRenderer } from "../src/sheet.ts";
import { webglFold } from "../src/webgl.ts";

/* ------------------------------------------------------- mock WebGL world */

interface MockTexture {
  id: number;
}

interface MockProgram {
  id: number;
}

interface MockShader {
  id: number;
}

interface MockBuffer {
  id: number;
}

interface MockGL {
  // Observed state the tests assert on.
  textures: MockTexture[];
  deletedTextures: MockTexture[];
  texImageCalls: number;
  programs: MockProgram[];
  shaders: MockShader[];
  drawCalls: number;
  uniforms: Record<string, number | number[]>;
  bound: Record<number, MockTexture | null>;
  activeUnit: number;
  loseCalls: number;
  lost: boolean;

  // Constants used by CurlSheet.
  VERTEX_SHADER: number;
  FRAGMENT_SHADER: number;
  COMPILE_STATUS: number;
  LINK_STATUS: number;
  ARRAY_BUFFER: number;
  ELEMENT_ARRAY_BUFFER: number;
  STATIC_DRAW: number;
  TEXTURE_2D: number;
  TEXTURE0: number;
  RGBA: number;
  UNSIGNED_BYTE: number;
  UNSIGNED_SHORT: number;
  UNSIGNED_INT: number;
  TRIANGLES: number;
  LINEAR: number;
  TEXTURE_MIN_FILTER: number;
  TEXTURE_MAG_FILTER: number;
  CLAMP_TO_EDGE: number;
  TEXTURE_WRAP_S: number;
  TEXTURE_WRAP_T: number;
  UNPACK_PREMULTIPLY_ALPHA_WEBGL: number;
  DEPTH_TEST: number;
  LEQUAL: number;
  COLOR_BUFFER_BIT: number;
  DEPTH_BUFFER_BIT: number;
  FLOAT: number;

  createShader(): MockShader;
  shaderSource(): void;
  compileShader(): void;
  getShaderParameter(): boolean;
  getShaderInfoLog(): string;
  createProgram(): MockProgram;
  attachShader(): void;
  linkProgram(): void;
  getProgramParameter(): boolean;
  getProgramInfoLog(): string;
  getUniformLocation(program: MockProgram, name: string): WebGLUniformLocation | null;
  createBuffer(): MockBuffer;
  bindBuffer(): void;
  bufferData(): void;
  getExtension(name: string): unknown;
  pixelStorei(): void;
  enable(): void;
  depthFunc(): void;
  createTexture(): MockTexture;
  activeTexture(unit: number): void;
  bindTexture(target: number, texture: MockTexture | null): void;
  texImage2D(): void;
  texParameteri(): void;
  deleteTexture(texture: MockTexture): void;
  viewport(): void;
  clearColor(): void;
  clear(): void;
  useProgram(): void;
  uniform1f(location: WebGLUniformLocation | null, value: number): void;
  uniform1i(location: WebGLUniformLocation | null, value: number): void;
  uniform2f(location: WebGLUniformLocation | null, x: number, y: number): void;
  uniform3f(location: WebGLUniformLocation | null, x: number, y: number, z: number): void;
  uniform4f(location: WebGLUniformLocation | null, x: number, y: number, z: number, w: number): void;
  getAttribLocation(): number;
  enableVertexAttribArray(): void;
  vertexAttribPointer(): void;
  drawElements(): void;
}

function makeGL(): MockGL {
  let nextId = 1;
  const id = <T extends { id: number }>(): T => ({ id: nextId++ }) as T;
  const gl: MockGL = {
    textures: [],
    deletedTextures: [],
    texImageCalls: 0,
    programs: [],
    shaders: [],
    drawCalls: 0,
    uniforms: {},
    bound: {},
    activeUnit: 0,
    loseCalls: 0,
    lost: false,

    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    COMPILE_STATUS: 0x8b81,
    LINK_STATUS: 0x8b82,
    ARRAY_BUFFER: 0x8892,
    ELEMENT_ARRAY_BUFFER: 0x8893,
    STATIC_DRAW: 0x88e4,
    TEXTURE_2D: 0xde1,
    TEXTURE0: 0x84c0,
    RGBA: 0x1908,
    UNSIGNED_BYTE: 0x1401,
    UNSIGNED_SHORT: 0x1403,
    UNSIGNED_INT: 0x1405,
    TRIANGLES: 0x4,
    LINEAR: 0x2601,
    TEXTURE_MIN_FILTER: 0x2801,
    TEXTURE_MAG_FILTER: 0x2800,
    CLAMP_TO_EDGE: 0x812f,
    TEXTURE_WRAP_S: 0x2802,
    TEXTURE_WRAP_T: 0x2803,
    UNPACK_PREMULTIPLY_ALPHA_WEBGL: 0x9241,
    DEPTH_TEST: 0x0b71,
    LEQUAL: 0x0203,
    COLOR_BUFFER_BIT: 0x4000,
    DEPTH_BUFFER_BIT: 0x0100,
    FLOAT: 0x1406,

    createShader() {
      const shader = id<MockShader>();
      this.shaders.push(shader);
      return shader;
    },
    shaderSource() {},
    compileShader() {},
    getShaderParameter() {
      return true;
    },
    getShaderInfoLog() {
      return "";
    },
    createProgram() {
      const program = id<MockProgram>();
      this.programs.push(program);
      return program;
    },
    attachShader() {},
    linkProgram() {},
    getProgramParameter() {
      return true;
    },
    getProgramInfoLog() {
      return "";
    },
    getUniformLocation(_program, name) {
      return { name } as unknown as WebGLUniformLocation;
    },
    createBuffer() {
      return id<MockBuffer>();
    },
    bindBuffer() {},
    bufferData() {},
    getExtension(name) {
      if (name === "WEBGL_lose_context") {
        return {
          loseContext: () => {
            this.loseCalls += 1;
            this.lost = true;
          },
        };
      }
      return {};
    },
    pixelStorei() {},
    enable() {},
    depthFunc() {},
    createTexture() {
      const texture = id<MockTexture>();
      this.textures.push(texture);
      return texture;
    },
    activeTexture(unit) {
      this.activeUnit = unit - this.TEXTURE0;
    },
    bindTexture(target, texture) {
      assert.equal(target, this.TEXTURE_2D);
      this.bound[this.activeUnit] = texture;
    },
    texImage2D() {
      this.texImageCalls += 1;
    },
    texParameteri() {},
    deleteTexture(texture) {
      this.deletedTextures.push(texture);
    },
    viewport() {},
    clearColor() {},
    clear() {},
    useProgram() {},
    uniform1f(location, value) {
      if (location) this.uniforms[(location as { name: string }).name] = value;
    },
    uniform1i(location, value) {
      if (location) this.uniforms[(location as { name: string }).name] = value;
    },
    uniform2f(location, x, y) {
      if (location) this.uniforms[(location as { name: string }).name] = [x, y];
    },
    uniform3f(location, x, y, z) {
      if (location) this.uniforms[(location as { name: string }).name] = [x, y, z];
    },
    uniform4f(location, x, y, z, w) {
      if (location) this.uniforms[(location as { name: string }).name] = [x, y, z, w];
    },
    getAttribLocation() {
      return 0;
    },
    enableVertexAttribArray() {},
    vertexAttribPointer() {},
    drawElements() {
      this.drawCalls += 1;
    },
  };
  return gl;
}

type Listener = (event: { preventDefault(): void }) => void;

class MockCanvas {
  width = 300;
  height = 150;
  style: Record<string, string> = {};
  className = "";
  private readonly listeners = new Map<string, Listener>();
  private readonly gl: MockGL;
  constructor(gl: MockGL) {
    this.gl = gl;
  }
  addEventListener(type: string, listener: Listener): void {
    this.listeners.set(type, listener);
  }
  removeEventListener(type: string): void {
    this.listeners.delete(type);
  }
  dispatch(type: string): void {
    this.listeners.get(type)?.({ preventDefault() {} });
  }
  getContext(): MockGL {
    return this.gl;
  }
}

function makeDoc(gl: MockGL): Document {
  const canvas = new MockCanvas(gl);
  const element = (): Record<string, unknown> => {
    const children: unknown[] = [];
    return {
      style: {},
      children,
      append(...nodes: unknown[]) {
        children.push(...nodes);
      },
      setAttribute() {},
      addEventListener() {},
    };
  };
  return {
    createElement(tag: string) {
      if (tag === "canvas") return canvas;
      return element();
    },
    defaultView: null,
  } as unknown as Document;
}

/* ----------------------------------------------------------------- helpers */

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function defer<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const front = (sheet: number): PageRef => ({ kind: "front", sheet });
const back = (sheet: number): PageRef => ({ kind: "back", sheet });
const key = (page: PageRef): string =>
  page.kind === "cover" ? `cover:${page.side}:${page.face}` : `${page.kind}:${page.sheet}`;

const frame: SheetFrame = {
  spine: "left",
  width: 400,
  height: 600,
  progress: 0.4,
  grabY: 150,
  lift: 60,
};

const shading = { shadow: 0.4, gutter: 0.5, lift: 40 };

/** A renderer whose every page image is held behind a controllable promise. */
function harness(cache = 12): {
  sheet: CurlRenderer;
  gl: MockGL;
  canvas: MockCanvas;
  pending: Map<string, Deferred<TexImageSource>[]>;
  requests: PageRef[];
} {
  const gl = makeGL();
  const doc = makeDoc(gl);
  const pending = new Map<string, Deferred<TexImageSource>[]>();
  const requests: PageRef[] = [];
  const sheet = webglFold({
    cache,
    texture: (page) => {
      requests.push(page);
      const held = defer<TexImageSource>();
      const list = pending.get(key(page)) ?? [];
      list.push(held);
      pending.set(key(page), list);
      return held.promise;
    },
  })(doc, shading) as CurlRenderer;
  const canvas = (doc.createElement as unknown as (tag: string) => MockCanvas)("canvas");
  return { sheet, gl, canvas, pending, requests };
}

/** Resolves every deferred fetch still held for a page key. */
function resolveAll(pending: Map<string, Deferred<TexImageSource>[]>, value: TexImageSource): void {
  for (const list of pending.values()) for (const held of list) held.resolve(value);
}

/** The renderer's optional lifecycle methods, guaranteed for a curl sheet. */
interface CurlRenderer extends SheetRenderer {
  setFaces(resting: PageRef | null, turned: PageRef | null, spine: "left" | "right"): void;
  setBinding(binding: "left" | "right" | "top"): void;
  clear(): void;
  destroy(): void;
}

const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/* ------------------------------------------------------------------- tests */

test("an image arriving after its face has turned away is dropped, not cached", async () => {
  const { sheet, gl, pending } = harness();
  const first = front(1);
  const next = front(2);

  sheet.setFaces(first, back(1), "left");
  const firstLoad = pending.get(key(first))![0];
  assert.equal(gl.textures.length, 0, "the promise is still pending: nothing on the GPU");

  // The turn moves on before the first image resolves.
  sheet.setFaces(next, back(2), "left");
  firstLoad.resolve({} as TexImageSource);
  await flush();

  assert.equal(gl.textures.length, 0, "the late image never created a texture");
  assert.equal(gl.texImageCalls, 0, "and was never uploaded");

  // Coming back to the page starts a fresh fetch, rather than trusting the
  // discarded one.
  sheet.setFaces(first, back(1), "left");
  const again = pending.get(key(first))!;
  assert.equal(again.length, 2, "the page is fetched again");
  again[1].resolve({} as TexImageSource);
  pending.get(key(back(1)))![0].resolve({} as TexImageSource);
  await flush();
  assert.equal(gl.textures.length, 2, "both faces now upload once they resolve");
});

test("rapid turns never let a stale image overwrite the page now in the slot", async () => {
  const { sheet, gl, pending } = harness(4);

  // A → B → C fired before any image resolves. A and B are stale by the time
  // they land; only C, the current resting face, may reach the GPU.
  sheet.setFaces(front(1), back(1), "left");
  sheet.setFaces(front(2), back(2), "left");
  sheet.setFaces(front(3), back(3), "left");

  pending.get(key(front(1)))![0].resolve({} as TexImageSource);
  pending.get(key(front(2)))![0].resolve({} as TexImageSource);
  await flush();
  assert.equal(gl.textures.length, 0, "the two stale results are dropped untouched");

  pending.get(key(front(3)))![0].resolve({} as TexImageSource);
  pending.get(key(back(3)))![0].resolve({} as TexImageSource);
  await flush();
  assert.equal(gl.textures.length, 2, "only the faces in play are uploaded");

  sheet.draw(frame);
  const live = new Set(gl.textures);
  assert.ok(live.has(gl.bound[0]!), "the front slot shows the current page's texture");
  assert.ok(live.has(gl.bound[1]!), "the back slot shows the current page's texture");
});

test("eviction keeps the two faces in play and deletes every texture it drops", async () => {
  const { sheet, gl, pending } = harness(2);

  // Six pages cycle through, each a separate cache key; only two survive.
  // Resolve each fetch while its page is current, so every page reaches the
  // GPU and the cache itself has to do the trimming.
  for (const sheetNo of [1, 2, 3, 4, 5, 6]) {
    sheet.setFaces(front(sheetNo), back(sheetNo), "left");
    resolveAll(pending, {} as TexImageSource);
    await flush();
  }

  assert.equal(gl.textures.length, 12, "each face made a texture");
  assert.equal(gl.deletedTextures.length, 10, "the ten trimmed faces freed theirs");
  assert.equal(
    new Set(gl.textures.filter((t) => !gl.deletedTextures.includes(t))).size,
    2,
    "exactly the two current faces remain live",
  );

  // draw binds the live textures, one per face, never a deleted one.
  sheet.draw(frame);
  assert.equal(gl.drawCalls, 1);
  const live = new Set(gl.textures.filter((t) => !gl.deletedTextures.includes(t)));
  assert.ok(live.has(gl.bound[0]!), "the resting face binds its live texture");
  assert.ok(live.has(gl.bound[1]!), "the turned face binds its live texture");
});

test("a trimmed in-flight image is discarded when it finally resolves", async () => {
  const { sheet, gl, pending } = harness(2);
  for (const sheetNo of [1, 2, 3]) sheet.setFaces(front(sheetNo), back(sheetNo), "left");
  // The first pages have already been trimmed while their fetches were open.
  resolveAll(pending, {} as TexImageSource);
  await flush();
  assert.equal(gl.textures.length, 2, "only the two faces still in play upload");
  assert.equal(gl.deletedTextures.length, 0, "nothing is created only to be deleted");
});

test("a face whose image is not ready draws blank paper without erroring", async () => {
  const { sheet, gl } = harness();
  sheet.setFaces(front(7), back(7), "left");

  assert.doesNotThrow(() => sheet.draw(frame));
  assert.equal(gl.uniforms.uHasFront, 0, "no resting texture yet: blank paper");
  assert.equal(gl.uniforms.uHasBack, 0, "no turned texture yet: blank paper");
  assert.equal(gl.bound[0], null);
  assert.equal(gl.bound[1], null);
  assert.equal(gl.drawCalls, 1);
});

test("after the context is restored, shaders, the mesh and both faces are rebuilt", async () => {
  const { sheet, gl, canvas, pending } = harness();
  sheet.setFaces(front(3), back(3), "left");
  resolveAll(pending, {} as TexImageSource);
  await flush();
  assert.equal(gl.textures.length, 2);
  const beforeTextures = new Set(gl.textures);
  const programsBefore = gl.programs.length;

  canvas.dispatch("webglcontextlost");
  assert.doesNotThrow(() => sheet.draw(frame), "drawing while lost is a quiet no-op");
  assert.equal(gl.drawCalls, 0, "nothing draws on a lost context");

  canvas.dispatch("webglcontextrestored");
  assert.ok(gl.programs.length > programsBefore, "a new program is linked");
  // The mock keeps its texture history even though real GL invalidated those
  // objects on loss; what matters is that the sheet holds none of them yet.
  assert.equal(
    gl.textures.filter((t) => !beforeTextures.has(t)).length,
    0,
    "nothing from the dead context is reused",
  );

  const uploadsBeforeRestore = gl.texImageCalls;
  resolveAll(pending, {} as TexImageSource);
  await flush();
  assert.equal(
    gl.texImageCalls - uploadsBeforeRestore,
    2,
    "both faces are fetched and uploaded again",
  );
  const restoredTextures = gl.textures.filter((t) => !beforeTextures.has(t));
  assert.equal(restoredTextures.length, 2, "two fresh textures, one per face");
  const drawsAfterRestore = gl.drawCalls;
  sheet.draw(frame);
  assert.equal(gl.drawCalls, drawsAfterRestore + 1, "drawing works again on the restored context");
});

test("destroy frees every texture and never uploads or draws again", async () => {
  const { sheet, gl, pending } = harness();
  sheet.setFaces(front(4), back(4), "left");
  resolveAll(pending, {} as TexImageSource);
  await flush();
  assert.equal(gl.textures.length, 2);

  sheet.destroy();
  assert.equal(gl.deletedTextures.length, 2, "all GPU images are released");
  assert.equal(gl.loseCalls, 1, "the context itself is let go");

  // Promises still in flight when destroy runs resolve into a dead renderer.
  sheet.setFaces(front(9), back(9), "left");
  assert.doesNotThrow(() => sheet.draw(frame));
  assert.equal(gl.drawCalls, 0, "a destroyed renderer never draws");
  resolveAll(pending, {} as TexImageSource);
  await flush();
  assert.equal(gl.texImageCalls, 2, "only the pre-destroy uploads happened");
  assert.equal(gl.textures.length, 2, "no texture is created after destroy");
  assert.doesNotThrow(() => sheet.clear());
  assert.doesNotThrow(() => sheet.destroy());
});

test("switching binding direction keeps the same cached textures and changes orientation", async () => {
  const { sheet, gl, pending } = harness();
  sheet.setFaces(front(5), back(5), "left");
  resolveAll(pending, {} as TexImageSource);
  await flush();
  const textures = gl.textures.length;
  const uploads = gl.texImageCalls;

  const oriented = sheet;
  oriented.setBinding("right");
  sheet.draw(frame);
  assert.equal(gl.uniforms.uOrient, 1);
  oriented.setBinding("top");
  sheet.draw(frame);
  assert.equal(gl.uniforms.uOrient, 2);
  oriented.setBinding("left");
  sheet.draw(frame);
  assert.equal(gl.uniforms.uOrient, 0);

  assert.equal(gl.textures.length, textures, "no texture is rebuilt for a binding change");
  assert.equal(gl.texImageCalls, uploads, "nothing is re-uploaded: orientation is a shader uniform");
});

test("a rejected or empty image leaves the face blank and retryable, never stuck", async () => {
  const gl = makeGL();
  const doc = makeDoc(gl);
  const fetches: PageRef[] = [];
  let fail = true;
  const sheet = webglFold({
    texture: (page) => {
      fetches.push(page);
      if (fail) return Promise.reject(new Error("boom"));
      return Promise.resolve({} as TexImageSource);
    },
  })(doc, shading) as CurlRenderer;

  const resting = front(8);
  sheet.setFaces(resting, back(8), "left");
  await flush();
  const firstRound = fetches.length;
  assert.equal(gl.textures.length, 0, "the failed upload put nothing on the GPU");
  assert.doesNotThrow(() => sheet.draw(frame));
  assert.equal(gl.uniforms.uHasFront, 0);

  fail = false;
  sheet.setFaces(resting, back(8), "left");
  await flush();
  assert.ok(
    fetches.length > firstRound && fetches.some((page) => key(page) === key(resting)),
    "the failed page is fetched again instead of being given up on",
  );
  assert.equal(gl.textures.length, 2);
});

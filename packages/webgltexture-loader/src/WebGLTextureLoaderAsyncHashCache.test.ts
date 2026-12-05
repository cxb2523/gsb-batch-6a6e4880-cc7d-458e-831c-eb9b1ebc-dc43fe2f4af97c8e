import WebGLTextureLoaderAsyncHashCache from "./WebGLTextureLoaderAsyncHashCache.js";

type Result = { texture: WebGLTexture; width: number; height: number };

const mockGL = (deleted: WebGLTexture[] = []) => {
  const created: WebGLTexture[] = [];
  return {
    created,
    createTexture() {
      const t = { id: created.length } as unknown as WebGLTexture;
      created.push(t);
      return t;
    },
    deleteTexture: (t: WebGLTexture) => {
      deleted.push(t);
    },
  } as unknown as WebGLRenderingContext & { created: WebGLTexture[] };
};

const flush = () => new Promise((resolve) => setImmediate(resolve));

/** A loadNoCache promise whose resolution can be triggered from the test. */
class DeferredLoader extends WebGLTextureLoaderAsyncHashCache<number> {
  resolvers = new Map<number, (value: Result) => void>();
  rejecters = new Map<number, (error: unknown) => void>();
  disposeCalls: number[] = [];
  loadNoCacheCalls = 0;

  override canLoad(input: unknown) {
    return typeof input === "number";
  }
  override inputHash(input: number) {
    return input;
  }
  override loadNoCache(input: number) {
    this.loadNoCacheCalls++;
    const promise = new Promise<Result>((resolve, reject) => {
      this.resolvers.set(input, resolve);
      this.rejecters.set(input, reject);
    });
    return {
      promise,
      dispose: () => {
        this.disposeCalls.push(input);
      },
    };
  }
  resolve(input: number, texture?: WebGLTexture): Result {
    const result: Result = {
      texture: texture ?? ({ id: `tex-${input}` } as unknown as WebGLTexture),
      width: 2,
      height: 2,
    };
    this.resolvers.get(input)!(result);
    return result;
  }
}

class FakeLoader extends WebGLTextureLoaderAsyncHashCache<number> {
  loadNoCacheCalls = 0;
  override canLoad(input: unknown) {
    return typeof input === "number";
  }
  override inputHash(input: number) {
    return input;
  }
  override loadNoCache(input: number) {
    this.loadNoCacheCalls++;
    return {
      promise: Promise.resolve({
        texture: { id: input } as unknown as WebGLTexture,
        width: 2,
        height: 2,
      }),
      dispose: () => {},
    };
  }
}

test("load resolves and get returns the same value afterwards", async () => {
  const loader = new FakeLoader(mockGL());
  const res = await loader.load(42);
  expect(res).toMatchObject({ width: 2, height: 2 });
  expect(loader.get(42)).toBe(res);
  expect(loader.get(43)).toBeUndefined();
  loader.dispose();
});

test("load is idempotent: same input returns the exact same Promise", () => {
  const loader = new FakeLoader(mockGL());
  const p1 = loader.load(42);
  const p2 = loader.load(42);
  expect(p1).toBe(p2);
  expect(loader.loadNoCacheCalls).toBe(1);
  loader.dispose();
});

test("cancelLoad invokes the underlying dispose and clears the promise", () => {
  let underlyingDisposed = false;
  class CancelableLoader extends WebGLTextureLoaderAsyncHashCache<number> {
    override canLoad(input: unknown) {
      return typeof input === "number";
    }
    override inputHash(input: number) {
      return input;
    }
    override loadNoCache(_input: number) {
      return {
        promise: new Promise<{
          texture: WebGLTexture;
          width: number;
          height: number;
        }>(() => {}),
        dispose: () => {
          underlyingDisposed = true;
        },
      };
    }
  }
  const loader = new CancelableLoader(mockGL());
  loader.load(42);
  loader.cancelLoad(42);
  expect(underlyingDisposed).toBe(true);
  // After cancel, a fresh load() must call loadNoCache again.
  underlyingDisposed = false;
  loader.load(42);
  expect(underlyingDisposed).toBe(false);
});

test("cancelLoad on a pending load clears all bookkeeping and allows reload", async () => {
  const deleted: WebGLTexture[] = [];
  const loader = new DeferredLoader(mockGL(deleted));
  const first = loader.load(1);
  expect(loader.promises.has(1)).toBe(true);
  expect(loader.pending.has(1)).toBe(true);

  loader.cancelLoad(1);
  expect(loader.disposeCalls).toEqual([1]);
  expect(loader.promises.has(1)).toBe(false);
  expect(loader.pending.has(1)).toBe(false);
  expect(loader.disposes.has(1)).toBe(false);
  expect(loader.results.has(1)).toBe(false);
  // Nothing had landed yet, so no texture can have been deleted.
  expect(deleted).toEqual([]);

  // The cancelled promise never settles.
  const winner = await Promise.race([
    first.then(() => "resolved"),
    new Promise((r) => setTimeout(r, 10, "timeout")),
  ]);
  expect(winner).toBe("timeout");

  // Reloading the same input starts a brand-new load that completes normally.
  const reloaded = loader.load(1);
  expect(reloaded).not.toBe(first);
  expect(loader.loadNoCacheCalls).toBe(2);
  const result = loader.resolve(1);
  await expect(reloaded).resolves.toBe(result);
  expect(loader.get(1)).toBe(result);
  expect(deleted).toEqual([]);
  loader.dispose();
  expect(deleted).toEqual([result.texture]);
});

test("cancelLoad on a landed load removes the cache entry and deletes its texture", async () => {
  const deleted: WebGLTexture[] = [];
  const loader = new DeferredLoader(mockGL(deleted));
  const promise = loader.load(7);
  const result = loader.resolve(7);
  await expect(promise).resolves.toBe(result);
  expect(loader.get(7)).toBe(result);

  loader.cancelLoad(7);
  expect(deleted).toEqual([result.texture]);
  expect(loader.results.has(7)).toBe(false);
  expect(loader.promises.has(7)).toBe(false);
  expect(loader.pending.has(7)).toBe(false);
  expect(loader.get(7)).toBeUndefined();

  // A new load re-creates everything rather than handing back the dead texture.
  const reloaded = loader.load(7);
  const result2 = loader.resolve(7);
  await expect(reloaded).resolves.toBe(result2);
  expect(result2.texture).not.toBe(result.texture);
  expect(loader.get(7)).toBe(result2);
  loader.dispose();
  expect(deleted).toEqual([result.texture, result2.texture]);
});

test("a load that resolves after cancel does not touch the cache and its texture is deleted", async () => {
  const deleted: WebGLTexture[] = [];
  const loader = new DeferredLoader(mockGL(deleted));
  loader.load(42);
  loader.cancelLoad(42);
  expect(loader.disposeCalls).toEqual([42]);

  // The underlying work finishes after the cancel.
  const lateResult = loader.resolve(42);
  await flush();

  expect(loader.results.has(42)).toBe(false);
  expect(loader.promises.has(42)).toBe(false);
  expect(loader.pending.has(42)).toBe(false);
  expect(loader.get(42)).toBeUndefined();
  expect(deleted).toEqual([lateResult.texture]);

  // Reloading works and completes with a fresh texture.
  const reloaded = loader.load(42);
  const fresh = loader.resolve(42);
  await expect(reloaded).resolves.toBe(fresh);
  expect(loader.get(42)).toBe(fresh);
  expect(deleted).toEqual([lateResult.texture]);
  loader.dispose();
  expect(deleted).toEqual([lateResult.texture, fresh.texture]);
});

test("a load that resolves after cancel must not clobber a newer in-flight load", async () => {
  const deleted: WebGLTexture[] = [];
  const loader = new DeferredLoader(mockGL(deleted));
  loader.load(5);
  loader.cancelLoad(5);
  const stale = (loader as unknown as { resolvers: Map<number, (r: Result) => void> }).resolvers;
  const staleResolve = stale.get(5)!;

  const reloaded = loader.load(5);
  expect(loader.pending.get(5)?.token).toBeDefined();
  // The old attempt lands late; its texture is destroyed and the new attempt
  // keeps ownership of the hash.
  const staleResult: Result = {
    texture: { id: "stale" } as unknown as WebGLTexture,
    width: 1,
    height: 1,
  };
  staleResolve(staleResult);
  await flush();
  expect(deleted).toEqual([staleResult.texture]);
  expect(loader.results.has(5)).toBe(false);

  const fresh = loader.resolve(5);
  await expect(reloaded).resolves.toBe(fresh);
  expect(loader.get(5)).toBe(fresh);
  loader.dispose();
  expect(deleted).toEqual([staleResult.texture, fresh.texture]);
});

test("a load that rejects after cancel does not produce an unhandled rejection", async () => {
  const unhandled = jest.fn();
  process.on("unhandledRejection", unhandled);
  try {
    const loader = new DeferredLoader(mockGL());
    loader.load(9);
    loader.cancelLoad(9);
    loader.rejecters.get(9)!(new Error("late failure"));
    await flush();
    expect(unhandled).not.toHaveBeenCalled();
    // Loader is still usable.
    const reloaded = loader.load(9);
    const result = loader.resolve(9);
    await expect(reloaded).resolves.toBe(result);
  } finally {
    process.off("unhandledRejection", unhandled);
  }
});

test("dispose during pending load: pending load resolves but result is dropped", async () => {
  let resolveLoad!: (v: { texture: WebGLTexture; width: number; height: number }) => void;
  class SlowLoader extends WebGLTextureLoaderAsyncHashCache<number> {
    override canLoad(input: unknown) {
      return typeof input === "number";
    }
    override inputHash(input: number) {
      return input;
    }
    override loadNoCache(_input: number) {
      return {
        promise: new Promise<{
          texture: WebGLTexture;
          width: number;
          height: number;
        }>((r) => {
          resolveLoad = r;
        }),
        dispose: () => {},
      };
    }
  }
  const loader = new SlowLoader(mockGL());
  const p = loader.load(42);
  loader.dispose();
  resolveLoad({
    texture: {} as WebGLTexture,
    width: 1,
    height: 1,
  });
  // The promise should never resolve (dispose drops the result).
  const winner = await Promise.race([
    p.then(() => "resolved"),
    new Promise((r) => setTimeout(r, 10, "timeout")),
  ]);
  expect(winner).toBe("timeout");
});

test("dispose cancels pending loads, deletes every texture once and rejects new loads", async () => {
  const deleted: WebGLTexture[] = [];
  const gl = mockGL(deleted);
  const loader = new DeferredLoader(gl);

  // One landed texture and one pending load.
  const landedPromise = loader.load(1);
  const landed = loader.resolve(1);
  await landedPromise;
  loader.load(2);
  expect(loader.pending.has(2)).toBe(true);

  loader.dispose();
  expect(loader._disposed).toBe(true);
  expect(loader.disposeCalls).toEqual([2]);
  expect(deleted).toEqual([landed.texture]);
  for (const mapName of ["promises", "results", "disposes", "pending"] as const) {
    expect(loader[mapName].size).toBe(0);
  }

  // Late resolution of the pending load cannot resurrect anything or leak.
  const late = loader.resolve(2);
  await flush();
  expect(loader.results.has(2)).toBe(false);
  expect(deleted).toEqual([landed.texture, late.texture]);

  // A disposed loader refuses new work.
  await expect(loader.load(3)).rejects.toThrow(/dispose/);
  expect(loader.get(3)).toBeUndefined();
  expect(loader.loadNoCacheCalls).toBe(2);
  // The rejected load() must never have reached loadNoCache, so no texture
  // was created after disposal.
  expect(gl.created).toEqual([]);
});

test("a load that rejects after dispose is swallowed without an unhandled rejection", async () => {
  const unhandled = jest.fn();
  process.on("unhandledRejection", unhandled);
  try {
    const loader = new DeferredLoader(mockGL());
    loader.load(11);
    loader.dispose();
    loader.rejecters.get(11)!(new Error("late failure"));
    await flush();
    expect(unhandled).not.toHaveBeenCalled();
    expect(loader.results.has(11)).toBe(false);
  } finally {
    process.off("unhandledRejection", unhandled);
  }
});

test("dispose is idempotent and cancelLoad after dispose is a no-op", async () => {
  const deleted: WebGLTexture[] = [];
  const loader = new FakeLoader(mockGL(deleted));
  const a = await loader.load(1);
  loader.dispose();
  loader.dispose();
  loader.cancelLoad(1);
  expect(deleted).toEqual([a.texture]);
});

test("dispose deletes every cached texture exactly once", async () => {
  const deleted: WebGLTexture[] = [];
  const loader = new FakeLoader(mockGL(deleted));
  const a = await loader.load(1);
  const b = await loader.load(2);
  loader.dispose();
  expect(deleted).toEqual([a.texture, b.texture]);
});

test("loadNoCache rejection propagates", async () => {
  class FailingLoader extends WebGLTextureLoaderAsyncHashCache<number> {
    override canLoad(input: unknown) {
      return typeof input === "number";
    }
    override inputHash(input: number) {
      return input;
    }
    override loadNoCache(_input: number) {
      return {
        promise: Promise.reject(new Error("boom")),
        dispose: () => {},
      };
    }
  }
  const loader = new FailingLoader(mockGL());
  await expect(loader.load(42)).rejects.toThrow(/boom/);
});

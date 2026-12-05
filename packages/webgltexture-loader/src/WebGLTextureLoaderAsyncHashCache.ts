import WebGLTextureLoader, { type TextureAndSize } from "./WebGLTextureLoader.js";

const neverEnding: Promise<never> = new Promise(() => {});

type PendingEntry = {
  /**
   * Identifies the in-flight `loadNoCache()` call occupying a hash. When the
   * underlying promise settles, the entry is only still relevant if this token
   * is the one currently stored under that hash. A token changes whenever the
   * entry is cancelled, disposed or superseded by a new `load()`.
   */
  token: object;
  dispose: () => void;
};

export default class WebGLTextureLoaderAsyncHashCache<T> extends WebGLTextureLoader<T> {
  inputHash(_input: T): unknown {
    return "";
  }

  loadNoCache(_input: T): {
    promise: Promise<TextureAndSize>;
    dispose: () => void;
  } {
    return {
      promise: Promise.reject(new Error("loadNoCache is not implemented")),
      dispose: () => {},
    };
  }

  disposes: Map<unknown, () => void> = new Map();
  inputs: Map<unknown, T> = new Map();
  promises: Map<unknown, Promise<TextureAndSize>> = new Map();
  results: Map<unknown, TextureAndSize> = new Map();
  pending: Map<unknown, PendingEntry> = new Map();

  _disposed = false;

  override dispose(): void {
    if (this._disposed) return;
    // Cancel every in-flight load first so its cancellation callback can run
    // while the loader is still in a well-defined state.
    for (const entry of this.pending.values()) entry.dispose();
    for (const result of this.results.values()) this.disposeTexture(result.texture);
    this.promises.clear();
    this.results.clear();
    this.inputs.clear();
    this.disposes.clear();
    this.pending.clear();
    this._disposed = true;
  }

  disposeTexture(texture: WebGLTexture): void {
    this.gl.deleteTexture(texture);
  }

  override load(input: T): Promise<TextureAndSize> {
    if (this._disposed) {
      return Promise.reject(new Error("WebGLTextureLoader: load() called after dispose()"));
    }
    const hash = this.inputHash(input);
    const maybePromise = this.promises.get(hash);
    if (maybePromise) return maybePromise;
    const d = this.loadNoCache(input);
    const token = {};
    this.disposes.set(hash, d.dispose);
    this.pending.set(hash, { token, dispose: d.dispose });
    const promise = d.promise.then(
      (result) => {
        const entry = this.pending.get(hash);
        // The load was cancelled (or the whole loader was disposed), or a
        // newer load for the same hash superseded this one: nothing may be
        // written back to the cache and the GPU texture must be released.
        if (!entry || entry.token !== token) {
          this.disposeTexture(result.texture);
          return neverEnding;
        }
        this.pending.delete(hash);
        this.disposes.delete(hash);
        this.results.set(hash, result);
        return result;
      },
      (error) => {
        const entry = this.pending.get(hash);
        // A stale rejection (after cancel/dispose/supersede) must not surface
        // as an unhandled rejection and must not leave bookkeeping behind.
        if (!entry || entry.token !== token) {
          return neverEnding;
        }
        this.pending.delete(hash);
        this.disposes.delete(hash);
        throw error;
      },
    );
    this.promises.set(hash, promise);
    return promise;
  }

  override get(input: T): TextureAndSize | undefined {
    if (this._disposed) return undefined;
    return this.results.get(this.inputHash(input));
  }

  cancelLoad(input: T): void {
    if (this._disposed) return;
    const hash = this.inputHash(input);
    const entry = this.pending.get(hash);
    // Drop the public promise first: a subsequent load() must start a fresh
    // in-flight request rather than reusing the cancelled one.
    this.promises.delete(hash);
    if (entry) {
      this.pending.delete(hash);
      this.disposes.delete(hash);
      entry.dispose();
    }
    // If the load already landed, remove its cached result and free the GPU
    // texture so a later request re-creates it from scratch.
    const result = this.results.get(hash);
    if (result) {
      this.results.delete(hash);
      this.disposeTexture(result.texture);
    }
  }
}

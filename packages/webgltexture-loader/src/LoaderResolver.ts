import globalRegistry from "./globalRegistry.js";
import type LoadersRegistry from "./LoadersRegistry.js";
import type WebGLTextureLoader from "./WebGLTextureLoader.js";

export default class LoaderResolver {
  loaders: WebGLTextureLoader<unknown>[];

  constructor(gl: WebGLRenderingContext, registry: LoadersRegistry = globalRegistry) {
    this.loaders = registry.get().map((L) => new L(gl));
  }

  _disposed = false;

  dispose(): void {
    if (this._disposed) return;
    this._disposed = true;
    // Snapshot: a loader's dispose() must not be able to leave a sibling
    // undisposed by mutating this.loaders.
    const loaders = this.loaders.slice();
    this.loaders = [];
    // Guarantee every loader is released even if one of them throws; surface
    // the first failure once the whole sweep is done.
    let firstError: unknown;
    for (const l of loaders) {
      try {
        l.dispose();
      } catch (err) {
        firstError ??= err;
      }
    }
    if (firstError !== undefined) throw firstError;
  }

  resolve<T>(input: T): WebGLTextureLoader<T> | undefined {
    if (this._disposed) return undefined;
    return this.loaders.find((loader) => loader.canLoad(input)) as
      | WebGLTextureLoader<T>
      | undefined;
  }
}

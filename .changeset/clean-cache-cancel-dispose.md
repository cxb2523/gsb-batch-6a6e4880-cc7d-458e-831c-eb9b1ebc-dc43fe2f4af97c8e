---
"webgltexture-loader": patch
---

Fix inconsistent cancellation and disposal of the async and sync texture
hash caches. `cancelLoad` now removes a landed texture (deleting its GPU
texture) as well as pending state, loads resolving or rejecting after
cancel/dispose no longer write back to the cache, leak their texture or
produce unhandled rejections, and reloading the same input afterwards starts
a fresh, completing load. Disposed loaders reject new `load()` calls and
return no cached results, while `LoaderResolver.dispose` is idempotent and
releases every loader even when one throws.

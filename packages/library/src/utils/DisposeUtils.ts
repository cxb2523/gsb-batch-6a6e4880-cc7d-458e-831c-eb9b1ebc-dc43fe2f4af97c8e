import type { AbstractMesh, BaseTexture, Material, Mesh, MultiMaterial, Scene } from '@babylonjs/core';
import { isInstanceOf } from '@dvmstudios/reactylon-common';

/**
 * Marker used to make the Reactylon disposal chain idempotent.
 * Babylon.js materials and (base) textures don't expose a reliable
 * `isDisposed` flag, so we track the disposal state ourselves.
 */
export const REACTYLON_DISPOSED = Symbol('reactylon-disposed');

type DisposableEntity = {
    [REACTYLON_DISPOSED]?: boolean;
    dispose?: (...args: any[]) => void;
};

export function isEntityDisposed(entity: unknown): boolean {
    return (entity as DisposableEntity)?.[REACTYLON_DISPOSED] === true;
}

export function markEntityAsDisposed(entity: unknown): void {
    if (entity) {
        (entity as DisposableEntity)[REACTYLON_DISPOSED] = true;
    }
}

/**
 * Returns the meshes that still reference the given material, ignoring any
 * mesh that has already been disposed during the current removal cycle.
 * The check is based on the actual material/mesh references, not on the mesh
 * currently being removed. It works even when the scene disables the
 * `useMaterialMeshMap` option by scanning the meshes of every scene on the
 * shared engine.
 */
function getMeshesStillUsingMaterial(material: Material, scene: Scene): Array<AbstractMesh> {
    const meshMap = (material as Material & { meshMap?: Record<string, AbstractMesh | undefined> | null }).meshMap;
    if (meshMap) {
        return Object.values(meshMap).filter((mesh): mesh is AbstractMesh => !!mesh && !isEntityDisposed(mesh));
    }
    // fallback when the material mesh map is disabled on the scene
    return scene
        .getEngine()
        .scenes.flatMap(otherScene => otherScene.meshes)
        .filter(mesh => !isEntityDisposed(mesh) && mesh.material === material);
}

/**
 * A material can be disposed only when no alive mesh (in any scene sharing
 * the same engine) still references it. MultiMaterial sub-materials are
 * independent materials with their own references, so they are evaluated
 * separately during disposal rather than here.
 */
export function isMaterialStillReferenced(material: Material, scene: Scene): boolean {
    return getMeshesStillUsingMaterial(material, scene).length > 0;
}

/**
 * A texture can be disposed only when:
 * - it belongs to the current scene (textures created by another scene must
 *   never be disposed from here, even when the engine is shared), and
 * - no alive material of any scene on the same engine still references it,
 *   including materials that are not part of the current removal.
 */
export function isTextureStillReferenced(texture: BaseTexture, scene: Scene): boolean {
    const textureScene = texture.getScene?.();
    // the texture is owned by another scene (or has already been disposed)
    if (!textureScene || textureScene !== scene) {
        return true;
    }
    return scene
        .getEngine()
        .scenes.some(otherScene => [...otherScene.materials, ...otherScene.multiMaterials].some(material => !isEntityDisposed(material) && material.hasTexture(texture)));
}

/**
 * Disposes a material when it is no longer referenced by any alive mesh.
 * Its textures are disposed one by one only when no other alive material
 * (on any scene of the same engine) still uses them, so shared textures and
 * textures belonging to other scenes are preserved.
 */
export function disposeMaterialSafely(material: Material, scene: Scene): void {
    if (isEntityDisposed(material) || isMaterialStillReferenced(material, scene)) {
        return;
    }
    // mark the material first so its own texture references are excluded from
    // the shared-texture checks below
    markEntityAsDisposed(material);
    // a MultiMaterial doesn't own its sub-materials: release each of them
    // individually, preserving the ones still referenced by another mesh
    if (isInstanceOf(material, 'MultiMaterial')) {
        [...((material as MultiMaterial).subMaterials ?? [])].forEach(subMaterial => {
            if (subMaterial && !isEntityDisposed(subMaterial)) {
                disposeMaterialSafely(subMaterial, scene);
            }
        });
    }
    // dispose the textures first, based on the actual material/texture references
    material.getActiveTextures?.().forEach(texture => {
        if (texture && !isEntityDisposed(texture) && !isTextureStillReferenced(texture, scene)) {
            markEntityAsDisposed(texture);
            texture.dispose();
        }
    });
    // do not let Babylon dispose the textures (or sub-materials) again: the
    // shared-reference checks above are the single source of truth for disposal
    material.dispose(false, false);
}

/**
 * Disposes a texture that has been removed from its parent material.
 * It is a no-op when the texture is still referenced by another material
 * or when it belongs to another scene.
 */
export function disposeTextureSafely(texture: BaseTexture, scene: Scene): void {
    if (isEntityDisposed(texture) || isTextureStillReferenced(texture, scene)) {
        return;
    }
    markEntityAsDisposed(texture);
    texture.dispose();
}

/**
 * Disposes a mesh without ever letting Babylon cascade the disposal of its
 * material and textures: shared resources are evaluated and released
 * separately through {@link disposeMaterialSafely}.
 */
export function disposeMeshSafely(mesh: Mesh, scene: Scene): void {
    if (isEntityDisposed(mesh)) {
        return;
    }
    markEntityAsDisposed(mesh);
    const material = mesh.material;
    // do not pass disposeMaterialAndTextures=true: Babylon would dispose the
    // material and every attached texture unconditionally, even shared ones
    mesh.dispose(false, false);
    if (material && !isEntityDisposed(material)) {
        disposeMaterialSafely(material, scene);
    }
}

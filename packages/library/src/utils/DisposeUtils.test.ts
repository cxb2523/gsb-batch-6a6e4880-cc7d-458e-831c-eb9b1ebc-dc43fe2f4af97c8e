import { Mesh, NullEngine, Scene, StandardMaterial, Texture } from '@babylonjs/core';
import { disposeMaterialSafely, disposeMeshSafely, disposeTextureSafely, isEntityDisposed } from '@utils/DisposeUtils';

describe('DisposeUtils tests', () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    describe('idempotency', () => {
        test('should safely dispose the same mesh multiple times without side effects', () => {
            const mesh = new Mesh('mesh', scene);
            const material = new StandardMaterial('material', scene);
            mesh.material = material;
            const texture = new Texture('abc', scene);
            material.diffuseTexture = texture;

            disposeMeshSafely(mesh, scene);
            expect(scene.getMeshById('mesh')).toBeNull();
            expect(scene.getMaterialById('material')).toBeNull();
            expect(scene.getTextureByName('texture')).toBeNull();
            expect(isEntityDisposed(mesh)).toBeTruthy();
            expect(isEntityDisposed(material)).toBeTruthy();
            expect(isEntityDisposed(texture)).toBeTruthy();

            // disposing again must be a no-op (no exception, no extra disposal)
            expect(() => disposeMeshSafely(mesh, scene)).not.toThrow();
            expect(() => disposeMaterialSafely(material, scene)).not.toThrow();
            expect(() => disposeTextureSafely(texture, scene)).not.toThrow();
        });

        test('should not re-dispose a material that has already been disposed by a mesh removal', () => {
            const mesh = new Mesh('mesh', scene);
            const material = new StandardMaterial('material', scene);
            mesh.material = material;

            disposeMeshSafely(mesh, scene);
            expect(isEntityDisposed(material)).toBeTruthy();
            // the material is no longer in the scene, disposing it again must be a safe no-op
            expect(() => disposeMaterialSafely(material, scene)).not.toThrow();
        });
    });

    describe('shared resources across scenes', () => {
        let otherScene: Scene;

        beforeEach(() => {
            otherScene = new Scene(engine);
        });

        afterEach(() => {
            otherScene.dispose();
        });

        test('should preserve a material shared by meshes of two scenes on the same engine', () => {
            const meshA = new Mesh('mesh-a', scene);
            const meshB = new Mesh('mesh-b', otherScene);
            const sharedMaterial = new StandardMaterial('shared-material', scene);
            meshA.material = sharedMaterial;
            meshB.material = sharedMaterial;

            disposeMeshSafely(meshA, scene);

            // the material is still referenced by the mesh in the other scene
            expect(scene.getMaterialById('shared-material')).toBe(sharedMaterial);
            expect(meshB.material).toBe(sharedMaterial);
            expect(isEntityDisposed(sharedMaterial)).toBeFalsy();

            // once the last referencing mesh is removed, the material is released
            disposeMeshSafely(meshB, otherScene);
            expect(isEntityDisposed(sharedMaterial)).toBeTruthy();
        });

        test('should not dispose a texture still attached to a material of another scene', () => {
            const mesh = new Mesh('mesh', scene);
            const material = new StandardMaterial('material', scene);
            mesh.material = material;
            const sharedTexture = new Texture('abc', scene);
            material.diffuseTexture = sharedTexture;

            // a material in the other scene keeps a reference to the same texture
            const otherMaterial = new StandardMaterial('other-material', otherScene);
            otherMaterial.diffuseTexture = sharedTexture;

            disposeMeshSafely(mesh, scene);

            // the texture must survive: it is still used by the other scene
            expect(sharedTexture.getScene()).toBe(scene);
            expect(isEntityDisposed(sharedTexture)).toBeFalsy();
            expect(otherMaterial.diffuseTexture).toBe(sharedTexture);

            // direct texture disposal must be blocked while the reference exists
            expect(() => disposeTextureSafely(sharedTexture, scene)).not.toThrow();
            expect(isEntityDisposed(sharedTexture)).toBeFalsy();

            // once the other material drops the texture, it can be released
            otherMaterial.diffuseTexture = null;
            disposeTextureSafely(sharedTexture, scene);
            expect(isEntityDisposed(sharedTexture)).toBeTruthy();
        });

        test('should never dispose a texture owned by another scene', () => {
            const foreignTexture = new Texture('foreign', otherScene);
            const material = new StandardMaterial('material', scene);
            material.emissiveTexture = foreignTexture;

            // disposing the local material must not touch a texture owned by the other scene
            expect(() => disposeMaterialSafely(material, scene)).not.toThrow();
            expect(isEntityDisposed(material)).toBeTruthy();
            expect(isEntityDisposed(foreignTexture)).toBeFalsy();
            expect(foreignTexture.getScene()).toBe(otherScene);
        });
    });
});

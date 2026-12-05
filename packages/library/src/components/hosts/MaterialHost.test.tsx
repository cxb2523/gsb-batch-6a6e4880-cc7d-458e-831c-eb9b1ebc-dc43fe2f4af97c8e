import { Color3, Mesh, MultiMaterial, StandardMaterial, Texture } from '@babylonjs/core';
import { render } from '@utils/TestUtils';

const materialName = 'material';

describe('Materials tests', () => {
    test('should create a new material', async () => {
        const { scene } = render(<standardMaterial name={materialName} />);
        const material = scene.getMaterialById(materialName) as StandardMaterial;
        expect(material.name).toEqual(materialName);
    });

    test('should update the color of the material', async () => {
        const { scene, rerender } = render(<standardMaterial name={materialName} diffuseColor={Color3.Red()} />);
        const material = scene.getMaterialById(materialName) as StandardMaterial;
        rerender(<standardMaterial name={materialName} diffuseColor={Color3.Yellow()} />);
        expect(material.diffuseColor.equals(Color3.Yellow())).toBeTruthy();
    });

    test('should dispose the material', async () => {
        const { scene, unmount } = render(<standardMaterial name={materialName} />);
        unmount();
        const material = scene.getMaterialById(materialName) as StandardMaterial;
        expect(material).toBeNull();
    });

    test('should clone a material', async () => {
        const clonedMaterialName = `cloned-${materialName}`;
        const { scene } = render(
            <>
                <standardMaterial name={materialName} emissiveColor={Color3.Blue()} />
                <standardMaterial name={clonedMaterialName} cloneFrom={materialName} />
            </>,
        );
        const material = scene.getMaterialById(materialName) as StandardMaterial;
        const clonedMaterial = scene.getMaterialByName(clonedMaterialName) as StandardMaterial;
        expect(clonedMaterial.emissiveColor.equals(material.emissiveColor)).toBeTruthy();
    });

    test('should set multiple materials in the parent instance', async () => {
        const boxName = 'box';
        const multiMaterialName = 'multi-material';
        const material1Name = 'material-1';
        const material2Name = 'material-2';
        const { scene } = render(
            <box name={boxName}>
                <multiMaterial name={multiMaterialName}>
                    <standardMaterial name={material1Name} />
                    <standardMaterial name={material2Name} />
                </multiMaterial>
            </box>,
        );
        const multiMaterial = scene.getMeshById(boxName)?.material as MultiMaterial;
        const material1 = scene.getMaterialById(material1Name) as StandardMaterial;
        const material2 = scene.getMaterialById(material2Name) as StandardMaterial;
        expect(multiMaterial.subMaterials).toContain(material1);
        expect(multiMaterial.subMaterials).toContain(material2);
    });

    test('should dispose a multi material together with its exclusive sub-materials', async () => {
        const boxName = 'box';
        const multiMaterialName = 'multi-material';
        const material1Name = 'material-1';
        const material2Name = 'material-2';
        const { scene, rerender } = render(
            <box key={boxName} name={boxName}>
                <multiMaterial key={multiMaterialName} name={multiMaterialName}>
                    <standardMaterial key={material1Name} name={material1Name} />
                    <standardMaterial key={material2Name} name={material2Name} />
                </multiMaterial>
            </box>,
        );
        rerender(<></>);
        expect(scene.getMeshById(boxName)).toBeNull();
        // multi-material and both exclusive sub-materials are released
        expect(scene.getMaterialById(multiMaterialName, true)).toBeNull();
        expect(scene.getMaterialById(material1Name)).toBeNull();
        expect(scene.getMaterialById(material2Name)).toBeNull();
    });

    test('should preserve a sub-material shared with another mesh when the multi material is removed', async () => {
        const boxName = 'box';
        const sphereName = 'sphere';
        const multiMaterialName = 'multi-material';
        const sharedMaterialName = 'shared-material';
        const { scene, rerender } = render(
            <>
                <box key={boxName} name={boxName}>
                    <multiMaterial key={multiMaterialName} name={multiMaterialName}>
                        <standardMaterial key={sharedMaterialName} name={sharedMaterialName} />
                    </multiMaterial>
                </box>
                <sphere key={sphereName} name={sphereName} />
            </>,
        );
        // the very same sub-material instance is also assigned to the sphere
        const sharedMaterial = scene.getMaterialById(sharedMaterialName) as StandardMaterial;
        const sphere = scene.getMeshById(sphereName) as Mesh;
        sphere.material = sharedMaterial;

        // remove the box (and its multi-material): the shared sub-material must survive
        rerender(<sphere key={sphereName} name={sphereName} />);
        expect(scene.getMeshById(boxName)).toBeNull();
        expect(scene.getMaterialById(multiMaterialName, true)).toBeNull();
        expect(scene.getMaterialById(sharedMaterialName)).toBe(sharedMaterial);
        expect(sphere.material).toBe(sharedMaterial);
    });

    test('should not dispose a material shared by multiple meshes when one mesh is removed', async () => {
        const boxName = 'box';
        const sphereName = 'sphere';
        const materialName = 'material';
        const { scene, rerender } = render(
            <>
                <box key={boxName} name={boxName} />
                <sphere key={sphereName} name={sphereName} />
                <standardMaterial key={materialName} name={materialName} assignTo={[boxName, sphereName]} />
            </>,
        );
        const material = scene.getMaterialById(materialName) as StandardMaterial;
        // remove only the box: the material is still referenced by the sphere
        rerender(
            <>
                <sphere key={sphereName} name={sphereName} />
                <standardMaterial key={materialName} name={materialName} assignTo={[sphereName]} />
            </>,
        );
        expect(scene.getMeshById(boxName)).toBeNull();
        expect(scene.getMaterialById(materialName)).toBe(material);
        const sphere = scene.getMeshById(sphereName);
        expect(sphere?.material).toBe(material);
    });

    test('should dispose an exclusive material when its mesh is removed', async () => {
        const boxName = 'box';
        const materialName = 'material';
        const { scene, rerender } = render(
            <box name={boxName}>
                <standardMaterial name={materialName} />
            </box>,
        );
        // remove only the box: its material (and its texture) must be released too
        rerender(<></>);
        expect(scene.getMeshById(boxName)).toBeNull();
        expect(scene.getMaterialById(materialName)).toBeNull();
    });

    test('should dispose an exclusive material together with its exclusive texture', async () => {
        const boxName = 'box';
        const materialName = 'material';
        const textureName = 'texture';
        const { scene, rerender } = render(
            <box name={boxName}>
                <standardMaterial name={materialName}>
                    <texture name={textureName} kind='diffuseTexture' url='abc' />
                </standardMaterial>
            </box>,
        );
        rerender(<></>);
        expect(scene.getMeshById(boxName)).toBeNull();
        expect(scene.getMaterialById(materialName)).toBeNull();
        expect(scene.getTextureByName(textureName)).toBeNull();
    });

    test('should not dispose a texture shared by multiple materials when one material is removed', async () => {
        const boxName = 'box';
        const materialName = 'material';
        const otherMaterialName = 'other-material';
        const textureName = 'texture';
        // first render: create the box with its material and the texture it owns
        const { scene, rerender } = render(
            <box key={boxName} name={boxName}>
                <standardMaterial key={materialName} name={materialName}>
                    <texture name={textureName} kind='diffuseTexture' url='abc' />
                </standardMaterial>
            </box>,
        );
        const texture = scene.getTextureByName(textureName) as Texture;
        // second render: add a second material referencing the very same texture instance
        rerender(
            <>
                <box key={boxName} name={boxName}>
                    <standardMaterial key={materialName} name={materialName}>
                        <texture name={textureName} kind='diffuseTexture' url='abc' />
                    </standardMaterial>
                </box>
                <standardMaterial key={otherMaterialName} name={otherMaterialName} onCreate={material => (material.diffuseTexture = texture)} />
            </>,
        );
        const otherMaterial = scene.getMaterialById(otherMaterialName) as StandardMaterial;
        expect(otherMaterial.diffuseTexture).toBe(texture);
        // remove the box and its material: the texture keeps living on the other material
        rerender(<standardMaterial key={otherMaterialName} name={otherMaterialName} />);
        expect(scene.getMeshById(boxName)).toBeNull();
        expect(scene.getMaterialById(materialName)).toBeNull();
        expect(scene.getMaterialById(otherMaterialName)).toBe(otherMaterial);
        expect(scene.getTextureByName(textureName)).toBe(texture);
    });
});

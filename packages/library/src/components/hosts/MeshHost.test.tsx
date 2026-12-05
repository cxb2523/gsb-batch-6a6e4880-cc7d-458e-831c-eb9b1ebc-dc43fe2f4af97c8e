import { ActionManager, Color3, HighlightLayer, Mesh, Vector3 } from '@babylonjs/core';
import type { MeshProps } from '@props';
import type { BabylonEntity } from '@types';
import { render } from '@utils/TestUtils';
import jest from 'jest-mock';

const boxName = 'box';

describe('Meshes tests', () => {
    test('should create a new box', async () => {
        const { scene } = render(<box name={boxName} position={new Vector3(1, 0, 0)} />);
        const box = scene.getMeshById(boxName) as Mesh;
        expect(box.name).toEqual(boxName);
    });

    test('should update the position of the box', async () => {
        const { scene, rerender } = render(<box name={boxName} position={new Vector3(0, 0, 0)} />);
        const box = scene.getMeshById(boxName) as Mesh;
        rerender(<box name={boxName} position={new Vector3(1, 1, 0)} />);
        expect(box.position.equals(new Vector3(1, 1, 0))).toBeTruthy();
    });

    test('should dispose the box', async () => {
        const { scene, unmount } = render(<box name={boxName} position={new Vector3(0, 0, 0)} />);
        unmount();
        const box = scene.getMeshById(boxName) as Mesh;
        expect(box).toBeNull();
    });

    test('should click on the box', async () => {
        const handleClick = jest.fn();
        const { scene } = render(<box name={boxName} onPick={handleClick} />);
        const box = scene.getMeshById(boxName) as Mesh;
        box.actionManager!.processTrigger(ActionManager.OnPickTrigger);
        expect(handleClick).toHaveBeenCalledTimes(1);
    });

    test('should clone a box', async () => {
        const clonedBoxName = `cloned-${boxName}`;
        const { scene } = render(
            <>
                <box name={boxName} position={new Vector3(1, 0, 0)} />
                <box name={clonedBoxName} cloneFrom={boxName} />
            </>,
        );
        const box = scene.getMeshById(boxName) as Mesh;
        const clonedBox = scene.getMeshByName(clonedBoxName) as Mesh;
        expect(clonedBox.position.equals(box.position)).toBeTruthy();
    });

    test('should create an instance of a box', async () => {
        const instanceBoxName = `instance-${boxName}`;
        const { scene } = render(
            <>
                <box name={boxName} position={new Vector3(1, 0, 0)} />
                <box name={instanceBoxName} instanceFrom={boxName} />
            </>,
        );
        const box = scene.getMeshById(boxName) as Mesh;
        const instanceBox = scene.getMeshByName(instanceBoxName) as Mesh;
        expect(instanceBox.position.equals(box.position)).toBeTruthy();
    });

    test('should create an highlight layer and add a mesh to it', async () => {
        const highlightLayerName = 'hl';
        const boxName = 'box';
        const { scene } = render(
            <>
                <highlightLayer name={highlightLayerName}>
                    <box name={boxName} highlightLayer={{ color: Color3.Yellow() }} />
                </highlightLayer>
            </>,
        );
        const highlightLayer = scene.getHighlightLayerByName(highlightLayerName) as HighlightLayer;
        const box = scene.getMeshById(boxName) as BabylonEntity<MeshProps & Mesh>;
        expect(box.parent).toBeNull();
        expect(box.highlightLayerParent).toBeTruthy();
        expect(highlightLayer.hasMesh(box)).toBeTruthy();
    });

    test('should remove the mesh from the highlight layer when the mesh is unmounted', async () => {
        const highlightLayerName = 'hl';
        const boxName = 'box';
        const { scene, rerender } = render(
            <highlightLayer key={highlightLayerName} name={highlightLayerName}>
                <box key={boxName} name={boxName} highlightLayer={{ color: Color3.Yellow() }} />
            </highlightLayer>,
        );
        const highlightLayer = scene.getHighlightLayerByName(highlightLayerName) as HighlightLayer;
        const box = scene.getMeshById(boxName) as BabylonEntity<MeshProps & Mesh>;
        expect(highlightLayer.hasMesh(box)).toBeTruthy();
        // remove only the mesh, the highlight layer must keep living
        rerender(<highlightLayer key={highlightLayerName} name={highlightLayerName} />);
        expect(scene.getMeshById(boxName)).toBeNull();
        expect(scene.getHighlightLayerByName(highlightLayerName)).toBe(highlightLayer);
        // the mesh is actually detached from the layer, not just parent-cleared
        expect(highlightLayer.hasMesh(box)).toBeFalsy();
        expect(box.highlightLayerParent).toBeUndefined();
    });

    test('should clear the highlight layer reference and observers of the mesh when the layer is unmounted', async () => {
        const highlightLayerName = 'hl';
        const boxName = 'box';
        const otherBoxName = 'other-box';
        // a mesh independent from the highlight layer must survive the layer disposal
        const LayerView = ({ withLayer }: { withLayer: boolean }) => (
            <>
                {withLayer ? (
                    <highlightLayer name={highlightLayerName}>
                        <box name={boxName} highlightLayer={{ color: Color3.Yellow() }} />
                    </highlightLayer>
                ) : null}
                <box key={otherBoxName} name={otherBoxName} />
            </>
        );
        const { scene, rerender } = render(<LayerView withLayer={true} />);
        const highlightLayer = scene.getHighlightLayerByName(highlightLayerName) as HighlightLayer;
        const box = scene.getMeshById(boxName) as BabylonEntity<MeshProps & Mesh>;
        const otherBox = scene.getMeshById(otherBoxName) as Mesh;
        expect(box.highlightLayerParent).toBe(highlightLayer);
        expect(highlightLayer.hasMesh(box)).toBeTruthy();
        // the highlight layer holds render observers on the mesh while it is active
        expect(box.onBeforeBindObservable.hasObservers()).toBeTruthy();
        expect(box.onAfterRenderObservable.hasObservers()).toBeTruthy();

        // unmount the highlight layer (and its child mesh): no stale reference must remain
        rerender(<LayerView withLayer={false} />);
        expect(scene.getHighlightLayerByName(highlightLayerName)).toBeNull();
        expect(scene.getMeshById(boxName)).toBeNull();
        expect(box.highlightLayerParent).toBeUndefined();
        expect(highlightLayer.hasMesh(box)).toBeFalsy();
        // the observers registered by the disposed layer must have been removed
        expect(box.onBeforeBindObservable.hasObservers()).toBeFalsy();
        expect(box.onAfterRenderObservable.hasObservers()).toBeFalsy();
        // the unrelated mesh is untouched and still rendered
        expect(scene.getMeshById(otherBoxName)).toBe(otherBox);
        expect(otherBox.isDisposed()).toBeFalsy();
    });
});

import {
    IsometricCanvas,
    IsometricGroup,
    IsometricRectangle,
    IsometricPath,
    PlaneView,
    Axis
} from '../src';
import { Texture } from '../src/@types';

const PATH_COMMANDS = 'M1 1 0.5 L0 1 1 L0 0 1 L1 0 0.5';

const texture: Texture = {
    url: '/images/texture.png',
    height: 1,
    width: 1
};

describe('Texture lifecycle', (): void => {

    const containerID = 'texture-lifecycle-container';
    const containerSelector = `#${containerID}`;

    let container: HTMLDivElement;
    let canvas: IsometricCanvas;
    let svgElement: SVGSVGElement;

    beforeEach((): void => {

        container = document.createElement('div');
        container.id = containerID;
        document.body.appendChild(container);

        canvas = new IsometricCanvas({
            container: containerSelector,
            backgroundColor: '#CCC',
            scale: 120,
            width: 500,
            height: 320
        });

        svgElement = canvas.getElement() as SVGSVGElement;

    });

    afterEach((): void => {
        if (container.parentNode === document.body) {
            document.body.removeChild(container);
        }
    });

    const getImage = (pattern: SVGPatternElement): SVGImageElement => {
        return pattern.firstChild as SVGImageElement;
    };

    it('recomputes pattern size, transform and image size when the canvas scale changes (rectangle)', (): void => {

        const rectangle = new IsometricRectangle({
            planeView: PlaneView.TOP,
            height: 1,
            width: 1,
            texture: { ...texture }
        });

        canvas.addChild(rectangle);

        const pattern = rectangle.getPattern()!;
        const image = getImage(pattern);

        expect(pattern.getAttribute('width')).toBe('120');
        expect(pattern.getAttribute('height')).toBe('120');
        expect(image.getAttribute('width')).toBe('120');
        expect(image.getAttribute('height')).toBe('120');
        expect(pattern.getAttribute('patternTransform')).toBe(
            'translate(146.077 220) matrix(0.707107,-0.408248,0.707107,0.408248,0,0) scale(1.224745)'
        );

        // Changing the canvas scale must recompute everything in place.
        canvas.scale = 60;

        expect(rectangle.getPattern()).toBe(pattern);
        expect(pattern.getAttribute('width')).toBe('60');
        expect(pattern.getAttribute('height')).toBe('60');
        expect(image.getAttribute('width')).toBe('60');
        expect(image.getAttribute('height')).toBe('60');
        expect(pattern.getAttribute('patternTransform')).toBe(
            'translate(198.0385 190) matrix(0.707107,-0.408248,0.707107,0.408248,0,0) scale(1.224745)'
        );

        // Scaling back restores the original values.
        canvas.scale = 120;

        expect(pattern.getAttribute('width')).toBe('120');
        expect(pattern.getAttribute('height')).toBe('120');
        expect(image.getAttribute('width')).toBe('120');
        expect(image.getAttribute('height')).toBe('120');
        expect(pattern.getAttribute('patternTransform')).toBe(
            'translate(146.077 220) matrix(0.707107,-0.408248,0.707107,0.408248,0,0) scale(1.224745)'
        );

    });

    it('recomputes pattern size, transform and image size when the canvas scale changes (path)', (): void => {

        const path = new IsometricPath({
            texture: { ...texture }
        });

        path.draw(PATH_COMMANDS);
        canvas.addChild(path);

        const pattern = path.getPattern()!;
        const image = getImage(pattern);

        expect(pattern.getAttribute('width')).toBe('120');
        expect(pattern.getAttribute('height')).toBe('120');
        expect(pattern.getAttribute('patternTransform')).toBe('translate(146.077 100)');

        canvas.scale = 60;

        expect(pattern.getAttribute('width')).toBe('60');
        expect(pattern.getAttribute('height')).toBe('60');
        expect(image.getAttribute('width')).toBe('60');
        expect(image.getAttribute('height')).toBe('60');
        expect(pattern.getAttribute('patternTransform')).toBe('translate(198.0385 130)');

    });

    it('recomputes every textured child when the canvas scale changes', (): void => {

        const topRectangle = new IsometricRectangle({
            planeView: PlaneView.TOP,
            height: 1,
            width: 1,
            texture: { ...texture }
        });

        const frontRectangle = new IsometricRectangle({
            planeView: PlaneView.FRONT,
            height: 1,
            width: 1,
            texture: { ...texture, width: 2, height: 2 }
        });

        const path = new IsometricPath({
            texture: { ...texture }
        });
        path.draw(PATH_COMMANDS);

        canvas.addChildren(topRectangle, frontRectangle, path);

        const topPattern = topRectangle.getPattern()!;
        const frontPattern = frontRectangle.getPattern()!;
        const pathPattern = path.getPattern()!;

        const initialTransforms = [
            topPattern.getAttribute('patternTransform'),
            frontPattern.getAttribute('patternTransform'),
            pathPattern.getAttribute('patternTransform')
        ];

        canvas.scale = 30;

        expect(topPattern.getAttribute('width')).toBe('30');
        expect(topPattern.getAttribute('height')).toBe('30');
        expect(getImage(topPattern).getAttribute('width')).toBe('30');
        expect(getImage(topPattern).getAttribute('height')).toBe('30');

        // texture width/height are expressed in texture units multiplied by scale.
        expect(frontPattern.getAttribute('width')).toBe('60');
        expect(frontPattern.getAttribute('height')).toBe('60');
        expect(getImage(frontPattern).getAttribute('width')).toBe('60');
        expect(getImage(frontPattern).getAttribute('height')).toBe('60');

        expect(pathPattern.getAttribute('width')).toBe('30');
        expect(pathPattern.getAttribute('height')).toBe('30');
        expect(getImage(pathPattern).getAttribute('width')).toBe('30');
        expect(getImage(pathPattern).getAttribute('height')).toBe('30');

        [topPattern, frontPattern, pathPattern].forEach((pattern, index): void => {
            expect(pattern.getAttribute('patternTransform')).not.toBe(initialTransforms[index]);
            expect(pattern.getAttribute('patternTransform')?.startsWith('translate(')).toBe(true);
        });

        // The nodes stay attached to the document after the recompute.
        expect(svgElement.contains(topPattern)).toBe(true);
        expect(svgElement.contains(frontPattern)).toBe(true);
        expect(svgElement.contains(pathPattern)).toBe(true);

    });

    it('syncs url, size, shift and rotation through updateTexture (not only href)', (): void => {

        const rectangle = new IsometricRectangle({
            planeView: PlaneView.TOP,
            height: 1,
            width: 1,
            texture: { ...texture }
        });

        canvas.addChild(rectangle);

        const pattern = rectangle.getPattern()!;
        const image = getImage(pattern);

        rectangle.updateTexture({
            url: '/images/new-texture.png',
            width: 2,
            height: 3,
            scale: 0.5,
            shift: { right: 1 },
            planeView: PlaneView.TOP,
            rotation: { axis: Axis.TOP, value: 45 },
            pixelated: true
        });

        expect(rectangle.texture).toStrictEqual({
            url: '/images/new-texture.png',
            height: 3,
            width: 2,
            scale: 0.5,
            shift: { right: 1 },
            planeView: PlaneView.TOP,
            rotation: { axis: Axis.TOP, value: 45 },
            pixelated: true
        });

        expect(image.getAttribute('href')).toBe('/images/new-texture.png');
        expect(image.getAttribute('width')).toBe('240');
        expect(image.getAttribute('height')).toBe('360');
        expect(image.style.imageRendering).toBe('pixelated');

        expect(pattern.getAttribute('width')).toBe('240');
        expect(pattern.getAttribute('height')).toBe('360');
        expect(pattern.getAttribute('preserveAspectRatio')).toBe('none');
        expect(pattern.getAttribute('patternUnits')).toBe('userSpaceOnUse');
        expect(pattern.getAttribute('patternTransform')).toBe(
            'translate(250 280) matrix(1.000001,0,0,0.57735,0,0) scale(0.612372)'
        );

        // A partial update only changes the provided fields and keeps the rest.
        rectangle.updateTexture({
            url: '/images/another.png',
            pixelated: false
        });

        expect(rectangle.texture?.url).toBe('/images/another.png');
        expect(rectangle.texture?.width).toBe(2);
        expect(rectangle.texture?.height).toBe(3);
        expect(rectangle.texture?.shift).toStrictEqual({ right: 1 });
        expect(rectangle.texture?.rotation).toStrictEqual({ axis: Axis.TOP, value: 45 });
        expect(image.getAttribute('href')).toBe('/images/another.png');
        expect(image.style.imageRendering).toBe('');
        expect(pattern.getAttribute('width')).toBe('240');
        expect(pattern.getAttribute('height')).toBe('360');
        expect(pattern.getAttribute('patternTransform')).toBe(
            'translate(250 280) matrix(1.000001,0,0,0.57735,0,0) scale(0.612372)'
        );

    });

    it('syncs all texture properties through the texture setter', (): void => {

        const path = new IsometricPath({
            texture: { ...texture }
        });

        path.draw(PATH_COMMANDS);
        canvas.addChild(path);

        const pattern = path.getPattern()!;
        const image = getImage(pattern);

        path.texture = {
            url: '/images/set-texture.png',
            width: 3,
            height: 2,
            shift: { left: 1 },
            planeView: PlaneView.SIDE,
            rotation: { axis: Axis.LEFT, value: -30 }
        };

        expect(path.texture?.url).toBe('/images/set-texture.png');
        expect(image.getAttribute('href')).toBe('/images/set-texture.png');
        expect(image.getAttribute('width')).toBe('360');
        expect(image.getAttribute('height')).toBe('240');
        expect(pattern.getAttribute('width')).toBe('360');
        expect(pattern.getAttribute('height')).toBe('240');
        expect(pattern.getAttribute('patternTransform')).toBe(
            'translate(42.154 160) matrix(0.612372,-0.054695,0.353554,0.91123,0,0) scale(1.224745)'
        );
        expect(path.getElement().getAttribute('fill')).toBe(
            `url(#${pattern.id}) white`
        );

    });

    it('inserts the pattern into the document and wires the fill when texture is set after adding', (): void => {

        const path = new IsometricPath();

        path.draw(PATH_COMMANDS);
        canvas.addChild(path);

        expect(path.getPattern()).toBeUndefined();
        expect(path.getElement().getAttribute('fill')).toBe('white');

        path.texture = { ...texture };

        const pattern = path.getPattern()!;
        const image = getImage(pattern);

        expect(pattern).toBeTruthy();
        expect(svgElement.contains(pattern)).toBe(true);
        expect(pattern.parentNode?.nodeName).toBe('svg');
        expect(image.getAttribute('href')).toBe('/images/texture.png');
        expect(image.getAttribute('width')).toBe('120');
        expect(image.getAttribute('height')).toBe('120');
        expect(path.getElement().getAttribute('fill')).toBe(`url(#${pattern.id}) white`);

        canvas.scale = 60;

        expect(pattern.getAttribute('width')).toBe('60');
        expect(pattern.getAttribute('height')).toBe('60');
        expect(image.getAttribute('width')).toBe('60');
        expect(image.getAttribute('height')).toBe('60');
        expect(pattern.getAttribute('patternTransform')).toBe('translate(198.0385 130)');

    });

    it('removes the texture: fill falls back to fillColor and the pattern is detached', (): void => {

        const rectangle = new IsometricRectangle({
            planeView: PlaneView.FRONT,
            height: 1,
            width: 1,
            fillColor: '#123456',
            texture: { ...texture }
        });

        canvas.addChild(rectangle);

        const pattern = rectangle.getPattern()!;

        expect(svgElement.contains(pattern)).toBe(true);
        expect(rectangle.getElement().getAttribute('fill')).toBe(
            `url(#${pattern.id}) #123456`
        );

        const returned = rectangle.removeTexture();

        expect(returned).toBe(rectangle);
        expect(rectangle.texture).toBeUndefined();
        expect(rectangle.getPattern()).toBeUndefined();
        expect(rectangle.getElement().getAttribute('fill')).toBe('#123456');
        expect(rectangle.getElement().getAttribute('fill')).not.toContain('url(');
        expect(pattern.parentNode).toBeNull();
        expect(svgElement.contains(pattern)).toBe(false);
        // The graphic itself stays in the scene.
        expect(svgElement.contains(rectangle.getElement())).toBe(true);

        // Removing without a texture is a safe no-op.
        expect((): void => {
            rectangle.removeTexture();
        }).not.toThrow();

    });

    it('recreates the pattern and re-wires the fill after removing the texture', (): void => {

        const rectangle = new IsometricRectangle({
            id: 'recreate-rect',
            planeView: PlaneView.TOP,
            height: 1,
            width: 1,
            fillColor: '#ABCDEF',
            texture: { ...texture }
        });

        canvas.addChild(rectangle);

        const firstPattern = rectangle.getPattern()!;

        rectangle.removeTexture();

        expect(svgElement.contains(firstPattern)).toBe(false);
        expect(rectangle.getElement().getAttribute('fill')).toBe('#ABCDEF');

        rectangle.texture = {
            url: '/images/second-texture.png',
            width: 1,
            height: 1
        };

        const secondPattern = rectangle.getPattern()!;
        const secondImage = getImage(secondPattern);

        expect(secondPattern).toBeTruthy();
        expect(secondPattern).not.toBe(firstPattern);
        expect(secondPattern.getAttribute('id')).toBe('recreate-rect__texture');
        expect(svgElement.contains(secondPattern)).toBe(true);
        expect(secondPattern.parentNode?.nodeName).toBe('svg');
        expect(secondImage.getAttribute('href')).toBe('/images/second-texture.png');
        expect(secondImage.getAttribute('width')).toBe('120');
        expect(secondImage.getAttribute('height')).toBe('120');
        expect(secondPattern.getAttribute('width')).toBe('120');
        expect(secondPattern.getAttribute('height')).toBe('120');
        expect(secondPattern.getAttribute('patternTransform')).toBe(
            'translate(146.077 220) matrix(0.707107,-0.408248,0.707107,0.408248,0,0) scale(1.224745)'
        );
        expect(rectangle.getElement().getAttribute('fill')).toBe(
            `url(#recreate-rect__texture) #ABCDEF`
        );

        // The recreated texture still reacts to scale changes.
        canvas.scale = 60;

        expect(secondPattern.getAttribute('width')).toBe('60');
        expect(secondPattern.getAttribute('height')).toBe('60');
        expect(secondImage.getAttribute('width')).toBe('60');
        expect(secondImage.getAttribute('height')).toBe('60');
        expect(secondPattern.getAttribute('patternTransform')).toBe(
            'translate(198.0385 190) matrix(0.707107,-0.408248,0.707107,0.408248,0,0) scale(1.224745)'
        );

    });

    it('recreates the pattern through updateTexture after removal', (): void => {

        const path = new IsometricPath({
            texture: { ...texture }
        });

        path.draw(PATH_COMMANDS);
        canvas.addChild(path);

        const firstPattern = path.getPattern()!;

        path.removeTexture();

        expect(svgElement.contains(firstPattern)).toBe(false);
        expect(path.getElement().getAttribute('fill')).toBe('white');

        path.updateTexture({
            url: '/images/recreated-via-update.png',
            width: 2,
            height: 2
        });

        const newPattern = path.getPattern()!;
        const newImage = getImage(newPattern);

        expect(newPattern).not.toBe(firstPattern);
        expect(svgElement.contains(newPattern)).toBe(true);
        expect(newImage.getAttribute('href')).toBe('/images/recreated-via-update.png');
        expect(newPattern.getAttribute('width')).toBe('240');
        expect(newPattern.getAttribute('height')).toBe('240');
        expect(newImage.getAttribute('width')).toBe('240');
        expect(newImage.getAttribute('height')).toBe('240');
        expect(path.getElement().getAttribute('fill')).toBe(`url(#${newPattern.id}) white`);

    });

    it('updates the pattern id and the fill reference when the graphic id changes', (): void => {

        const rectangle = new IsometricRectangle({
            id: 'original-id',
            planeView: PlaneView.TOP,
            height: 1,
            width: 1,
            texture: {
                ...texture,
                pixelated: true
            }
        });

        canvas.addChild(rectangle);

        const pattern = rectangle.getPattern()!;
        const image = getImage(pattern);

        expect(pattern.getAttribute('id')).toBe('original-id__texture');
        expect(rectangle.getElement().getAttribute('fill')).toBe('url(#original-id__texture) white');

        rectangle.id = 'renamed-id';

        expect(rectangle.id).toBe('renamed-id');
        expect(pattern.getAttribute('id')).toBe('renamed-id__texture');
        expect(rectangle.getElement().getAttribute('id')).toBe('renamed-id');
        expect(rectangle.getElement().getAttribute('fill')).toBe('url(#renamed-id__texture) white');
        expect(rectangle.getElement().getAttribute('fill')).not.toContain('original-id');

        // The existing texture content (same nodes and image attributes) is kept.
        expect(rectangle.getPattern()).toBe(pattern);
        expect(pattern.firstChild).toBe(image);
        expect(image.getAttribute('href')).toBe('/images/texture.png');
        expect(image.getAttribute('width')).toBe('120');
        expect(image.getAttribute('height')).toBe('120');
        expect(image.getAttribute('preserveAspectRatio')).toBe('none');
        expect(image.style.imageRendering).toBe('pixelated');
        expect(pattern.getAttribute('patternTransform')).toBe(
            'translate(146.077 220) matrix(0.707107,-0.408248,0.707107,0.408248,0,0) scale(1.224745)'
        );

    });

    it('supports removing the texture by assigning undefined or null to the texture setter and via clearTexture', (): void => {

        const rectangleA = new IsometricRectangle({
            planeView: PlaneView.TOP,
            height: 1,
            width: 1,
            texture: { ...texture }
        });
        canvas.addChild(rectangleA);
        const patternA = rectangleA.getPattern()!;

        rectangleA.texture = undefined;

        expect(rectangleA.texture).toBeUndefined();
        expect(rectangleA.getPattern()).toBeUndefined();
        expect(rectangleA.getElement().getAttribute('fill')).toBe('white');
        expect(svgElement.contains(patternA)).toBe(false);

        const rectangleB = new IsometricRectangle({
            planeView: PlaneView.TOP,
            height: 1,
            width: 1,
            texture: { ...texture }
        });
        canvas.addChild(rectangleB);
        const patternB = rectangleB.getPattern()!;

        rectangleB.clearTexture();

        expect(rectangleB.texture).toBeUndefined();
        expect(rectangleB.getElement().getAttribute('fill')).toBe('white');
        expect(svgElement.contains(patternB)).toBe(false);

        const rectangleC = new IsometricRectangle({
            planeView: PlaneView.TOP,
            height: 1,
            width: 1,
            texture: { ...texture }
        });
        canvas.addChild(rectangleC);
        const patternC = rectangleC.getPattern()!;

        rectangleC.texture = null;

        expect(rectangleC.getPattern()).toBeUndefined();
        expect(rectangleC.getElement().getAttribute('fill')).toBe('white');
        expect(svgElement.contains(patternC)).toBe(false);

    });

    it('recomputes and removes textures of graphics nested inside a group', (): void => {

        const group = new IsometricGroup();

        const rectangle = new IsometricRectangle({
            planeView: PlaneView.TOP,
            height: 1,
            width: 1,
            texture: { ...texture }
        });

        group.addChild(rectangle);
        canvas.addChild(group);

        const pattern = rectangle.getPattern()!;
        const image = getImage(pattern);

        expect(pattern.parentNode?.nodeName).toBe('g');
        expect(group.getElement().contains(pattern)).toBe(true);

        canvas.scale = 60;

        expect(pattern.getAttribute('width')).toBe('60');
        expect(pattern.getAttribute('height')).toBe('60');
        expect(image.getAttribute('width')).toBe('60');
        expect(image.getAttribute('height')).toBe('60');
        expect(pattern.getAttribute('patternTransform')).toBe(
            'translate(198.0385 190) matrix(0.707107,-0.408248,0.707107,0.408248,0,0) scale(1.224745)'
        );

        rectangle.removeTexture();

        expect(rectangle.getElement().getAttribute('fill')).toBe('white');
        expect(group.getElement().contains(pattern)).toBe(false);
        expect(svgElement.contains(pattern)).toBe(false);

        expect((): void => {
            canvas.removeChild(group);
        }).not.toThrow();

    });

});

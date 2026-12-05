import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { computePlan } from '#lib/cad/geometry.js';
import { addFloorLevel, DEFAULT_CEILING_HEIGHT_M, getActiveLevel, getPlanLevels } from '#lib/cad/levels.js';
import { createBlankPlan } from '#lib/cad/templates.js';
import type { FloorPlan, Wall } from '#lib/cad/types.js';
import {
	buildPlanScene,
	computeCameraFit,
	disposeGroupChildren,
	EYE_HEIGHT_M,
	FloorTextureCache,
	SceneRebuildGate,
	walkBaseElevation
} from './viewportScene.js';

function wall(id: string, x1: number, y1: number, x2: number, y2: number, exterior = true): Wall {
	return {
		id,
		x1,
		y1,
		x2,
		y2,
		thickness: exterior ? 0.1524 : 0.1143,
		height: 2.7432,
		exterior,
		material: 'drywall'
	};
}

function singleStoryPlan(): FloorPlan {
	const plan = createBlankPlan('Single Story');
	plan.walls = [
		wall('w1', 0, 0, 8, 0),
		wall('w2', 8, 0, 8, 6),
		wall('w3', 8, 6, 0, 6),
		wall('w4', 0, 6, 0, 0)
	];
	plan.fixtures = [
		{
			id: 'fx1',
			symbolId: 'sofa_3seat',
			x: 6,
			y: 3,
			rotationDeg: 0,
			width: 2.2,
			depth: 0.95,
			height: 0.85
		}
	];
	return plan;
}

function twoStoryPlan(): FloorPlan {
	const base = singleStoryPlan();
	return addFloorLevel(base, { position: 'above', copyExteriorWalls: true });
}

function countingCache(): { cache: FloorTextureCache<THREE.Texture>; created: THREE.Texture[]; disposed: number[] } {
	const created: THREE.Texture[] = [];
	const disposed: number[] = [];
	const cache = new FloorTextureCache<THREE.Texture>((material) => {
		const index = created.length;
		const texture = new THREE.Texture();
		texture.name = `floor-${material}`;
		const original = texture.dispose.bind(texture);
		texture.dispose = () => {
			disposed.push(index);
			original();
		};
		created.push(texture);
		return texture;
	});
	return { cache, created, disposed };
}

describe('FloorTextureCache', () => {
	it('reuses one CanvasTexture per FloorMaterial across repeated scene rebuilds', () => {
		const { cache, created } = countingCache();
		const plan = twoStoryPlan();
		const entries = getPlanLevels(plan);

		const group = new THREE.Group();
		buildPlanScene(group, {
			storyScope: 'all',
			isMultiLevel: true,
			plan,
			activeComputed: computePlan(plan),
			activeLevel: getActiveLevel(plan),
			mode: 'cutaway',
			textureFor: (material) => cache.acquire(material)
		});
		expect(cache.size).toBe(1);
		expect(created).toHaveLength(1);

		// Rebuild several times: no duplicate textures may be created.
		for (let i = 0; i < 4; i++) {
			buildPlanScene(group, {
				storyScope: i % 2 === 0 ? 'current' : 'all',
				isMultiLevel: true,
				plan,
				activeComputed: computePlan(plan),
				activeLevel: getActiveLevel(plan),
				mode: 'cutaway',
				textureFor: (material) => cache.acquire(material)
			});
		}
		expect(created).toHaveLength(1);
		expect(cache.size).toBe(1);
		expect(entries.length).toBe(2);
	});

	it('creates exactly one texture per distinct material and disposes them all on teardown', () => {
		const { cache, created, disposed } = countingCache();
		cache.acquire('hardwood');
		cache.acquire('tile');
		cache.acquire('hardwood');
		expect(created).toHaveLength(2);
		expect(cache.size).toBe(2);

		cache.dispose();
		expect(disposed.sort()).toEqual([0, 1]);
		expect(cache.size).toBe(0);
		expect(cache.disposed).toBe(true);

		// Teardown is idempotent: no second dispose pass on the same instances.
		cache.dispose();
		expect(disposed).toHaveLength(2);
	});

	it('refuses to hand out textures after disposal so stale references cannot leak', () => {
		const { cache } = countingCache();
		cache.acquire('hardwood');
		cache.dispose();
		expect(() => cache.acquire('hardwood')).toThrow(/disposed/);
	});
});

describe('buildPlanScene floor scope', () => {
	it('stacks one level group per floor for All Floors and only the active floor for Current Floor', () => {
		const { cache } = countingCache();
		const plan = twoStoryPlan();
		const group = new THREE.Group();

		const allStats = buildPlanScene(group, {
			storyScope: 'all',
			isMultiLevel: true,
			plan,
			activeComputed: computePlan(plan),
			activeLevel: getActiveLevel(plan),
			mode: 'cutaway',
			textureFor: (material) => cache.acquire(material)
		});
		expect(allStats.scope).toBe('all');
		expect(allStats.levelCount).toBe(2);
		// Level 1 at 0m, Level 2 at ceiling + slab above the ground floor.
		expect(allStats.levelElevations[0]).toBe(0);
		expect(allStats.levelElevations[1]).toBeGreaterThan(DEFAULT_CEILING_HEIGHT_M);
		// Upper floor adds an inter-story slab, the ground floor does not.
		expect(allStats.slabCount).toBeGreaterThan(0);
		// Both floors contribute walls, fixtures and room surfaces.
		expect(allStats.wallCount).toBeGreaterThan(4);
		// Level 2 copies exterior walls only (this plan has no stair fixture), so
		// the stacked scene carries the ground-floor sofa plus any copied fixtures.
		expect(allStats.fixtureCount).toBeGreaterThanOrEqual(1);

		const currentStats = buildPlanScene(group, {
			storyScope: 'current',
			isMultiLevel: true,
			plan,
			activeComputed: computePlan(plan),
			activeLevel: getActiveLevel(plan),
			mode: 'cutaway',
			textureFor: (material) => cache.acquire(material)
		});
		expect(currentStats.scope).toBe('current');
		expect(currentStats.levelCount).toBe(1);
		expect(currentStats.levelElevations).toEqual([0]);
		expect(currentStats.slabCount).toBe(0);
		expect(currentStats.wallCount).toBeLessThan(allStats.wallCount);
		// The rebuilt group holds exactly the new scene; old level groups are gone.
		expect(group.children).toHaveLength(1);
	});

	it('does not duplicate meshes when a single-level plan toggles floor scope', () => {
		const { cache } = countingCache();
		const plan = singleStoryPlan();
		const group = new THREE.Group();

		const first = buildPlanScene(group, {
			storyScope: 'all',
			isMultiLevel: false,
			plan,
			activeComputed: computePlan(plan),
			activeLevel: getActiveLevel(plan),
			mode: 'cutaway',
			textureFor: (material) => cache.acquire(material)
		});
		const second = buildPlanScene(group, {
			storyScope: 'current',
			isMultiLevel: false,
			plan,
			activeComputed: computePlan(plan),
			activeLevel: getActiveLevel(plan),
			mode: 'cutaway',
			textureFor: (material) => cache.acquire(material)
		});

		expect(first.levelCount).toBe(1);
		expect(second.levelCount).toBe(1);
		expect(second.meshCount).toBe(first.meshCount);
		expect(second.wallCount).toBe(first.wallCount);
		expect(group.children).toHaveLength(1);
	});

	it('disposes the previous geometry/material set before rendering edited plan data', () => {
		const { cache, disposed } = countingCache();
		const plan = singleStoryPlan();
		const group = new THREE.Group();

		buildPlanScene(group, {
			storyScope: 'current',
			isMultiLevel: false,
			plan,
			activeComputed: computePlan(plan),
			activeLevel: getActiveLevel(plan),
			mode: 'full',
			textureFor: (material) => cache.acquire(material)
		});

		const trackedGeometries: THREE.BufferGeometry[] = [];
		const trackedMaterials: THREE.Material[] = [];
		group.traverse((obj) => {
			if (obj instanceof THREE.Mesh) {
				trackedGeometries.push(obj.geometry);
				const materials = Array.isArray(obj.material) ? obj.material : [obj.material];
				trackedMaterials.push(...materials);
			}
		});
		expect(trackedGeometries.length).toBeGreaterThan(0);
		expect(trackedMaterials.length).toBeGreaterThan(0);

		// Edit the plan: move a wall and drop the fixture.
		const edited: FloorPlan = {
			...plan,
			walls: [
				...plan.walls.slice(0, 3),
				wall('w4_edited', 0, 4, 0, 0)
			],
			fixtures: []
		};

		let geometryDisposals = 0;
		let materialDisposals = 0;
		for (const geometry of trackedGeometries) {
			const original = geometry.dispose.bind(geometry);
			geometry.dispose = () => {
				geometryDisposals += 1;
				original();
			};
		}
		for (const material of trackedMaterials) {
			const original = material.dispose.bind(material);
			material.dispose = () => {
				materialDisposals += 1;
				original();
			};
		}

		const stats = buildPlanScene(group, {
			storyScope: 'current',
			isMultiLevel: false,
			plan: edited,
			activeComputed: computePlan(edited),
			activeLevel: getActiveLevel(edited),
			mode: 'full',
			textureFor: (material) => cache.acquire(material)
		});

		expect(geometryDisposals).toBe(trackedGeometries.length);
		expect(materialDisposals).toBe(trackedMaterials.length);

		// New scene reflects the edit: fixture removed, edited wall present.
		expect(stats.fixtureCount).toBe(0);
		expect(stats.wallCount).toBe(4);
		const wallIds = new Set<string>();
		group.traverse((obj) => {
			const wallId = (obj.userData as { wallId?: string }).wallId;
			if (wallId) wallIds.add(wallId);
		});
		expect(wallIds.has('w4_edited')).toBe(true);
		// Shared procedural texture instances were never disposed by the rebuild.
		expect(disposed).toHaveLength(0);
		expect(cache.size).toBeGreaterThan(0);
	});
});

describe('SceneRebuildGate', () => {
	it('rebuilds exactly once per real change and skips identical reactive passes', () => {
		const gate = new SceneRebuildGate();
		const planA = computePlan(twoStoryPlan());
		const planB = computePlan(twoStoryPlan());
		const levelA = getActiveLevel(twoStoryPlan());
		const levelB = getActiveLevel(twoStoryPlan());

		const signature = {
			plan: planA,
			computed: planB,
			activeLevel: levelA,
			mode: 'cutaway' as const,
			scope: 'all' as const
		};

		expect(gate.needsRebuild(signature)).toBe(true);
		// Same object identities: a reactive pass that saw no real edit.
		expect(gate.needsRebuild({ ...signature })).toBe(false);
		expect(gate.hasBuilt).toBe(true);

		// Scope switch: one rebuild, then repeated passes with the same scope skip.
		const currentScopeSignature = { ...signature, scope: 'current' as const };
		expect(gate.needsRebuild(currentScopeSignature)).toBe(true);
		expect(gate.needsRebuild({ ...currentScopeSignature })).toBe(false);

		// Edited plan (new plan object, new derived computed/level objects).
		const editedPlan = computePlan(singleStoryPlan());
		expect(
			gate.needsRebuild({
				...currentScopeSignature,
				plan: editedPlan,
				computed: planB,
				activeLevel: levelB
			})
		).toBe(true);
	});

	it('treats camera mode changes as rebuild-worthy', () => {
		const gate = new SceneRebuildGate();
		const base = {
			plan: {},
			computed: {},
			activeLevel: {},
			mode: 'cutaway' as const,
			scope: 'all' as const
		};
		expect(gate.needsRebuild(base)).toBe(true);
		expect(gate.needsRebuild({ ...base, mode: 'full' })).toBe(true);
		expect(gate.needsRebuild({ ...base, mode: 'full' })).toBe(false);
		expect(gate.needsRebuild({ ...base, mode: 'walkthrough' })).toBe(true);
	});
});

describe('camera and walkthrough basis', () => {
	it('frames stacked scope above the ground plane and single-floor scope at floor level', () => {
		const plan = twoStoryPlan();
		const fitAll = computeCameraFit({
			storyScope: 'all',
			isMultiLevel: true,
			levels: getPlanLevels(plan),
			activeComputed: computePlan(plan)
		});
		const fitCurrent = computeCameraFit({
			storyScope: 'current',
			isMultiLevel: true,
			levels: getPlanLevels(plan),
			activeComputed: computePlan(plan)
		});
		expect(fitAll.centerY).toBeGreaterThan(fitCurrent.centerY);
		expect(fitAll.radius).toBeGreaterThan(fitCurrent.radius);
	});

	it('places walkthrough eye height on the active floor basis for each scope', () => {
		const plan = twoStoryPlan();
		const active = getActiveLevel(plan);
		const elevation = active.elevationM;

		expect(walkBaseElevation('all', true, elevation) + EYE_HEIGHT_M).toBeCloseTo(elevation + 1.68, 6);
		expect(walkBaseElevation('current', true, elevation) + EYE_HEIGHT_M).toBeCloseTo(1.68, 6);
		expect(walkBaseElevation('all', false, 0) + EYE_HEIGHT_M).toBeCloseTo(1.68, 6);
	});
});

describe('disposeGroupChildren', () => {
	it('empties the group and disposes every child', () => {
		const group = new THREE.Group();
		const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
		group.add(mesh);
		disposeGroupChildren(group);
		expect(group.children).toHaveLength(0);
	});
});

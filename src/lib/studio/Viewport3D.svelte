<script lang="ts">
	import { onMount } from 'svelte';
	import * as THREE from 'three';
	import type { FloorMaterial } from '#lib/cad/types.js';
	import type { StudioStore } from './store.svelte.js';
	import {
		buildPlanScene,
		computeCameraFit,
		disposeGroupChildren,
		disposeObjectResources,
		EYE_HEIGHT_M,
		FloorTextureCache,
		SceneRebuildGate,
		walkBaseElevation,
		type CameraMode,
		type StoryScope
	} from './viewportScene.js';

	interface Props {
		store: StudioStore;
		onOpenExportModal?: () => void;
	}

	let { store, onOpenExportModal }: Props = $props();

	let containerEl = $state<HTMLDivElement | null>(null);
	let mode = $state<CameraMode>('cutaway');
	let storyScope = $state<StoryScope>('all');

	let renderer: THREE.WebGLRenderer | null = null;
	let scene: THREE.Scene | null = null;
	let camera: THREE.PerspectiveCamera | null = null;
	let planGroup: THREE.Group | null = null;
	let resizeObserver: ResizeObserver | null = null;
	let rafId = 0;
	let mounted = false;
	let destroyed = false;

	// Cached procedural floor textures for this viewport instance only.
	const floorTextures = new FloorTextureCache<THREE.CanvasTexture>(createFloorTexture);

	// Orbit controller state
	let orbitTarget = new THREE.Vector3(0, 0.5, 0);
	let orbitTheta = Math.PI * 0.25;
	let orbitPhi = Math.PI * 0.3;
	let orbitRadius = 18;
	let targetTheta = orbitTheta;
	let targetPhi = orbitPhi;
	let targetRadius = orbitRadius;
	let targetCenter = orbitTarget.clone();

	// Walkthrough controller state
	let walkPos = new THREE.Vector3(0, EYE_HEIGHT_M, 0);
	let walkYaw = 0;
	let walkPitch = -0.05;
	const keysHeld = new Set<string>();

	// Pointer state
	let dragMode: 'none' | 'orbit' | 'pan' | 'look' = 'none';
	let lastPointer = { x: 0, y: 0 };

	// ==================== PROCEDURAL FLOOR TEXTURES ====================

	function createFloorTexture(mat: FloorMaterial): THREE.CanvasTexture {
		const canvas = document.createElement('canvas');
		canvas.width = 256;
		canvas.height = 256;
		const ctx = canvas.getContext('2d')!;

		if (mat === 'hardwood') {
			ctx.fillStyle = '#D9BE9B';
			ctx.fillRect(0, 0, 256, 256);
			const plankH = 32;
			for (let row = 0; row < 8; row++) {
				const shade = row % 2 === 0 ? '#D4B791' : '#DFC6A6';
				ctx.fillStyle = shade;
				ctx.fillRect(0, row * plankH, 256, plankH - 1);
				ctx.strokeStyle = 'rgba(110, 78, 46, 0.22)';
				ctx.lineWidth = 1;
				ctx.beginPath();
				ctx.moveTo(0, row * plankH + 0.5);
				ctx.lineTo(256, row * plankH + 0.5);
				const jointX = ((row * 97) % 200) + 28;
				ctx.moveTo(jointX, row * plankH);
				ctx.lineTo(jointX, (row + 1) * plankH);
				ctx.stroke();
			}
		} else if (mat === 'tile') {
			ctx.fillStyle = '#E6ECF2';
			ctx.fillRect(0, 0, 256, 256);
			ctx.strokeStyle = '#C4CED9';
			ctx.lineWidth = 2;
			const step = 64;
			for (let i = 0; i <= 256; i += step) {
				ctx.beginPath();
				ctx.moveTo(i, 0);
				ctx.lineTo(i, 256);
				ctx.moveTo(0, i);
				ctx.lineTo(256, i);
				ctx.stroke();
			}
		} else if (mat === 'carpet') {
			ctx.fillStyle = '#E2DFDA';
			ctx.fillRect(0, 0, 256, 256);
			ctx.fillStyle = 'rgba(130, 125, 118, 0.08)';
			for (let y = 0; y < 256; y += 4) {
				for (let x = (y % 8) / 2; x < 256; x += 8) {
					ctx.fillRect(x, y, 3, 2);
				}
			}
		} else if (mat === 'stone') {
			ctx.fillStyle = '#D5D1C8';
			ctx.fillRect(0, 0, 256, 256);
			ctx.strokeStyle = '#B8B3A8';
			ctx.lineWidth = 2;
			ctx.strokeRect(2, 2, 124, 124);
			ctx.strokeRect(130, 2, 124, 124);
			ctx.strokeRect(2, 130, 124, 124);
			ctx.strokeRect(130, 130, 124, 124);
		} else if (mat === 'grass') {
			ctx.fillStyle = '#C8D9BD';
			ctx.fillRect(0, 0, 256, 256);
			ctx.fillStyle = 'rgba(85, 125, 70, 0.1)';
			for (let i = 0; i < 180; i++) {
				ctx.fillRect((i * 53) % 256, (i * 97) % 256, 2, 6);
			}
		} else {
			// concrete
			ctx.fillStyle = '#D6D9DE';
			ctx.fillRect(0, 0, 256, 256);
			ctx.fillStyle = 'rgba(90, 96, 106, 0.06)';
			for (let i = 0; i < 120; i++) {
				ctx.fillRect((i * 67) % 256, (i * 43) % 256, 8, 8);
			}
		}

		const tex = new THREE.CanvasTexture(canvas);
		tex.wrapS = THREE.RepeatWrapping;
		tex.wrapT = THREE.RepeatWrapping;
		tex.repeat.set(0.5, 0.5);
		tex.colorSpace = THREE.SRGBColorSpace;
		return tex;
	}

	/** Guards against redundant rebuilds when a reactive pass changes nothing. */
	const rebuildGate = new SceneRebuildGate();

	// ==================== SCENE DISPOSAL & REBUILD ====================

	function rebuildScene(): void {
		if (!planGroup || destroyed) return;
		buildPlanScene(planGroup, {
			storyScope,
			isMultiLevel: store.isMultiLevel,
			plan: store.plan,
			activeComputed: store.computed,
			activeLevel: store.activeLevel,
			mode,
			textureFor: (material) => floorTextures.acquire(material)
		});
	}

	// ==================== CAMERA HELPERS ====================

	function applyCameraFit(): void {
		const fit = computeCameraFit({
			storyScope,
			isMultiLevel: store.isMultiLevel,
			levels: store.levels,
			activeComputed: store.computed
		});
		targetCenter.set(fit.centerX, fit.centerY, fit.centerZ);
		targetTheta = fit.theta;
		targetPhi = fit.phi;
		targetRadius = fit.radius;
	}

	/** Walkthrough eye height for the floor currently rendered by this scope. */
	function activeWalkBaseElevation(scope: StoryScope): number {
		return walkBaseElevation(scope, store.isMultiLevel, store.activeLevel.elevationM);
	}

	function syncWalkthroughHeight(scope: StoryScope): void {
		walkPos.y = activeWalkBaseElevation(scope) + EYE_HEIGHT_M;
	}

	function resetIsoView(): void {
		applyCameraFit();
		if (mode === 'walkthrough') {
			mode = 'cutaway';
		}
	}

	function setStoryScope(next: StoryScope): void {
		if (storyScope === next) {
			// Nothing to rebuild, but make sure the camera/walk basis matches the
			// already-selected scope when the user re-clicks the active toggle.
			if (mode === 'walkthrough') syncWalkthroughHeight(next);
			return;
		}
		storyScope = next;
		if (mode === 'walkthrough') {
			syncWalkthroughHeight(next);
		} else {
			applyCameraFit();
		}
	}

	function setCameraMode(next: CameraMode): void {
		if (mode === next) return;
		mode = next;
		if (next === 'walkthrough') {
			const firstRoom = store.computed.rooms[0];
			const b = store.computed.bounds;
			walkPos.set(
				firstRoom ? firstRoom.centroid.x : b.centerX,
				activeWalkBaseElevation(storyScope) + EYE_HEIGHT_M,
				firstRoom ? firstRoom.centroid.y : b.centerY
			);
			walkYaw = 0;
			walkPitch = -0.04;
		}
	}

	export function captureSnapshot(
		widthPx = 3840,
		heightPx = 2160,
		watermarked = false
	): string {
		if (!renderer || !scene || !camera) return '';
		const prevSize = new THREE.Vector2();
		renderer.getSize(prevSize);
		const prevDpr = renderer.getPixelRatio();
		const prevAspect = camera.aspect;

		// Clamp snapshot dimensions for WebGL max texture limits
		const maxDim = Math.min(renderer.capabilities.maxTextureSize || 4096, 3840);
		const scale = Math.min(1, maxDim / Math.max(widthPx, heightPx));
		const rw = Math.round(widthPx * scale);
		const rh = Math.round(heightPx * scale);

		renderer.setPixelRatio(1);
		renderer.setSize(rw, rh, false);
		camera.aspect = rw / rh;
		camera.updateProjectionMatrix();
		renderer.render(scene, camera);

		const out = document.createElement('canvas');
		out.width = rw;
		out.height = rh;
		const ctx = out.getContext('2d');
		if (ctx) {
			ctx.drawImage(renderer.domElement, 0, 0, rw, rh);
			if (watermarked) {
				ctx.save();
				ctx.translate(rw / 2, rh / 2);
				ctx.rotate(-Math.PI / 6);
				const fs = Math.max(28, Math.round(Math.min(rw, rh) * 0.042));
				ctx.font = `700 ${fs}px "Space Grotesk", "Inter", sans-serif`;
				ctx.fillStyle = 'rgba(180, 83, 9, 0.16)';
				ctx.textAlign = 'center';
				ctx.textBaseline = 'middle';
				for (let y = -rh; y <= rh; y += fs * 5) {
					for (let x = -rw; x <= rw; x += fs * 14) {
						ctx.fillText('TRUEDRAFT CAD · 3D PREVIEW', x, y);
					}
				}
				ctx.restore();
			}
		}

		// Restore live viewport
		renderer.setPixelRatio(prevDpr);
		renderer.setSize(prevSize.x, prevSize.y, false);
		camera.aspect = prevAspect;
		camera.updateProjectionMatrix();
		renderer.render(scene, camera);

		return out.toDataURL('image/png');
	}

	// ==================== POINTER & KEYBOARD CONTROLS ====================

	function onPointerDown(e: PointerEvent): void {
		lastPointer = { x: e.clientX, y: e.clientY };
		if (mode === 'walkthrough') {
			dragMode = 'look';
		} else if (e.button === 2 || e.shiftKey) {
			dragMode = 'pan';
		} else {
			dragMode = 'orbit';
		}
		(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
	}

	function onPointerMove(e: PointerEvent): void {
		if (dragMode === 'none') return;
		const dx = e.clientX - lastPointer.x;
		const dy = e.clientY - lastPointer.y;
		lastPointer = { x: e.clientX, y: e.clientY };

		if (dragMode === 'look') {
			walkYaw -= dx * 0.0045;
			walkPitch = Math.max(-1.1, Math.min(1.1, walkPitch - dy * 0.0045));
		} else if (dragMode === 'orbit') {
			targetTheta -= dx * 0.007;
			targetPhi = Math.max(0.14, Math.min(Math.PI * 0.48, targetPhi - dy * 0.006));
		} else if (dragMode === 'pan' && camera) {
			const panSpeed = targetRadius * 0.0014;
			const forward = new THREE.Vector3();
			camera.getWorldDirection(forward);
			forward.y = 0;
			forward.normalize();
			const right = new THREE.Vector3().crossVectors(forward, THREE.Object3D.DEFAULT_UP).normalize();
			targetCenter.addScaledVector(right, -dx * panSpeed);
			targetCenter.addScaledVector(forward, dy * panSpeed);
		}
	}

	function onPointerUp(e: PointerEvent): void {
		dragMode = 'none';
		const el = e.currentTarget as HTMLElement;
		if (el.hasPointerCapture(e.pointerId)) {
			el.releasePointerCapture(e.pointerId);
		}
	}

	function onWheel(e: WheelEvent): void {
		e.preventDefault();
		if (mode === 'walkthrough') {
			const dir = new THREE.Vector3(-Math.sin(walkYaw), 0, -Math.cos(walkYaw));
			walkPos.addScaledVector(dir, e.deltaY < 0 ? 0.6 : -0.6);
		} else {
			const factor = e.deltaY > 0 ? 1.1 : 0.91;
			targetRadius = Math.max(3, Math.min(85, targetRadius * factor));
		}
	}

	function onKeyDown(e: KeyboardEvent): void {
		if (e.target instanceof HTMLElement && ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) {
			return;
		}
		keysHeld.add(e.key.toLowerCase());
	}

	function onKeyUp(e: KeyboardEvent): void {
		keysHeld.delete(e.key.toLowerCase());
	}

	function handleResize(): void {
		if (!renderer || !camera || !containerEl) return;
		const nw = Math.max(100, Math.floor(containerEl.clientWidth));
		const nh = Math.max(100, Math.floor(containerEl.clientHeight));
		camera.aspect = nw / nh;
		camera.updateProjectionMatrix();
		renderer.setSize(nw, nh);
	}

	// ==================== LIFECYCLE ====================

	function disposeRenderer(): void {
		if (!renderer) return;
		const el = renderer.domElement;
		renderer.dispose();
		el.remove();
		renderer = null;
	}

	function teardown(): void {
		if (destroyed) return;
		destroyed = true;
		mounted = false;
		cancelAnimationFrame(rafId);
		rafId = 0;
		resizeObserver?.disconnect();
		resizeObserver = null;
		if (typeof window !== 'undefined') {
			window.removeEventListener('keydown', onKeyDown);
			window.removeEventListener('keyup', onKeyUp);
		}
		if (containerEl) containerEl.removeEventListener('wheel', onWheel);
		if (planGroup) {
			disposeGroupChildren(planGroup);
			planGroup = null;
		}
		// All procedural floor textures are owned by this viewport: release them
		// together with the geometry so the cache ends empty.
		floorTextures.dispose();
		// Ground plane & grid geometry/materials are not part of planGroup.
		if (scene) disposeObjectResources(scene);
		disposeRenderer();
		scene = null;
		camera = null;
	}

	onMount(() => {
		if (!containerEl) return;

		scene = new THREE.Scene();
		scene.background = new THREE.Color('#EDF1F5');
		scene.fog = new THREE.Fog('#EDF1F5', 45, 115);

		const w = Math.max(200, containerEl.clientWidth);
		const h = Math.max(200, containerEl.clientHeight);
		camera = new THREE.PerspectiveCamera(45, w / h, 0.1, 200);

		renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
		renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
		renderer.setSize(w, h);
		renderer.shadowMap.enabled = true;
		renderer.shadowMap.type = THREE.PCFSoftShadowMap;
		renderer.toneMapping = THREE.ACESFilmicToneMapping;
		renderer.toneMappingExposure = 1.05;
		containerEl.appendChild(renderer.domElement);

		// Studio daylight lighting
		const hemi = new THREE.HemisphereLight(0xf8fafc, 0xd8dde4, 0.95);
		scene.add(hemi);

		const sun = new THREE.DirectionalLight(0xfff8ee, 1.18);
		sun.position.set(18, 28, 16);
		sun.castShadow = true;
		sun.shadow.mapSize.set(2048, 2048);
		sun.shadow.camera.near = 2;
		sun.shadow.camera.far = 90;
		const d = 24;
		sun.shadow.camera.left = -d;
		sun.shadow.camera.right = d;
		sun.shadow.camera.top = d;
		sun.shadow.camera.bottom = -d;
		sun.shadow.bias = -0.0005;
		scene.add(sun);

		const fill = new THREE.DirectionalLight(0xdbeafe, 0.35);
		fill.position.set(-14, 12, -16);
		scene.add(fill);

		// Ground plane & subtle architectural grid
		const ground = new THREE.Mesh(
			new THREE.PlaneGeometry(160, 160),
			new THREE.MeshStandardMaterial({ color: '#E4E7EC', roughness: 0.95 })
		);
		ground.rotation.x = -Math.PI / 2;
		ground.position.y = -0.005;
		ground.receiveShadow = true;
		scene.add(ground);

		const grid = new THREE.GridHelper(80, 80, 0xcbd2dc, 0xd8dde4);
		grid.position.y = 0.001;
		scene.add(grid);

		planGroup = new THREE.Group();
		scene.add(planGroup);

		applyCameraFit();
		orbitTheta = targetTheta;
		orbitPhi = targetPhi;
		orbitRadius = targetRadius;
		orbitTarget.copy(targetCenter);
		// Register the mount-time build so the first reactive pass (which repeats
		// the same inputs) does not rebuild the scene a second time.
		rebuildGate.needsRebuild({
			plan: store.plan,
			computed: store.computed,
			activeLevel: store.activeLevel,
			mode,
			scope: storyScope
		});
		rebuildScene();
		mounted = true;

		resizeObserver = new ResizeObserver(handleResize);
		resizeObserver.observe(containerEl);

		const el = containerEl;
		el.addEventListener('wheel', onWheel, { passive: false });
		window.addEventListener('keydown', onKeyDown);
		window.addEventListener('keyup', onKeyUp);

		let lastTime = performance.now();
		const animate = (now: number) => {
			if (destroyed) return;
			rafId = requestAnimationFrame(animate);
			const dt = Math.min(0.05, (now - lastTime) / 1000);
			lastTime = now;

			if (!camera || !renderer || !scene) return;

			if (mode === 'walkthrough') {
				const speed = 3.2 * dt;
				const forward = new THREE.Vector3(-Math.sin(walkYaw), 0, -Math.cos(walkYaw));
				const right = new THREE.Vector3(Math.cos(walkYaw), 0, -Math.sin(walkYaw));
				if (keysHeld.has('w') || keysHeld.has('arrowup')) walkPos.addScaledVector(forward, speed);
				if (keysHeld.has('s') || keysHeld.has('arrowdown')) walkPos.addScaledVector(forward, -speed);
				if (keysHeld.has('d') || keysHeld.has('arrowright')) walkPos.addScaledVector(right, speed);
				if (keysHeld.has('a') || keysHeld.has('arrowleft')) walkPos.addScaledVector(right, -speed);

				camera.position.copy(walkPos);
				const lookTarget = new THREE.Vector3(
					walkPos.x - Math.sin(walkYaw) * Math.cos(walkPitch),
					walkPos.y + Math.sin(walkPitch),
					walkPos.z - Math.cos(walkYaw) * Math.cos(walkPitch)
				);
				camera.lookAt(lookTarget);
			} else {
				const damp = 1 - Math.exp(-10 * dt);
				orbitTheta += (targetTheta - orbitTheta) * damp;
				orbitPhi += (targetPhi - orbitPhi) * damp;
				orbitRadius += (targetRadius - orbitRadius) * damp;
				orbitTarget.lerp(targetCenter, damp);

				camera.position.set(
					orbitTarget.x + orbitRadius * Math.sin(orbitPhi) * Math.sin(orbitTheta),
					orbitTarget.y + orbitRadius * Math.cos(orbitPhi),
					orbitTarget.z + orbitRadius * Math.sin(orbitPhi) * Math.cos(orbitTheta)
				);
				camera.lookAt(orbitTarget);
			}

			renderer.render(scene, camera);
		};
		rafId = requestAnimationFrame(animate);

		return teardown;
	});

	// Rebuild 3D geometry whenever the plan, computed rooms, camera mode, or
	// story scope changes. Each run disposes the previous meshes/materials and
	// reuses the cached per-material floor textures.
	$effect(() => {
		// Track every dependency that affects the rendered scene.
		const _plan = store.plan;
		const _computed = store.computed;
		const _multi = store.isMultiLevel;
		const _level = store.activeLevel;
		const _mode = mode;
		const _scope = storyScope;
		void [_plan, _computed, _multi, _level, _mode, _scope];
		if (!mounted) return;
		if (
			rebuildGate.needsRebuild({
				plan: store.plan,
				computed: store.computed,
				activeLevel: store.activeLevel,
				mode,
				scope: storyScope
			})
		) {
			rebuildScene();
		}
		if (mode === 'walkthrough') {
			syncWalkthroughHeight(storyScope);
		}
	});
</script>

<div
	class="viewport-3d"
	bind:this={containerEl}
	role="application"
	aria-label="3D Architectural Viewport"
	onpointerdown={onPointerDown}
	onpointermove={onPointerMove}
	onpointerup={onPointerUp}
	oncontextmenu={(e) => e.preventDefault()}
>
	<div
		class="hud-top-right"
		role="toolbar"
		aria-label="3D view controls"
		tabindex="-1"
		onpointerdown={(e) => e.stopPropagation()}
	>
		<div class="mode-group">
			<button
				type="button"
				class:active={mode === 'cutaway'}
				onclick={() => setCameraMode('cutaway')}
			>
				Cutaway
			</button>
			<button
				type="button"
				class:active={mode === 'full'}
				onclick={() => setCameraMode('full')}
			>
				Full Walls
			</button>
			<button
				type="button"
				class:active={mode === 'walkthrough'}
				onclick={() => setCameraMode('walkthrough')}
			>
				Walkthrough (WASD)
			</button>
		</div>
		{#if store.isMultiLevel}
			<div class="mode-group" role="group" aria-label="3D story scope">
				<button
					type="button"
					class:active={storyScope === 'all'}
					onclick={() => setStoryScope('all')}
				>
					All Floors ({store.levels.length})
				</button>
				<button
					type="button"
					class:active={storyScope === 'current'}
					onclick={() => setStoryScope('current')}
				>
					Current Floor
				</button>
			</div>
		{/if}
		<button type="button" class="reset-btn" onclick={resetIsoView} title="Reset isometric camera">
			Iso Reset
		</button>
		{#if onOpenExportModal}
			<button
				type="button"
				class="export-cta-btn"
				onclick={onOpenExportModal}
				title={store.license.licensed ? 'Export 4K 3D render' : 'Save 4K render or Blueprint PDF'}
			>
				{store.license.licensed ? 'Save 4K PNG' : 'Save 4K / Blueprint →'}
			</button>
		{/if}
	</div>

	<div class="hud-bottom-left">
		{#if mode === 'walkthrough'}
			WASD / Arrows to walk · Drag to look around
		{:else}
			Drag to orbit · Right-drag or Shift+drag to pan · Scroll to zoom
		{/if}
	</div>
</div>

<style>
	.viewport-3d {
		position: relative;
		width: 100%;
		height: 100%;
		overflow: hidden;
		overscroll-behavior: none;
		background: #edf1f5;
		user-select: none;
		touch-action: none;
	}

	.hud-top-right {
		position: absolute;
		top: 12px;
		right: 12px;
		display: flex;
		align-items: center;
		justify-content: flex-end;
		flex-wrap: wrap;
		gap: 8px;
		z-index: 10;
	}

	.mode-group {
		display: flex;
		background: rgba(255, 255, 255, 0.94);
		border: 1px solid #dcdfe4;
		border-radius: 4px;
		overflow: hidden;
	}

	.mode-group button,
	.reset-btn {
		appearance: none;
		border: none;
		background: transparent;
		color: #111418;
		font-family: 'Inter', system-ui, sans-serif;
		font-size: 11.5px;
		font-weight: 500;
		padding: 6px 10px;
		cursor: pointer;
	}

	.mode-group button + button {
		border-left: 1px solid #dcdfe4;
	}

	.mode-group button:hover,
	.reset-btn:hover {
		background: #f0f4ff;
		color: #1d4ed8;
	}

	.mode-group button.active {
		background: #1d4ed8;
		color: #ffffff;
	}

	.reset-btn {
		background: rgba(255, 255, 255, 0.94);
		border: 1px solid #dcdfe4;
		border-radius: 4px;
	}

	.export-cta-btn {
		appearance: none;
		background: #1d4ed8;
		border: 1px solid #1d4ed8;
		border-radius: 4px;
		color: #ffffff;
		font-family: 'Inter', system-ui, sans-serif;
		font-size: 11.5px;
		font-weight: 600;
		padding: 6px 11px;
		cursor: pointer;
		white-space: nowrap;
		transition: background 120ms ease, border-color 120ms ease;
	}

	.export-cta-btn:hover {
		background: #1e40af;
		border-color: #1e40af;
	}

	.hud-bottom-left {
		position: absolute;
		left: 12px;
		bottom: 10px;
		padding: 4px 10px;
		background: rgba(255, 255, 255, 0.92);
		border: 1px solid #dcdfe4;
		border-radius: 4px;
		font-family: 'Inter', system-ui, sans-serif;
		font-size: 11px;
		color: #525b66;
		pointer-events: none;
	}
</style>

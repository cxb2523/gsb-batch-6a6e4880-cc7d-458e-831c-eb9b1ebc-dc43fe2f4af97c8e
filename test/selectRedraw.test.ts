// Re-application of the shared selection (prism.shared[select]) on every
// redraw of the four SVG chart types Prism draws itself: calendar, map,
// sankey and graph. The runtime redraws these charts when a shared key
// changes (locally or via the host broadcast to sibling blocks), when the
// theme switches and when the data refreshes; each redraw must land the
// current selection on the fresh elements – is-selected on the match, the
// other same-kind elements faded – restore everything on clear, move the
// highlight when the selection switches without stacking, and stay in sync
// across charts sharing one select key.
//
// Runs in Node's test runner with a minimal DOM standing in for the block's
// document (the runtime modules only use createElement(NS), appendChild,
// setAttribute/classList, addEventListener and querySelectorAll).

import { test } from "node:test";
import assert from "node:assert/strict";
import { ChartSpec, resolveFilter } from "../src/runtime/chartSpec";
import {
	Cell,
	SELECTION_FADE,
	SvgChartDeps,
	SvgColors,
	applySelection,
	calendarItems,
	filtered,
	renderCalendar,
	renderMap,
	selectionOf,
} from "../src/runtime/svgCharts";
import { renderSankey } from "../src/runtime/sankey";
import { renderGraph } from "../src/runtime/graph";

/* ------------------------------------------------------------- DOM shim */

const SVGNS = "http://www.w3.org/2000/svg";
const HTMLNS = "http://www.w3.org/1999/xhtml";

class ClassList {
	private set = new Set<string>();
	add(...cs: string[]) {
		for (const c of cs) if (c) this.set.add(c);
	}
	remove(...cs: string[]) {
		for (const c of cs) this.set.delete(c);
	}
	contains(c: string) {
		return this.set.has(c);
	}
	toggle(c: string, force?: boolean) {
		const on = force === undefined ? !this.set.has(c) : force;
		if (on) this.set.add(c);
		else this.set.delete(c);
		return on;
	}
	fromString(v: string) {
		this.set = new Set(v.split(/\s+/).filter(Boolean));
	}
	toString() {
		return [...this.set].join(" ");
	}
}

class ShimElement {
	tagName: string;
	namespaceURI: string;
	nodeType = 1;
	children: ShimElement[] = [];
	parentElement: ShimElement | null = null;
	classList = new ClassList();
	style = { setProperty: () => {}, removeProperty: () => {} };
	private attrs = new Map<string, string>();
	private listeners = new Map<string, Array<(e: unknown) => void>>();
	private text = "";

	constructor(tag: string, ns: string) {
		this.tagName = tag.toUpperCase();
		this.namespaceURI = ns;
	}

	get className() {
		return this.classList.toString();
	}
	set className(v: string) {
		this.classList.fromString(v);
	}
	get firstElementChild(): ShimElement | null {
		return this.children[0] ?? null;
	}
	get lastElementChild(): ShimElement | null {
		return this.children[this.children.length - 1] ?? null;
	}
	get textContent(): string {
		return this.text + this.children.map((c) => c.textContent).join("");
	}
	set textContent(v: string) {
		this.children = [];
		this.text = String(v ?? "");
	}
	appendChild<T extends ShimElement>(c: T): T {
		c.parentElement = this;
		this.children.push(c);
		return c;
	}
	replaceChildren(...nodes: ShimElement[]) {
		for (const c of this.children) c.parentElement = null;
		this.children = [];
		for (const n of nodes) this.appendChild(n);
	}
	setAttribute(k: string, v: string | number) {
		if (k === "class") this.classList.fromString(String(v));
		else this.attrs.set(k, String(v));
	}
	getAttribute(k: string): string | null {
		if (k === "class") return this.classList.toString() || null;
		return this.attrs.has(k) ? (this.attrs.get(k) as string) : null;
	}
	hasAttribute(k: string) {
		return this.getAttribute(k) !== null;
	}
	removeAttribute(k: string) {
		this.attrs.delete(k);
	}
	addEventListener(t: string, fn: (e: unknown) => void) {
		const list = this.listeners.get(t) ?? [];
		list.push(fn);
		this.listeners.set(t, list);
	}
	dispatch(t: string, event: unknown = {}) {
		for (const fn of this.listeners.get(t) ?? []) fn(event);
	}
	private *walk(): Generator<ShimElement> {
		for (const c of this.children) {
			yield c;
			yield* c.walk();
		}
	}
	matchesSelector(s: string): boolean {
		if (s.startsWith(".")) return this.classList.contains(s.slice(1));
		if (s.startsWith("#")) return this.getAttribute("id") === s.slice(1);
		if (s.startsWith("[") && s.endsWith("]")) return this.hasAttribute(s.slice(1, -1));
		return this.tagName.toLowerCase() === s.toLowerCase();
	}
	querySelectorAll(sel: string): ShimElement[] {
		const sels = sel.split(",").map((s) => s.trim());
		return [...this.walk()].filter((el) => sels.some((s) => el.matchesSelector(s)));
	}
	querySelector(sel: string): ShimElement | null {
		return this.querySelectorAll(sel)[0] ?? null;
	}
}

const documentShim = {
	createElement: (tag: string) => new ShimElement(tag, HTMLNS),
	createElementNS: (_ns: string, tag: string) => new ShimElement(tag, SVGNS),
};
(globalThis as Record<string, unknown>).document = documentShim;

/* ------------------------------------------------------------- factories */

const COLORS: SvgColors = {
	levels: ["#eeeeee", "#l1", "#l2", "#l3", "#l4"],
	palette: ["#p1", "#p2", "#p3"],
	text: "#888888",
	strong: "#222222",
	stroke: "#ffffff",
	font: "sans-serif",
};
/** The same chart after a theme switch: other resolved colors, same shape. */
const COLORS_DARK: SvgColors = {
	levels: ["#222222", "#d1", "#d2", "#d3", "#d4"],
	palette: ["#q1", "#q2", "#q3"],
	text: "#aaaaaa",
	strong: "#eeeeee",
	stroke: "#111111",
	font: "sans-serif",
};

function makeDeps(selected: unknown, colors: SvgColors = COLORS, onSelect?: (value: unknown) => void): SvgChartDeps {
	return {
		locale: "en",
		colors,
		selected,
		select: (value) => onSelect?.(value),
		openNote: () => {},
		locate: () => null,
	};
}

function container(): ShimElement {
	return documentShim.createElement("div");
}

/** The one element carrying is-selected below root, or null (fails on stacking). */
function selectedEl(root: ShimElement): ShimElement | null {
	const all = root.querySelectorAll(".is-selected");
	assert.ok(all.length <= 1, `at most one is-selected, got ${all.length}`);
	return all[0] ?? null;
}

function withOpacity(root: ShimElement): ShimElement[] {
	return root.querySelectorAll("[opacity]");
}

function titleOf(el: ShimElement | null | undefined): string {
	return el?.querySelector("title")?.textContent ?? "";
}

/** Minimal emitter standing in for the prelude's prism.shared store + listeners. */
function sharedStore() {
	const shared: Record<string, unknown> = {};
	const listeners = new Set<(all: Record<string, unknown>, key?: string) => void>();
	return {
		get: () => ({ ...shared }),
		set(key: string, value: unknown) {
			shared[key] = value;
			for (const cb of listeners) cb({ ...shared }, key);
		},
		delete(key: string) {
			delete shared[key];
			for (const cb of listeners) cb({ ...shared }, key);
		},
		onChange(cb: (all: Record<string, unknown>, key?: string) => void) {
			listeners.add(cb);
			return () => listeners.delete(cb);
		},
	};
}

/* ------------------------------------------------------------- selection */

test("selectionOf: the select key's value as text; null without select or a value", () => {
	assert.equal(selectionOf({ select: "k" }, "2026-01-02"), "2026-01-02");
	assert.equal(selectionOf({ select: "k" }, 5), "5");
	assert.equal(selectionOf({ select: "k" }, true), "true");
	assert.equal(selectionOf({ select: "k" }, undefined), null);
	assert.equal(selectionOf({ select: "k" }, null), null);
	assert.equal(selectionOf({}, "x"), null);
	assert.equal(selectionOf({ select: "" }, "x"), null);
});

test("applySelection: selects and fades, switches without stacking, clears, keeps foreign fades", () => {
	const svg = documentShim.createElementNS(SVGNS, "svg") as unknown as SVGSVGElement;
	const cell = (key: string): Cell => {
		const el = (svg as unknown as ShimElement).appendChild(documentShim.createElementNS(SVGNS, "rect"));
		el.setAttribute("class", "day");
		return { el: el as unknown as SVGElement, key, item: { key, value: 1, rows: [] }, label: key };
	};
	const cells = [cell("a"), cell("b"), cell("c")];
	const spec: ChartSpec = { select: "k" };

	applySelection(svg, cells, spec, "a");
	assert.ok(cells[0].el.classList.contains("is-selected"));
	assert.equal(cells[0].el.getAttribute("opacity"), null);
	assert.equal(cells[1].el.getAttribute("opacity"), SELECTION_FADE);
	assert.equal(cells[2].el.getAttribute("opacity"), SELECTION_FADE);

	// Switching on the same SVG: the old highlight is cleared and the fade moves.
	applySelection(svg, cells, spec, "b");
	assert.ok(!cells[0].el.classList.contains("is-selected"));
	assert.ok(cells[1].el.classList.contains("is-selected"));
	assert.equal((svg as unknown as ShimElement).querySelectorAll(".is-selected").length, 1);
	assert.equal(cells[0].el.getAttribute("opacity"), SELECTION_FADE);
	assert.equal(cells[1].el.getAttribute("opacity"), null);
	assert.equal(cells[2].el.getAttribute("opacity"), SELECTION_FADE);

	// Clearing: every mark is restored (no class, no selection fade).
	applySelection(svg, cells, spec, undefined);
	assert.equal((svg as unknown as ShimElement).querySelectorAll(".is-selected").length, 0);
	assert.equal(withOpacity(svg as unknown as ShimElement).length, 0);

	// A fade the chart set for another reason (e.g. a done row at 0.45) survives.
	cells[0].el.setAttribute("opacity", "0.45");
	applySelection(svg, cells, spec, null);
	assert.equal(cells[0].el.getAttribute("opacity"), "0.45");
	assert.equal(cells[1].el.getAttribute("opacity"), null);
});

test("applySelection: a value matching no cell fades every same-kind mark and selects none", () => {
	const svg = documentShim.createElementNS(SVGNS, "svg") as unknown as SVGSVGElement;
	const cells: Cell[] = ["a", "b"].map((key) => {
		const el = (svg as unknown as ShimElement).appendChild(documentShim.createElementNS(SVGNS, "rect"));
		el.setAttribute("class", "node");
		return { el: el as unknown as SVGElement, key, item: { key, value: 1, rows: [] }, label: key };
	});
	applySelection(svg, cells, { select: "k" }, "missing");
	assert.equal((svg as unknown as ShimElement).querySelectorAll(".is-selected").length, 0);
	assert.equal(cells[0].el.getAttribute("opacity"), SELECTION_FADE);
	assert.equal(cells[1].el.getAttribute("opacity"), SELECTION_FADE);
});

/* ------------------------------------------------------------- calendar */

const calRows = [
	{ day: "2026-01-01", genre: "A", n: 1 },
	{ day: "2026-01-02", genre: "B", n: 2 },
	{ day: "2026-01-03", genre: "A", n: 3 },
];
const calSpec: ChartSpec = { type: "calendar", x: "day", y: "n", select: "day" };

test("calendar: redraw after a shared change selects the day and fades the rest; clearing restores", () => {
	const box = container();
	renderCalendar(box as unknown as HTMLElement, calSpec, calRows, makeDeps(undefined));
	assert.equal(selectedEl(box), null);
	assert.equal(withOpacity(box).length, 0);

	// The shared value changed -> the runtime redraws; the new SVG carries it.
	renderCalendar(box as unknown as HTMLElement, calSpec, calRows, makeDeps("2026-01-02"));
	const sel = selectedEl(box);
	assert.ok(titleOf(sel).includes("Jan 2, 2026"));
	assert.equal(sel?.getAttribute("opacity"), null);
	const days = box.querySelectorAll(".day");
	assert.equal(days.length, 365); // every day of 2026 is drawn
	for (const d of days) if (d !== sel) assert.equal(d.getAttribute("opacity"), SELECTION_FADE);

	// Another value: the highlight moves onto the new element, nothing stacks.
	renderCalendar(box as unknown as HTMLElement, calSpec, calRows, makeDeps("2026-01-03"));
	assert.ok(titleOf(selectedEl(box)).includes("Jan 3, 2026"));
	assert.equal(box.querySelectorAll(".is-selected").length, 1);
	for (const d of box.querySelectorAll(".day")) {
		if (d.classList.contains("is-selected")) assert.equal(d.getAttribute("opacity"), null);
		else assert.equal(d.getAttribute("opacity"), SELECTION_FADE);
	}

	// Cleared key -> all cells restored.
	renderCalendar(box as unknown as HTMLElement, calSpec, calRows, makeDeps(undefined));
	assert.equal(selectedEl(box), null);
	assert.equal(withOpacity(box).length, 0);
});

test("calendar: a redraw after a theme switch re-colors and re-selects by the current shared value", () => {
	const box = container();
	renderCalendar(box as unknown as HTMLElement, calSpec, calRows, makeDeps("2026-01-02", COLORS));
	const before = selectedEl(box);
	const fillBefore = before?.getAttribute("fill");

	// Theme switch: the runtime rebuilds with resolved theme colors; the
	// selection is re-applied to the fresh elements, never inherited inline.
	renderCalendar(box as unknown as HTMLElement, calSpec, calRows, makeDeps("2026-01-02", COLORS_DARK));
	const after = selectedEl(box);
	assert.ok(after);
	assert.notEqual(after, before, "the redraw replaces the elements");
	assert.notEqual(after?.getAttribute("fill"), fillBefore, "new theme colors land on the selected cell");
	assert.equal(after?.getAttribute("opacity"), null);
	assert.equal(box.querySelectorAll(".prism-svgchart").length, 1, "no leftover root of the old draw");
	for (const el of withOpacity(box)) assert.equal(el.getAttribute("opacity"), SELECTION_FADE);
	for (const d of box.querySelectorAll(".day")) {
		const expectedFill = d.classList.contains("is-selected") ? COLORS_DARK.levels[3] : d.getAttribute("fill");
		assert.ok(expectedFill?.startsWith("#d") || expectedFill === COLORS_DARK.levels[0]);
	}
});

test("calendar: a click on a cell reports its day key to prism.shared[select]", () => {
	const box = container();
	const picked: unknown[] = [];
	renderCalendar(box as unknown as HTMLElement, calSpec, calRows, makeDeps(undefined, COLORS, (v) => picked.push(v)));
	const target = box.querySelectorAll(".day").find((d) => titleOf(d).includes("Jan 2, 2026"));
	assert.ok(target);
	target?.dispatch("click");
	assert.deepEqual(picked, ["2026-01-02"]);
});

/* ------------------------------------------------------------------ map */

const GEO = {
	type: "FeatureCollection",
	features: [
		{ type: "Feature", properties: { name: "Alpha" }, geometry: { type: "Polygon", coordinates: [[[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]]] } },
		{ type: "Feature", properties: { name: "Beta" }, geometry: { type: "Polygon", coordinates: [[[2, 0], [3, 0], [3, 1], [2, 1], [2, 0]]] } },
		{ type: "Feature", properties: { name: "Gamma" }, geometry: { type: "Polygon", coordinates: [[[4, 0], [5, 0], [5, 1], [4, 1], [4, 0]]] } },
	],
};
const mapRows = [
	{ c: "Alpha", n: 5 },
	{ c: "Beta", n: 1 },
];
const mapSpec: ChartSpec = { type: "map", x: "c", y: "n", geo: "regions.json", select: "region" };

test("map: redraw after a shared change selects the region and fades all others; clearing restores", () => {
	const box = container();
	renderMap(box as unknown as HTMLElement, mapSpec, mapRows, GEO, makeDeps(undefined));
	assert.equal(selectedEl(box), null);

	renderMap(box as unknown as HTMLElement, mapSpec, mapRows, GEO, makeDeps("Alpha"));
	const sel = selectedEl(box);
	assert.ok(titleOf(sel).startsWith("Alpha"));
	const regions = box.querySelectorAll(".region");
	assert.equal(regions.length, 3);
	// Alpha (with data) stays opaque; Beta (with data) and Gamma (no data) fade.
	for (const r of regions) {
		if (r === sel) assert.equal(r.getAttribute("opacity"), null);
		else assert.equal(r.getAttribute("opacity"), SELECTION_FADE);
	}

	renderMap(box as unknown as HTMLElement, mapSpec, mapRows, GEO, makeDeps("Beta"));
	assert.ok(titleOf(selectedEl(box)).startsWith("Beta"));
	assert.equal(box.querySelectorAll(".is-selected").length, 1);

	renderMap(box as unknown as HTMLElement, mapSpec, mapRows, GEO, makeDeps(undefined));
	assert.equal(selectedEl(box), null);
	assert.equal(withOpacity(box).length, 0);
});

test("map: numeric shared values match numeric x keys", () => {
	const geo = {
		type: "FeatureCollection",
		features: [{ type: "Feature", properties: { code: 7 }, geometry: { type: "Polygon", coordinates: [[[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]]] } }],
	};
	const rows = [{ code: 7, n: 2 }];
	const spec: ChartSpec = { type: "map", x: "code", y: "n", geo: "g.json", geoKey: "code", select: "code" };
	const box = container();
	renderMap(box as unknown as HTMLElement, spec, rows, geo, makeDeps(7));
	assert.ok(titleOf(selectedEl(box)).startsWith("7"));
	assert.equal(withOpacity(box).length, 0);
});

test("map: a click on a region reports its x value", () => {
	const box = container();
	const picked: unknown[] = [];
	renderMap(box as unknown as HTMLElement, mapSpec, mapRows, GEO, makeDeps(undefined, COLORS, (v) => picked.push(v)));
	const alpha = box.querySelectorAll(".region").find((r) => titleOf(r).startsWith("Alpha"));
	alpha?.dispatch("click");
	assert.deepEqual(picked, ["Alpha"]);
});

/* -------------------------------------------------------------- sankey */

const sankeyRows = [
	{ from: "A", to: "B", v: 2 },
	{ from: "B", to: "C", v: 1 },
	{ from: "A", to: "C", v: 1 },
];
const sankeySpec: ChartSpec = { type: "sankey", y: "v", select: "node" };

test("sankey: redraw after a shared change selects the node and fades the rest; clearing restores", () => {
	const box = container();
	renderSankey(box as unknown as HTMLElement, sankeySpec, sankeyRows, makeDeps(undefined));
	assert.equal(selectedEl(box), null);

	renderSankey(box as unknown as HTMLElement, sankeySpec, sankeyRows, makeDeps("B"));
	const sel = selectedEl(box);
	assert.ok(titleOf(sel).startsWith("B:"));
	const nodes = box.querySelectorAll(".node");
	assert.equal(nodes.length, 3);
	for (const n of nodes) {
		if (n === sel) assert.equal(n.getAttribute("opacity"), null);
		else assert.equal(n.getAttribute("opacity"), SELECTION_FADE);
	}

	// Switching nodes moves the highlight instead of stacking it.
	renderSankey(box as unknown as HTMLElement, sankeySpec, sankeyRows, makeDeps("C"));
	assert.ok(titleOf(selectedEl(box)).startsWith("C:"));
	assert.equal(box.querySelectorAll(".is-selected").length, 1);

	renderSankey(box as unknown as HTMLElement, sankeySpec, sankeyRows, makeDeps(undefined));
	assert.equal(selectedEl(box), null);
	assert.equal(withOpacity(box).length, 0);
});

test("sankey: a click on a node reports its name", () => {
	const box = container();
	const picked: unknown[] = [];
	renderSankey(box as unknown as HTMLElement, sankeySpec, sankeyRows, makeDeps(undefined, COLORS, (v) => picked.push(v)));
	const nodeB = box.querySelectorAll(".node").find((n) => titleOf(n).startsWith("B:"));
	nodeB?.dispatch("click");
	assert.deepEqual(picked, ["B"]);
});

/* --------------------------------------------------------------- graph */

const graphRows = [
	{ from: "A", to: "B" },
	{ from: "B", to: "C" },
	{ from: "A", to: "C" },
];
const graphSpec: ChartSpec = { type: "graph", select: "node" };

test("graph: redraw after a shared change selects the node, fades other nodes and labels; clearing restores", () => {
	const box = container();
	renderGraph(box as unknown as HTMLElement, graphSpec, graphRows, makeDeps(undefined));
	assert.equal(selectedEl(box), null);

	renderGraph(box as unknown as HTMLElement, graphSpec, graphRows, makeDeps("C"));
	const sel = selectedEl(box);
	assert.ok(titleOf(sel).startsWith("C ("));
	const nodes = box.querySelectorAll(".node");
	assert.equal(nodes.length, 3);
	for (const n of nodes) {
		if (n === sel) assert.equal(n.getAttribute("opacity"), null);
		else assert.equal(n.getAttribute("opacity"), SELECTION_FADE);
	}
	// The labels (and any leader lines) of the other nodes fade with them.
	const fadedTexts = box.querySelectorAll("text").filter((t) => t.getAttribute("opacity") === SELECTION_FADE);
	assert.equal(fadedTexts.length, 2);
	// Edges keep their own stroke-opacity; the selection uses the opacity attribute.
	assert.ok(box.querySelectorAll("line").length >= 3);
	for (const line of box.querySelectorAll("line")) assert.equal(line.getAttribute("opacity"), null);

	renderGraph(box as unknown as HTMLElement, graphSpec, graphRows, makeDeps(undefined));
	assert.equal(selectedEl(box), null);
	assert.equal(withOpacity(box).length, 0);
});

test("graph: a click on a node reports its name", () => {
	const box = container();
	const picked: unknown[] = [];
	renderGraph(box as unknown as HTMLElement, graphSpec, graphRows, makeDeps(undefined, COLORS, (v) => picked.push(v)));
	const nodeC = box.querySelectorAll(".node").find((n) => titleOf(n).startsWith("C ("));
	nodeC?.dispatch("click");
	assert.deepEqual(picked, ["C"]);
});

/* ------------------------------------------------------- cross-chart sync */

test("shared key: two charts of the same type redraw to the same selection", () => {
	const a = container();
	const b = container();
	// Both blocks receive the same current prism.shared value and redraw.
	renderCalendar(a as unknown as HTMLElement, calSpec, calRows, makeDeps("2026-01-01"));
	renderCalendar(b as unknown as HTMLElement, calSpec, calRows, makeDeps("2026-01-01"));
	assert.ok(titleOf(selectedEl(a)).includes("Jan 1, 2026"));
	assert.ok(titleOf(selectedEl(b)).includes("Jan 1, 2026"));
});

test("shared key: sankey and graph using the same node names stay consistent", () => {
	const sankeyBox = container();
	const graphBox = container();
	renderSankey(sankeyBox as unknown as HTMLElement, sankeySpec, sankeyRows, makeDeps("B"));
	renderGraph(graphBox as unknown as HTMLElement, graphSpec, graphRows, makeDeps("B"));
	assert.ok(titleOf(selectedEl(sankeyBox)).startsWith("B:"));
	assert.ok(titleOf(selectedEl(graphBox)).startsWith("B ("));
	assert.equal(sankeyBox.querySelectorAll(".is-selected").length, 1);
	assert.equal(graphBox.querySelectorAll(".is-selected").length, 1);
});

test("lifecycle: a click writes the shared key and every subscribed chart redraws; set/switch/clear all re-apply", () => {
	// Mirrors prelude.chart() + follow(): the shared store notifies the chart
	// subscriptions, which repaint their SVG with the fresh selected value.
	const store = sharedStore();
	const boxA = container();
	const boxB = container();
	const writeDay = (v: unknown) => store.set("day", v);
	const paintA = (colors: SvgColors = COLORS) =>
		renderCalendar(boxA as unknown as HTMLElement, calSpec, calRows, makeDeps(store.get().day, colors, writeDay));
	const paintB = () => renderCalendar(boxB as unknown as HTMLElement, calSpec, calRows, makeDeps(store.get().day, COLORS, writeDay));
	const offA = store.onChange((_all, key) => {
		if (key === "day") paintA();
	});
	const offB = store.onChange((_all, key) => {
		if (key === "day") paintB();
	});
	paintA();
	paintB();
	assert.equal(selectedEl(boxA), null);
	assert.equal(selectedEl(boxB), null);

	// Click in chart A: its handler writes prism.shared; both charts repaint.
	const day2 = boxA.querySelectorAll(".day").find((d) => titleOf(d).includes("Jan 2, 2026"));
	assert.ok(day2);
	day2?.dispatch("click");
	assert.ok(titleOf(selectedEl(boxA)).includes("Jan 2, 2026"));
	assert.ok(titleOf(selectedEl(boxB)).includes("Jan 2, 2026"));
	assert.equal(boxA.querySelectorAll(".is-selected").length, 1);
	assert.equal(boxB.querySelectorAll(".is-selected").length, 1);

	// A change originating elsewhere (another block / the host broadcast) moves it.
	store.set("day", "2026-01-03");
	assert.ok(titleOf(selectedEl(boxA)).includes("Jan 3, 2026"));
	assert.ok(titleOf(selectedEl(boxB)).includes("Jan 3, 2026"));
	assert.equal(boxA.querySelectorAll(".is-selected").length, 1);
	assert.equal(boxB.querySelectorAll(".is-selected").length, 1);

	// A theme switch between shared changes repaints with the current selection.
	paintA(COLORS_DARK);
	assert.ok(titleOf(selectedEl(boxA)).includes("Jan 3, 2026"));
	const selA = selectedEl(boxA);
	assert.equal(selA?.getAttribute("fill"), COLORS_DARK.levels[4]); // 2026-01-03 is the max value -> level 4

	// The key is cleared: subscribers repaint and every chart shows all again.
	store.delete("day");
	assert.equal(selectedEl(boxA), null);
	assert.equal(selectedEl(boxB), null);
	assert.equal(withOpacity(boxA).length, 0);
	assert.equal(withOpacity(boxB).length, 0);
	offA();
	offB();
});

/* ------------------------------------------------------------- filters */

test("filter with $shared: a set key narrows rows; clearing the key restores all data", () => {
	const spec: ChartSpec = { type: "calendar", x: "day", y: "n", filter: { genre: "$shared.genre" } };
	const shared: Record<string, unknown> = { genre: "A" };
	const get = (k: string) => shared[k];

	// While the key is set, resolveFilter replaces the reference and the chart
	// sees only the matching rows (the runtime paints with withShared(spec)).
	const narrowed = { ...spec, filter: resolveFilter(spec.filter as Record<string, unknown>, get) };
	assert.deepEqual([...calendarItems(narrowed, calRows).keys()], ["2026-01-01", "2026-01-03"]);
	assert.equal(filtered(narrowed, calRows).length, 2);

	// The shared key is deleted (selection cleared elsewhere): the condition
	// drops out and the dependent chart shows every row again on its redraw.
	delete shared.genre;
	const restored = { ...spec, filter: resolveFilter(spec.filter as Record<string, unknown>, get) };
	assert.deepEqual([...calendarItems(restored, calRows).keys()], ["2026-01-01", "2026-01-02", "2026-01-03"]);
	assert.equal(filtered(restored, calRows).length, 3);
});

test("filter with $shared combined with a fixed condition keeps both on redraw", () => {
	const spec: ChartSpec = { filter: { genre: "$shared.genre", n: 2 } };
	const shared: Record<string, unknown> = { genre: "B" };
	const resolved = { ...spec, filter: resolveFilter(spec.filter as Record<string, unknown>, (k) => shared[k]) };
	assert.deepEqual(filtered(resolved, calRows).map((r) => r.day), ["2026-01-02"]);
	shared.genre = "A";
	const resolved2 = { ...spec, filter: resolveFilter(spec.filter as Record<string, unknown>, (k) => shared[k]) };
	assert.deepEqual(filtered(resolved2, calRows).map((r) => r.day), []); // no A row has n=2
});

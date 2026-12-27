import { AtlasAllocator, type Slot } from "./atlas";
import { DomScene } from "./dom-scene";
import { boundsOf, fitCamera, intersects, sourcePort, springStep, targetPort, viewRect, zoomAt } from "./geometry";
import { GlScene } from "./gl-scene";
import { GpuScene, requestGpuDevice } from "./gpu-scene";
import { type CanvasPaintEvent, usesCssGeometry } from "./html-in-canvas";
import { EDGE_STRIDE, MAX_PAGES, NODE_STRIDE, type Scene } from "./scene";
import type { Camera, CanvasDoc, CanvasNode, Point } from "./types";

/** `webgl` and `webgpu` draw nodes with HTML-in-Canvas. */
export type Backend = "webgl" | "webgpu" | "dom";

type Entry = {
    el: HTMLElement;
    node?: CanvasNode;
    order: number;
    /** An element cannot be uploaded until the browser has recorded its first snapshot. */
    ready: boolean;
    dirty: boolean;
    placed: boolean;
    slot: Slot | null;
    scale: number;
    lastSeen: number;
    /** Tick of the last upload. */
    uploaded: number;
};

const SETTLE_MS = 120;
const PRELOAD_MARGIN = 200;
/** Time constant of the zoom spring; a wheel notch is 90% complete after about four of these. */
const ZOOM_EASE_MS = 70;
/** Smaller steps (in ln k) come from trackpads and high-resolution wheels, which are already smooth. */
const DIRECT_ZOOM_STEP = 0.03;
/**
 * Upload limits per frame. The count matters because most of an upload runs in the GPU process, where
 * `performance.now()` cannot see it. The time limit must leave room for drawing within a 144 Hz frame (6.9 ms).
 */
const MOVING_BUDGET = { uploads: 8, ms: 2 };
const SETTLED_BUDGET = { uploads: 48, ms: 4 };

export class CanvasEngine {
    camera: Camera = { x: 0, y: 0, k: 1 };
    width = 0;
    height = 0;
    nodes: CanvasNode[] = [];
    byId = new Map<string, CanvasNode>();

    private doc: CanvasDoc = { nodes: [], edges: [] };
    private selection: ReadonlySet<string> = new Set();
    private pendingEdge: [Point, Point] | null = null;
    private entries = new Map<string, Entry>();
    private ids = new WeakMap<Element, string>();
    private dom: DomScene | null = null;
    private cssGeometry = false;
    private scene!: Scene;
    private atlas!: AtlasAllocator;
    private dpr = 1;
    private frame = 0;
    private tick = 0;
    private settled = true;
    private zoom: { anchor: Point; k: number; velocity: number; time: number } | null = null;
    /** The scale changed since the camera last settled. */
    private scaling = false;
    private settleTimer = 0;
    private layoutStale = false;
    private nodesChanged = true;
    private edgesChanged = true;
    private listeners = new Set<() => void>();
    private abort = new AbortController();
    private resizeObserver: ResizeObserver;

    /**
     * Without HTML-in-Canvas, `surface` is the grid element and `world` the layer holding the nodes.
     * With a `device`, the canvas is drawn with WebGPU instead of WebGL.
     */
    constructor(
        private surface: HTMLElement,
        world: HTMLElement | null,
        private device: GPUDevice | null,
    ) {
        if (world) {
            this.dom = new DomScene(surface, world);
        } else {
            const { signal } = this.abort;
            this.createScene();
            this.cssGeometry = usesCssGeometry();
            surface.addEventListener("webglcontextlost", (event) => event.preventDefault(), { signal });
            surface.addEventListener("webglcontextrestored", () => this.restoreContext(), { signal });
            this.canvas.onpaint = (event) => this.onPaint(event);
        }
        this.resizeObserver = new ResizeObserver(() => this.resize());
        this.resizeObserver.observe(surface);
        this.resize();
    }

    get backend(): Backend {
        if (this.dom) return "dom";
        return this.device ? "webgpu" : "webgl";
    }

    private get canvas() {
        return this.surface as HTMLCanvasElement;
    }

    /** True once every visible node is drawn at the current resolution. */
    get idle() {
        return this.settled && !this.frame;
    }

    destroy() {
        this.abort.abort();
        this.resizeObserver.disconnect();
        if (this.dom) this.dom.destroy();
        else this.canvas.onpaint = null;
        cancelAnimationFrame(this.frame);
        clearTimeout(this.settleTimer);
    }

    /** Called after each drawn frame, for overlays that follow the camera. */
    onFrame(listener: () => void) {
        this.listeners.add(listener);
        return () => void this.listeners.delete(listener);
    }

    register(id: string, el: HTMLElement) {
        const entry: Entry = { el, order: -1, ready: false, dirty: true, placed: false, slot: null, scale: 0, lastSeen: 0, uploaded: 0 };
        this.entries.set(id, entry);
        this.ids.set(el, id);
        this.layoutStale = true;
        this.touch();
        return () => {
            if (entry.slot) this.atlas.free(entry.slot);
            this.entries.delete(id);
            this.nodesChanged = true;
            this.schedule();
        };
    }

    setDoc(doc: CanvasDoc) {
        if (doc === this.doc) return;
        this.doc = doc;
        this.nodes = doc.nodes;
        this.byId = new Map(doc.nodes.map((node) => [node.id, node]));
        this.edgesChanged = true;
        this.layout();
        this.touch();
    }

    setSelection(selection: ReadonlySet<string>) {
        this.selection = selection;
        this.nodesChanged = this.edgesChanged = true;
        this.schedule();
    }

    setPendingEdge(edge: [Point, Point] | null) {
        this.pendingEdge = edge;
        this.edgesChanged = true;
        this.schedule();
    }

    /** Moves the camera immediately and cancels a running zoom animation. */
    setCamera(camera: Camera) {
        this.zoom = null;
        this.scaling ||= camera.k !== this.camera.k;
        this.camera = camera;
        this.touch();
    }

    /** Zooms smoothly around a screen point. Calls during the animation accumulate. */
    zoomBy(anchor: Point, factor: number) {
        const { k } = zoomAt(this.camera, anchor, (this.zoom?.k ?? this.camera.k) * factor);
        const direct = !this.zoom && Math.abs(Math.log(factor)) < DIRECT_ZOOM_STEP;
        if (direct || matchMedia("(prefers-reduced-motion: reduce)").matches) return this.setCamera(zoomAt(this.camera, anchor, k));
        this.zoom = { anchor, k, velocity: this.zoom?.velocity ?? 0, time: this.zoom?.time ?? performance.now() };
        this.touch();
    }

    stopZoom() {
        this.zoom = null;
    }

    fit() {
        const bounds = boundsOf(this.nodes);
        this.setCamera(bounds ? fitCamera(bounds, this.width, this.height) : { x: 0, y: 0, k: 1 });
    }

    private touch() {
        this.settled = false;
        clearTimeout(this.settleTimer);
        this.settleTimer = window.setTimeout(() => {
            this.settled = true;
            this.scaling = false;
            this.schedule();
            if (!this.dom) this.syncGeometry();
        }, SETTLE_MS);
        this.schedule();
    }

    private schedule() {
        this.frame ||= requestAnimationFrame((time) => {
            this.frame = 0;
            this.stepZoom(time);
            this.render();
        });
    }

    private stepZoom(time: number) {
        if (!this.zoom) return;
        const { anchor, k } = this.zoom;
        // The frame timestamp can precede the event that started the animation.
        const elapsed = Math.max(0, time - this.zoom.time);
        const { offset, velocity } = springStep(Math.log(this.camera.k / k), this.zoom.velocity, elapsed, ZOOM_EASE_MS);
        const done = Math.abs(offset) < 0.0003 && Math.abs(velocity) * ZOOM_EASE_MS < 0.0003;
        this.camera = zoomAt(this.camera, anchor, done ? k : k * Math.exp(offset));
        this.zoom = done ? null : { anchor, k, velocity, time: Math.max(time, this.zoom.time) };
        this.scaling = true;
        this.touch();
    }

    private render() {
        if (this.layoutStale) this.layout();
        if (!this.dom) this.rasterize();
        this.draw();
        for (const listener of this.listeners) listener();
    }

    private onPaint(event: CanvasPaintEvent) {
        for (const el of event.changedElements) {
            const entry = this.entries.get(this.ids.get(el) ?? "");
            if (!entry) continue;
            if (!entry.ready) this.settled ? this.touch() : this.schedule();
            entry.ready = entry.dirty = true;
        }
        // Controls can appear without a camera change, e.g. when a text node enters editing.
        if (this.cssGeometry && this.settled) this.syncGeometry();
        if (this.rasterize()) this.draw();
    }

    /** Node geometry is owned here rather than by React so that dragging never re-renders components. */
    private layout() {
        this.nodes.forEach((node, order) => {
            const entry = this.entries.get(node.id);
            if (!entry) return;
            const { style } = entry.el;
            if (entry.node?.w !== node.w) style.width = `${node.w}px`;
            if (entry.node?.h !== node.h) style.height = `${node.h}px`;
            if (this.dom) {
                if (entry.node?.x !== node.x || entry.node.y !== node.y) style.transform = `translate(${node.x}px, ${node.y}px)`;
                if (entry.order !== order) style.zIndex = `${order}`;
            }
            entry.node = node;
            entry.order = order;
        });
        this.layoutStale = false;
        this.nodesChanged = true;
    }

    /** Uploads stale nodes within the frame budget and reschedules itself for the rest. */
    private rasterize() {
        const target = this.camera.k * this.dpr;
        const view = viewRect(this.camera, this.width, this.height, PRELOAD_MARGIN);
        const queue: { entry: Entry; node: CanvasNode; priority: number }[] = [];
        this.tick++;
        for (const node of this.nodes) {
            const entry = this.entries.get(node.id);
            if (!entry || !intersects(node, view)) continue;
            entry.lastSeen = this.tick;
            if (!entry.ready) continue;
            const ratio = entry.scale / this.scaleFor(node, target);
            const stale = this.settled ? Math.abs(ratio - 1) > 0.001 : ratio < 0.5 || ratio > 2;
            if (entry.slot && !entry.dirty && !stale) continue;
            queue.push({ entry, node, priority: !entry.slot ? 2 : entry.dirty ? 1 : 3 });
        }
        if (!queue.length) return false;

        // Oldest first, otherwise the same videos would use up the budget in every frame and the others would freeze.
        queue.sort((a, b) => a.priority - b.priority || a.entry.uploaded - b.entry.uploaded);
        // Playing videos can use up every frame, so one missing or blurry node always goes first.
        const waiting = queue.findIndex(({ priority }) => priority > 1);
        if (waiting > 0) queue.unshift(...queue.splice(waiting, 1));
        const budget = this.settled ? SETTLED_BUDGET : MOVING_BUDGET;
        let deadline = Infinity;
        let uploads = 0;
        for (const { entry, node, priority } of queue) {
            // Changed content, such as a playing video, is not counted: it would fall behind.
            if (performance.now() > deadline || (priority !== 1 && uploads++ >= budget.uploads)) {
                this.schedule();
                break;
            }
            this.upload(entry, node, this.scaleFor(node, target));
            // With WebGPU the first upload can block on earlier GPU work, which must not use up the budget.
            if (deadline === Infinity) deadline = performance.now() + budget.ms;
        }
        this.nodesChanged = true;
        return true;
    }

    private scaleFor(node: CanvasNode, target: number) {
        return Math.min(target, this.scene.pageSize / Math.max(node.w, node.h));
    }

    private upload(entry: Entry, node: CanvasNode, scale: number) {
        const size = (s: number) => [Math.max(1, Math.round(node.w * s)), Math.max(1, Math.round(node.h * s))] as const;
        const [w, h] = size(scale);
        if (entry.slot?.w !== w || entry.slot.h !== h) {
            let slot = this.atlas.alloc(w, h);
            if (!slot) {
                if (entry.slot) this.atlas.free(entry.slot);
                entry.slot = null;
                this.evictHidden();
                // Heavily overlapping nodes can exceed the atlas even when only visible ones are cached.
                for (let s = scale; !slot && s > scale / 64; s /= 2) slot = this.atlas.alloc(...size(s));
                if (!slot) return;
            }
            if (entry.slot) this.atlas.free(entry.slot);
            entry.slot = slot;
        }
        this.scene.upload(entry.el, entry.slot, node.w, node.h);
        entry.scale = scale;
        entry.dirty = false;
        entry.uploaded = this.tick;
    }

    private evictHidden() {
        for (const entry of this.entries.values()) {
            if (!entry.slot || entry.lastSeen === this.tick) continue;
            this.atlas.free(entry.slot);
            entry.slot = null;
        }
    }

    private draw() {
        if (this.nodesChanged && !this.dom) this.scene.setNodes(this.nodeInstances());
        if (this.edgesChanged) (this.dom ?? this.scene).setEdges(this.edgeInstances());
        this.nodesChanged = this.edgesChanged = false;
        if (this.dom) this.dom.draw(this.camera);
        else this.scene.draw(this.camera, this.dpr, !this.scaling);
    }

    private nodeInstances() {
        const data = new Float32Array(this.nodes.length * NODE_STRIDE);
        this.nodes.forEach((node, i) => {
            const slot = this.entries.get(node.id)?.slot;
            data.set([node.x, node.y, node.w, node.h, slot?.x ?? 0, slot?.y ?? 0, slot?.w ?? 0, slot?.h ?? 0, slot?.page ?? -1, this.selection.has(node.id) ? 1 : 0], i * NODE_STRIDE);
        });
        return data;
    }

    private edgeInstances() {
        const rows = this.doc.edges.map((edge) => {
            const from = sourcePort(this.byId.get(edge.from)!);
            const to = targetPort(this.byId.get(edge.to)!);
            return [from.x, from.y, to.x, to.y, this.selection.has(edge.id) ? 1 : 0];
        });
        if (this.pendingEdge) rows.push([this.pendingEdge[0].x, this.pendingEdge[0].y, this.pendingEdge[1].x, this.pendingEdge[1].y, 1]);
        const data = new Float32Array(rows.length * EDGE_STRIDE);
        rows.forEach((row, i) => data.set(row, i * EDGE_STRIDE));
        return data;
    }

    /** Aligns native hit testing, IME and accessibility boxes with what is drawn. Back-to-front order matters. */
    private syncGeometry() {
        const view = viewRect(this.camera, this.width, this.height);
        for (const node of this.nodes) {
            const entry = this.entries.get(node.id);
            if (!entry?.ready) continue;
            if (this.cssGeometry) this.placeWithCss(entry, node, intersects(node, view));
            else if (intersects(node, view)) {
                this.canvas.updateElementGeometry(entry.el, { canvasTransform: this.nodeMatrix(node) });
                entry.placed = true;
            } else if (entry.placed) {
                this.canvas.clearElementGeometry(entry.el);
                entry.placed = false;
            }
        }
    }

    /** Changing a CSS transform repaints the node, so only nodes with native controls are placed. */
    private placeWithCss({ el }: Entry, node: CanvasNode, visible: boolean) {
        if (!el.querySelector("[data-interactive]")) return;
        el.style.pointerEvents = visible ? "" : "none";
        if (!visible) return;
        const { a, d, e, f } = this.nodeMatrix(node);
        el.style.transform = `matrix(${a}, 0, 0, ${d}, ${e}, ${f})`;
        this.canvas.updateElementGeometry(el);
    }

    private nodeMatrix(node: CanvasNode) {
        const { x, y, k } = this.camera;
        return { a: k, b: 0, c: 0, d: k, e: node.x * k + x, f: node.y * k + y };
    }

    private resize() {
        this.dpr = window.devicePixelRatio;
        this.width = this.surface.clientWidth;
        this.height = this.surface.clientHeight;
        if (!this.dom) {
            this.canvas.width = Math.round(this.width * this.dpr);
            this.canvas.height = Math.round(this.height * this.dpr);
        }
        this.draw();
        this.touch();
    }

    private createScene() {
        this.scene = this.device ? new GpuScene(this.canvas, this.device) : new GlScene(this.canvas);
        void this.device?.lost.then(() => this.replaceDevice());
        this.atlas = new AtlasAllocator(this.scene.pageSize, MAX_PAGES);
    }

    private async replaceDevice() {
        const device = await requestGpuDevice();
        if (this.abort.signal.aborted) return;
        if (!device) throw new Error("WebGPU 设备已丢失，请刷新页面");
        this.device = device;
        this.restoreContext();
    }

    private restoreContext() {
        this.createScene();
        for (const entry of this.entries.values()) entry.slot = null;
        this.nodesChanged = this.edgesChanged = true;
        this.touch();
    }
}

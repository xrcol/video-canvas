import type { CanvasEngine } from "../engine/engine";
import { type Corner, edgeAt, intersects, nodeAt, rectFromPoints, resizeRect, screenToWorld, sourcePort, targetPort } from "../engine/geometry";
import type { CanvasDoc, CanvasNode, Point, Rect } from "../engine/types";
import { importAssets } from "../state/assets";
import { MIN_NODE_SIZE, mediaNode, textNode } from "../state/nodes";
import type { AssetInfo } from "../state/persistence";
import type { CanvasStore } from "../state/store";

const CLIPBOARD_TYPE = "application/x-video-canvas";
/** Drag data of an asset from the library, as JSON. */
export const ASSET_DRAG_TYPE = "application/x-video-canvas-asset";
const DRAG_THRESHOLD = 3;

type Callbacks = {
    onHover: (id: string | null) => void;
    /** World-space selection rectangle. */
    onMarquee: (rect: Rect | null) => void;
    onError: (message: string) => void;
};

type Gesture = { move: (point: Point) => void; end: (moved: boolean) => void };

const isTyping = (target: EventTarget | null) => target instanceof HTMLElement && target.matches("textarea, input:not([type='range'])");

/**
 * Nodes are hit tested against the document rather than the DOM, because native geometry is only
 * synchronized once the camera settles. Controls marked `data-interactive` keep native behavior.
 */
export function attachInteractions(stage: HTMLElement, engine: CanvasEngine, store: CanvasStore, { onHover, onMarquee, onError }: Callbacks) {
    const abort = new AbortController();
    const { signal } = abort;
    let gesture: { active: Gesture; pointerId: number; start: Point; moved: boolean } | null = null;
    let spaceHeld = false;
    let pointer: Point = { x: engine.width / 2, y: engine.height / 2 };

    const local = (event: MouseEvent): Point => {
        const rect = stage.getBoundingClientRect();
        return { x: event.clientX - rect.left, y: event.clientY - rect.top };
    };
    const world = (point: Point) => screenToWorld(engine.camera, point);
    const within = (event: Event, selector: string) => (event.target instanceof Element ? event.target.closest<HTMLElement>(selector) : null);

    const pan = (start: Point, onClick?: () => void): Gesture => {
        const { camera } = engine;
        stage.dataset.cursor = "grabbing";
        return {
            move: (point) => engine.setCamera({ ...engine.camera, x: camera.x + point.x - start.x, y: camera.y + point.y - start.y }),
            end: (moved) => {
                delete stage.dataset.cursor;
                if (!moved) onClick?.();
            },
        };
    };

    /** Previews go straight to the engine; the store only sees the final document. */
    const transform = (start: Point, apply: (doc: CanvasDoc, dx: number, dy: number) => CanvasNode[], onClick?: () => void): Gesture => {
        const { doc } = store.get();
        let next = doc;
        return {
            move: (point) => {
                const { k } = engine.camera;
                next = { ...doc, nodes: apply(doc, (point.x - start.x) / k, (point.y - start.y) / k) };
                engine.setDoc(next);
            },
            end: (moved) => (moved ? store.commit(next) : onClick?.()),
        };
    };

    const dragNodes = (start: Point, node: CanvasNode, additive: boolean) => {
        const { selection } = store.get();
        const wasSelected = selection.has(node.id);
        if (!wasSelected) store.select(additive ? [...selection, node.id] : [node.id]);
        const moving = store.get().selection;
        return transform(
            start,
            (doc, dx, dy) => doc.nodes.map((item) => (moving.has(item.id) ? { ...item, x: item.x + dx, y: item.y + dy } : item)),
            () => {
                if (wasSelected) store.select(additive ? [...selection].filter((id) => id !== node.id) : [node.id]);
            },
        );
    };

    const resizeNode = (start: Point, node: CanvasNode, corner: Corner) =>
        transform(start, (doc, dx, dy) =>
            doc.nodes.map((item) => (item.id === node.id ? { ...item, ...resizeRect(node, corner, dx, dy, MIN_NODE_SIZE, node.type !== "text") } : item)),
        );

    const connect = (node: CanvasNode, port: string): Gesture => {
        const forward = port === "source";
        let target: CanvasNode | undefined;
        return {
            move: (point) => {
                const p = world(point);
                target = nodeAt(engine.nodes, p);
                engine.setPendingEdge(forward ? [sourcePort(node), p] : [p, targetPort(node)]);
            },
            end: () => {
                engine.setPendingEdge(null);
                if (target) forward ? store.connect(node.id, target.id) : store.connect(target.id, node.id);
            },
        };
    };

    const marquee = (start: Point): Gesture => {
        const origin = world(start);
        const base = store.get().selection;
        return {
            move: (point) => {
                const rect = rectFromPoints(origin, world(point));
                onMarquee(rect);
                store.select([...base, ...engine.nodes.filter((node) => intersects(node, rect)).map((node) => node.id)]);
            },
            end: () => onMarquee(null),
        };
    };

    const begin = (event: PointerEvent, start: Point): Gesture | null => {
        if (event.button === 1 || (event.button === 0 && spaceHeld)) return pan(start);
        if (event.button !== 0) return null;
        const handle = within(event, "[data-handle]");
        if (handle) {
            const node = engine.byId.get(handle.dataset.owner!)!;
            return handle.dataset.handle === "port" ? connect(node, handle.dataset.side!) : resizeNode(start, node, handle.dataset.side as Corner);
        }
        const additive = event.ctrlKey || event.metaKey || event.shiftKey;
        const p = world(start);
        const node = nodeAt(engine.nodes, p);
        if (node) return dragNodes(start, node, additive);
        if (event.ctrlKey || event.metaKey) return marquee(start);
        return pan(start, () => {
            const edge = edgeAt(store.get().doc.edges, engine.byId, p, 8 / engine.camera.k);
            store.select(edge ? [edge.id] : []);
        });
    };

    const finish = (event: PointerEvent) => {
        if (gesture?.pointerId !== event.pointerId) return;
        const { active, moved } = gesture;
        gesture = null;
        active.end(moved);
    };

    const addAssets = async (assets: AssetInfo[], center: Point) => {
        const nodes: CanvasNode[] = [];
        for (const asset of assets) {
            try {
                nodes.push(await mediaNode(asset, { x: center.x + nodes.length * 40, y: center.y + nodes.length * 40 }));
            } catch (error) {
                onError(`无法添加 ${asset.name}：${(error as Error).message}`);
            }
        }
        if (nodes.length) store.addNodes(nodes);
    };
    const addFiles = async (files: Iterable<File>, center: Point) => addAssets(await importAssets(files, onError), center);

    stage.addEventListener(
        "pointerdown",
        (event) => {
            if (gesture || within(event, "[data-interactive]")) return;
            if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
            // Gestures measure from the camera they start with.
            engine.stopZoom();
            const start = local(event);
            const active = begin(event, start);
            if (!active) return;
            event.preventDefault();
            stage.setPointerCapture(event.pointerId);
            gesture = { active, pointerId: event.pointerId, start, moved: false };
        },
        { signal },
    );
    stage.addEventListener(
        "pointermove",
        (event) => {
            pointer = local(event);
            if (!gesture) {
                if (!within(event, "[data-handle]")) onHover(nodeAt(engine.nodes, world(pointer))?.id ?? null);
                return;
            }
            if (gesture.pointerId !== event.pointerId) return;
            gesture.moved ||= Math.hypot(pointer.x - gesture.start.x, pointer.y - gesture.start.y) > DRAG_THRESHOLD;
            if (gesture.moved) gesture.active.move(pointer);
        },
        { signal },
    );
    stage.addEventListener("pointerup", finish, { signal });
    stage.addEventListener("pointercancel", finish, { signal });
    // Middle click would otherwise start autoscroll, and mousedown would move focus off the canvas content.
    stage.addEventListener("mousedown", (event) => !within(event, "[data-interactive]") && event.preventDefault(), { signal });

    stage.addEventListener(
        "dblclick",
        (event) => {
            if (within(event, "[data-interactive], [data-handle]")) return;
            const p = world(local(event));
            const node = nodeAt(engine.nodes, p);
            if (node && node.type !== "text") return;
            const target = node ?? textNode(p);
            if (!node) store.addNodes([target]);
            store.edit(target.id);
        },
        { signal },
    );

    stage.addEventListener(
        "wheel",
        (event) => {
            if (within(event, "textarea") && !event.ctrlKey) return;
            event.preventDefault();
            const pixels = event.deltaY * (event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 33 : 1);
            // Trackpad pinches arrive as ctrl + wheel with much smaller deltas.
            engine.zoomBy(local(event), Math.pow(1.1, (-pixels / 100) * (event.ctrlKey ? 8 : 1)));
        },
        { signal, passive: false },
    );

    stage.addEventListener("dragover", (event) => event.preventDefault(), { signal });
    stage.addEventListener(
        "drop",
        (event) => {
            event.preventDefault();
            const asset = event.dataTransfer!.getData(ASSET_DRAG_TYPE);
            const point = world(local(event));
            // The file list is emptied once the event has been handled.
            void (asset ? addAssets([JSON.parse(asset)], point) : addFiles([...event.dataTransfer!.files], point));
        },
        { signal },
    );

    const copy = (event: ClipboardEvent) => {
        const part = store.selectedPart();
        if (isTyping(event.target) || !part.nodes.length) return false;
        event.preventDefault();
        event.clipboardData!.setData(CLIPBOARD_TYPE, JSON.stringify(part));
        return true;
    };
    document.addEventListener("copy", copy, { signal });
    document.addEventListener("cut", (event) => copy(event) && store.removeSelected(), { signal });
    document.addEventListener(
        "paste",
        (event) => {
            if (isTyping(event.target)) return;
            const data = event.clipboardData!;
            const nodes = data.getData(CLIPBOARD_TYPE);
            const text = data.getData("text/plain");
            if (nodes) store.insertCopy(JSON.parse(nodes), { x: 40, y: 40 });
            else if (data.files.length) void addFiles([...data.files], world(pointer));
            else if (text) store.addNodes([textNode(world(pointer), text)]);
        },
        { signal },
    );

    window.addEventListener(
        "keydown",
        (event) => {
            if (isTyping(event.target)) return;
            const mod = event.ctrlKey || event.metaKey;
            const key = event.key.toLowerCase();
            const run = (action: () => void) => {
                event.preventDefault();
                if (!gesture) action();
            };
            if (event.code === "Space" && !within(event, "button, input")) {
                event.preventDefault();
                spaceHeld = true;
            } else if (key === "delete" || key === "backspace") run(() => store.removeSelected());
            else if (key === "escape") run(() => store.select([]));
            else if (mod && key === "a") run(() => store.select(engine.nodes.map((node) => node.id)));
            else if (mod && key === "d") run(() => store.insertCopy(store.selectedPart(), { x: 40, y: 40 }));
            else if (mod && (key === "y" || (key === "z" && event.shiftKey))) run(() => store.redo());
            else if (mod && key === "z") run(() => store.undo());
            else if (event.shiftKey && event.code === "Digit1") run(() => engine.fit());
        },
        { signal },
    );
    window.addEventListener("keyup", (event) => event.code === "Space" && (spaceHeld = false), { signal });
    window.addEventListener("blur", () => (spaceHeld = false), { signal });

    const center = () => world({ x: engine.width / 2, y: engine.height / 2 });
    return {
        addFiles: (files: Iterable<File>) => addFiles(files, center()),
        addAssets: (assets: AssetInfo[]) => addAssets(assets, center()),
        detach: () => abort.abort(),
    };
}

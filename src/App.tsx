import { ImagePlus, Images, Maximize, Redo2, Trash2, Type, Undo2 } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import { AssetPanel } from "./components/AssetPanel";
import { CanvasMenu } from "./components/CanvasMenu";
import { attachInteractions } from "./components/interactions";
import { Minimap } from "./components/Minimap";
import { NodeView } from "./components/NodeView";
import { Marquee, NodeHandles } from "./components/Overlay";
import { type Backend, CanvasEngine } from "./engine/engine";
import { screenToWorld } from "./engine/geometry";
import type { Rect } from "./engine/types";
import type { Library } from "./state/library";
import { textNode } from "./state/nodes";
import type { CanvasStore } from "./state/store";

declare global {
    interface Window {
        /** Debugging handle, also used by the E2E tests and the benchmark. */
        videoCanvas?: { engine: CanvasEngine; store: CanvasStore };
    }
}

const BACKEND_LABELS: Record<Backend, string> = { webgl: "HTML-in-Canvas · WebGL", webgpu: "HTML-in-Canvas · WebGPU", dom: "DOM 降级" };

export type AppProps = {
    store: CanvasStore;
    /** Null for documents that are not saved. */
    library: Library | null;
    backend: Backend;
    device: GPUDevice | null;
    gpuMissing: boolean;
};

export function App({ store, library, backend, device, gpuMissing }: AppProps) {
    const { doc, selection, editing } = useSyncExternalStore(store.subscribe, store.get);
    const stage = useRef<HTMLDivElement>(null);
    const canvas = useRef<HTMLCanvasElement>(null);
    const grid = useRef<HTMLDivElement>(null);
    const world = useRef<HTMLDivElement>(null);
    const fileInput = useRef<HTMLInputElement>(null);
    const interactions = useRef<ReturnType<typeof attachInteractions>>(null);
    const [engine, setEngine] = useState<CanvasEngine | null>(null);
    const [hovered, setHovered] = useState<string | null>(null);
    const [marquee, setMarquee] = useState<Rect | null>(null);
    const [assetsOpen, setAssetsOpen] = useState(false);
    const [error, setError] = useState<string | null>(null);

    // The engine outlives canvas switches, so that GPU resources are only created once.
    useLayoutEffect(() => {
        const next = new CanvasEngine((canvas.current ?? grid.current)!, world.current, device);
        setEngine(next);
        return () => next.destroy();
    }, [device]);

    useLayoutEffect(() => engine?.setDoc(doc), [engine, doc]);
    useLayoutEffect(() => engine?.setSelection(selection), [engine, selection]);
    // Must come after setDoc, because it fits the camera to the new document.
    useLayoutEffect(() => {
        if (!engine) return;
        engine.fit();
        const attached = attachInteractions(stage.current!, engine, store, { onHover: setHovered, onMarquee: setMarquee, onError: setError });
        interactions.current = attached;
        window.videoCanvas = { engine, store };
        return () => attached.detach();
    }, [engine, store]);
    useEffect(() => {
        if (!error) return;
        const timer = setTimeout(() => setError(null), 5000);
        return () => clearTimeout(timer);
    }, [error]);

    const ids = new Set(doc.nodes.map((node) => node.id));
    const selectedNodes = [...selection].filter((id) => ids.has(id));
    const single = selectedNodes.length === 1 ? selectedNodes[0] : null;
    const handles = [...new Set([single, hovered])].filter((id): id is string => id !== null && ids.has(id));
    const nodeViews =
        engine &&
        doc.nodes.map((node) => <NodeView key={node.id} node={node} editing={editing === node.id} selected={backend === "dom" && selection.has(node.id)} engine={engine} store={store} />);

    const addText = () => {
        const node = textNode(screenToWorld(engine!.camera, { x: engine!.width / 2, y: engine!.height / 2 }));
        store.addNodes([node]);
        store.edit(node.id);
    };

    return (
        <main>
            <div ref={stage} className="stage" onPointerLeave={() => setHovered(null)}>
                {backend === "dom" ? (
                    <>
                        <div ref={grid} className="surface grid" />
                        <div ref={world} className="world">
                            {nodeViews}
                        </div>
                    </>
                ) : (
                    <canvas ref={canvas} className="surface" content="drawable">
                        {nodeViews}
                    </canvas>
                )}
                {engine && handles.map((id) => <NodeHandles key={id} engine={engine} id={id} resizable={id === single} />)}
                {engine && marquee && <Marquee engine={engine} rect={marquee} />}
            </div>

            {library && <CanvasMenu library={library} onError={setError} />}

            <nav className="toolbar panel" aria-label="工具栏">
                <button type="button" title="新建文本" onClick={addText}>
                    <Type size={18} />
                </button>
                <button type="button" title="导入图片或视频" onClick={() => fileInput.current!.click()}>
                    <ImagePlus size={18} />
                </button>
                {library && (
                    <button type="button" title="素材库" aria-pressed={assetsOpen} onClick={() => setAssetsOpen(!assetsOpen)}>
                        <Images size={18} />
                    </button>
                )}
                <hr />
                <button type="button" title="撤销" disabled={!store.canUndo} onClick={() => store.undo()}>
                    <Undo2 size={18} />
                </button>
                <button type="button" title="重做" disabled={!store.canRedo} onClick={() => store.redo()}>
                    <Redo2 size={18} />
                </button>
                <button type="button" title="删除所选" disabled={!selection.size} onClick={() => store.removeSelected()}>
                    <Trash2 size={18} />
                </button>
                <input
                    ref={fileInput}
                    type="file"
                    accept="image/*,video/*"
                    multiple
                    hidden
                    onChange={(event) => {
                        void interactions.current!.addFiles([...event.target.files!]);
                        event.target.value = "";
                    }}
                />
            </nav>

            {library && assetsOpen && (
                <AssetPanel library={library} onInsert={(asset) => void interactions.current!.addAssets([asset])} onMessage={setError} onClose={() => setAssetsOpen(false)} />
            )}

            {engine && (
                <aside className="corner-panel panel">
                    <Minimap engine={engine} />
                    <ZoomBar engine={engine} />
                </aside>
            )}

            <footer className="status panel">
                <span className={backend === "dom" ? "badge badge-fallback" : "badge"}>{BACKEND_LABELS[backend]}</span>
                <span>{doc.nodes.length} 个节点</span>
                {backend === "dom" && <span>升级到 Chrome 157 或更高版本后可用 Canvas 渲染</span>}
                {backend === "webgl" && gpuMissing && <span>WebGPU 不可用，已改用 WebGL</span>}
            </footer>
            {error && (
                <div className="toast panel" role="alert">
                    {error}
                </div>
            )}
        </main>
    );
}

function ZoomBar({ engine }: { engine: CanvasEngine }) {
    const label = useRef<HTMLButtonElement>(null);
    useEffect(() => {
        const update = () => void (label.current!.textContent = `${Math.round(engine.camera.k * 100)}%`);
        update();
        return engine.onFrame(update);
    }, [engine]);
    const zoom = (factor: number) => engine.zoomBy({ x: engine.width / 2, y: engine.height / 2 }, factor);

    return (
        <div className="zoom-bar">
            <button type="button" title="缩小" onClick={() => zoom(1 / 1.25)}>
                −
            </button>
            <button ref={label} type="button" title="重置为 100%" onClick={() => zoom(1)} />
            <button type="button" title="放大" onClick={() => zoom(1.25)}>
                +
            </button>
            <button type="button" title="适应画布 (Shift+1)" onClick={() => engine.fit()}>
                <Maximize size={14} />
            </button>
        </div>
    );
}

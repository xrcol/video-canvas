import { Pause, Play } from "lucide-react";
import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";

import type { CanvasEngine } from "../engine/engine";
import type { CanvasNode } from "../engine/types";
import { assetUrl } from "../state/persistence";
import type { CanvasStore } from "../state/store";

type NodeViewProps = { node: CanvasNode; editing: boolean; selected: boolean; engine: CanvasEngine; store: CanvasStore };

/** Position and size are applied by the engine, so geometry changes must not re-render this component. */
export const NodeView = memo(
    function NodeView({ node, editing, selected, engine, store }: NodeViewProps) {
        const ref = useRef<HTMLDivElement>(null);
        useLayoutEffect(() => engine.register(node.id, ref.current!), [engine, node.id]);
        return (
            <div ref={ref} drawable="" className="node" data-node-id={node.id} data-selected={selected || undefined}>
                {node.type === "text" ? <TextContent node={node} editing={editing} store={store} /> : <MediaContent node={node} />}
            </div>
        );
    },
    (a, b) =>
        a.editing === b.editing &&
        a.selected === b.selected &&
        a.engine === b.engine &&
        a.node.id === b.node.id &&
        a.node.title === b.node.title &&
        a.node.text === b.node.text &&
        a.node.assetId === b.node.assetId,
);

function TextContent({ node, editing, store }: Pick<NodeViewProps, "node" | "editing" | "store">) {
    const input = useRef<HTMLTextAreaElement>(null);
    useEffect(() => {
        if (!editing) return;
        input.current!.focus({ preventScroll: true });
        input.current!.setSelectionRange(input.current!.value.length, input.current!.value.length);
    }, [editing]);

    return (
        <>
            <div className="node-title">{node.title}</div>
            {editing ? (
                <textarea
                    ref={input}
                    className="node-text"
                    data-interactive
                    aria-label={node.title}
                    defaultValue={node.text}
                    onKeyDown={(event) => event.key === "Escape" && event.currentTarget.blur()}
                    onBlur={(event) => {
                        if (event.target.value !== node.text) store.patchNode(node.id, { text: event.target.value });
                        store.edit(null);
                    }}
                />
            ) : (
                <div className="node-text">{node.text || <span className="node-hint">双击输入文本</span>}</div>
            )}
        </>
    );
}

function MediaContent({ node }: { node: CanvasNode }) {
    const [url, setUrl] = useState<string>();
    const [error, setError] = useState<string>();
    useEffect(() => {
        let active = true;
        assetUrl(node.assetId!).then(
            (value) => active && setUrl(value),
            (reason: Error) => active && setError(reason.message),
        );
        return () => {
            active = false;
        };
    }, [node.assetId]);

    if (error) return <div className="node-error">{error}</div>;
    if (!url) return null;
    return node.type === "video" ? <VideoPlayer url={url} title={node.title} /> : <img className="node-media" src={url} alt={node.title} draggable={false} />;
}

const formatTime = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;

function VideoPlayer({ url, title }: { url: string; title: string }) {
    const video = useRef<HTMLVideoElement>(null);
    const [playing, setPlaying] = useState(false);
    const [time, setTime] = useState(0);
    const [duration, setDuration] = useState(0);

    return (
        <>
            <video
                ref={video}
                className="node-media"
                src={url}
                aria-label={title}
                preload="auto"
                playsInline
                loop
                onPlay={() => setPlaying(true)}
                onPause={() => setPlaying(false)}
                onTimeUpdate={(event) => setTime(event.currentTarget.currentTime)}
                onDurationChange={(event) => setDuration(event.currentTarget.duration)}
            />
            <div className="video-bar" data-interactive>
                <button type="button" aria-label={playing ? "暂停" : "播放"} onClick={() => (playing ? video.current!.pause() : void video.current!.play())}>
                    {playing ? <Pause size={16} /> : <Play size={16} />}
                </button>
                {/* Recorded WebM files can report an infinite duration, which a range input cannot represent. */}
                <input
                    type="range"
                    aria-label="进度"
                    min={0}
                    max={Number.isFinite(duration) ? duration : 0}
                    step={0.01}
                    value={time}
                    disabled={!Number.isFinite(duration)}
                    onChange={(event) => {
                        video.current!.currentTime = event.target.valueAsNumber;
                        setTime(event.target.valueAsNumber);
                    }}
                />
                <span>{formatTime(time)}</span>
            </div>
        </>
    );
}

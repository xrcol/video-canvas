import { useLayoutEffect, useRef } from "react";

import type { CanvasEngine } from "../engine/engine";
import { worldToScreen } from "../engine/geometry";
import type { Rect } from "../engine/types";

/** Places an element over a world-space rectangle and keeps it there as the camera moves. */
function useTracked(engine: CanvasEngine, rect: () => Rect | undefined) {
    const ref = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
        const place = () => {
            const r = rect();
            if (!r) return;
            const { x, y } = worldToScreen(engine.camera, r);
            const { style } = ref.current!;
            style.transform = `translate(${x}px, ${y}px)`;
            style.width = `${r.w * engine.camera.k}px`;
            style.height = `${r.h * engine.camera.k}px`;
        };
        place();
        return engine.onFrame(place);
    });
    return ref;
}

/** Ports and resize corners live outside the canvas so that they keep a constant screen size. */
export function NodeHandles({ engine, id, resizable }: { engine: CanvasEngine; id: string; resizable: boolean }) {
    const ref = useTracked(engine, () => engine.byId.get(id));
    return (
        <div ref={ref} className="handles">
            {(["target", "source"] as const).map((side) => (
                <div key={side} className={`port port-${side}`} data-handle="port" data-side={side} data-owner={id} />
            ))}
            {resizable && ["nw", "ne", "sw", "se"].map((side) => <div key={side} className={`corner corner-${side}`} data-handle="corner" data-side={side} data-owner={id} />)}
        </div>
    );
}

export function Marquee({ engine, rect }: { engine: CanvasEngine; rect: Rect }) {
    return <div ref={useTracked(engine, () => rect)} className="marquee" />;
}

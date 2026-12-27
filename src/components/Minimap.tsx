import { type PointerEvent, useEffect, useRef } from "react";

import type { CanvasEngine } from "../engine/engine";
import { boundsOf, viewRect } from "../engine/geometry";

const WIDTH = 200;
const HEIGHT = 130;

function layout(engine: CanvasEngine) {
    const view = viewRect(engine.camera, engine.width, engine.height);
    const bounds = boundsOf([...engine.nodes, view])!;
    const k = Math.min(WIDTH / bounds.w, HEIGHT / bounds.h) * 0.92;
    return { view, k, x: (WIDTH - bounds.w * k) / 2 - bounds.x * k, y: (HEIGHT - bounds.h * k) / 2 - bounds.y * k };
}

export function Minimap({ engine }: { engine: CanvasEngine }) {
    const ref = useRef<HTMLCanvasElement>(null);

    useEffect(() => {
        const canvas = ref.current!;
        const context = canvas.getContext("2d")!;
        const draw = () => {
            const dpr = window.devicePixelRatio;
            canvas.width = WIDTH * dpr;
            canvas.height = HEIGHT * dpr;
            const { view, k, x, y } = layout(engine);
            context.setTransform(k * dpr, 0, 0, k * dpr, x * dpr, y * dpr);
            context.fillStyle = "#5b6078";
            context.beginPath();
            for (const node of engine.nodes) context.rect(node.x, node.y, node.w, node.h);
            context.fill();
            context.strokeStyle = "#7d8cff";
            context.lineWidth = 1.5 / k;
            context.strokeRect(view.x, view.y, view.w, view.h);
        };
        draw();
        return engine.onFrame(draw);
    }, [engine]);

    const jump = (event: PointerEvent<HTMLCanvasElement>) => {
        if (!event.buttons) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        const rect = event.currentTarget.getBoundingClientRect();
        const map = layout(engine);
        const { k } = engine.camera;
        const x = (event.clientX - rect.left - map.x) / map.k;
        const y = (event.clientY - rect.top - map.y) / map.k;
        engine.setCamera({ x: engine.width / 2 - x * k, y: engine.height / 2 - y * k, k });
    };

    return <canvas ref={ref} className="minimap" style={{ width: WIDTH, height: HEIGHT }} aria-label="小地图" onPointerDown={jump} onPointerMove={jump} />;
}

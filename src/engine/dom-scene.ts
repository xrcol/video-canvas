import { bendOf } from "./geometry";
import { EDGE_STRIDE } from "./gl-scene";
import type { Camera } from "./types";

const SVG = "http://www.w3.org/2000/svg";

/**
 * Fallback renderer: nodes are regular DOM, edges are SVG and the grid is a CSS background.
 * Neither a WebGL canvas underneath nor `will-change: transform` on the world is used: with thousands of
 * nodes, both made Chromium's layerization several times slower.
 */
export class DomScene {
    private svg = document.createElementNS(SVG, "svg");
    private paths = ["edges", "edges edges-selected"].map((name) => {
        const path = document.createElementNS(SVG, "path");
        path.setAttribute("class", name);
        this.svg.append(path);
        return path;
    });

    constructor(
        private grid: HTMLElement,
        private world: HTMLElement,
    ) {
        this.svg.setAttribute("class", "edge-layer");
        world.prepend(this.svg);
    }

    destroy() {
        this.svg.remove();
    }

    setEdges(data: Float32Array) {
        const commands = ["", ""];
        for (let i = 0; i < data.length; i += EDGE_STRIDE) {
            const [x0, y0, x1, y1, selected] = data.subarray(i, i + EDGE_STRIDE);
            const bend = bendOf({ x: x0, y: y0 }, { x: x1, y: y1 });
            commands[selected] += `M${x0} ${y0}C${x0 + bend} ${y0} ${x1 - bend} ${y1} ${x1} ${y1}`;
        }
        this.paths.forEach((path, i) => path.setAttribute("d", commands[i]));
    }

    draw({ x, y, k }: Camera) {
        this.world.style.transform = `translate(${x}px, ${y}px) scale(${k})`;
        let cell = 32 * k;
        while (cell < 24) cell *= 4;
        this.grid.style.backgroundSize = `${cell}px ${cell}px`;
        this.grid.style.backgroundPosition = `${x - cell / 2}px ${y - cell / 2}px`;
    }
}

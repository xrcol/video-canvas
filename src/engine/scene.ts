import type { Slot } from "./atlas";
import type { Camera } from "./types";

/** Floats per node: rect (4), atlas slot (4), page or -1, selected. */
export const NODE_STRIDE = 10;
/** Floats per edge: start (2), end (2), selected. */
export const EDGE_STRIDE = 5;
export const MAX_PAGES = 4;
export const CLEAR_COLOR = [0.067, 0.071, 0.086, 1] as const;

/** A GPU renderer for nodes cached in atlas pages. */
export interface Scene {
    readonly pageSize: number;
    upload(element: Element, slot: Slot, width: number, height: number): void;
    setNodes(data: Float32Array<ArrayBuffer>): void;
    setEdges(data: Float32Array<ArrayBuffer>): void;
    /** `snap` aligns nodes to device pixels, which is sharper but makes them jitter while the scale changes. */
    draw(camera: Camera, dpr: number, snap: boolean): void;
}

/** Grid spacing in device pixels and the number of dots needed to cover the canvas. */
export function gridLayout(camera: Camera, dpr: number, width: number, height: number) {
    let cell = 32 * camera.k * dpr;
    while (cell < 24 * dpr) cell *= 4;
    return { cell, columns: Math.ceil(width / cell) + 1, rows: Math.ceil(height / cell) + 1 };
}

export const edgeSegments = (camera: Camera) => (camera.k < 0.3 ? 6 : 24);

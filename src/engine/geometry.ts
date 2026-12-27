import type { Camera, CanvasEdge, CanvasNode, Point, Rect } from "./types";

export const MIN_ZOOM = 0.05;
export const MAX_ZOOM = 5;

export const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

export const screenToWorld = (camera: Camera, p: Point): Point => ({ x: (p.x - camera.x) / camera.k, y: (p.y - camera.y) / camera.k });

export const worldToScreen = (camera: Camera, p: Point): Point => ({ x: p.x * camera.k + camera.x, y: p.y * camera.k + camera.y });

/** Zooms while keeping the world point under `anchor` (screen space) fixed. */
export function zoomAt(camera: Camera, anchor: Point, nextK: number): Camera {
    const k = clamp(nextK, MIN_ZOOM, MAX_ZOOM);
    const world = screenToWorld(camera, anchor);
    return { x: anchor.x - world.x * k, y: anchor.y - world.y * k, k };
}

/**
 * Critically damped spring towards 0. Unlike an exponential ease, the speed stays continuous when the
 * target moves, so successive wheel notches blend into one motion.
 */
export function springStep(offset: number, velocity: number, elapsed: number, timeConstant: number) {
    const t = elapsed / timeConstant;
    const drift = velocity * timeConstant + offset;
    const decay = Math.exp(-t);
    return { offset: (offset + drift * t) * decay, velocity: (velocity - (drift * t) / timeConstant) * decay };
}

export function boundsOf(rects: Rect[]): Rect | null {
    if (!rects.length) return null;
    let left = Infinity;
    let top = Infinity;
    let right = -Infinity;
    let bottom = -Infinity;
    for (const r of rects) {
        left = Math.min(left, r.x);
        top = Math.min(top, r.y);
        right = Math.max(right, r.x + r.w);
        bottom = Math.max(bottom, r.y + r.h);
    }
    return { x: left, y: top, w: right - left, h: bottom - top };
}

export function fitCamera(bounds: Rect, width: number, height: number, padding = 80): Camera {
    const k = clamp(Math.min((width - padding * 2) / bounds.w, (height - padding * 2) / bounds.h), MIN_ZOOM, 1);
    return { x: (width - bounds.w * k) / 2 - bounds.x * k, y: (height - bounds.h * k) / 2 - bounds.y * k, k };
}

export function viewRect(camera: Camera, width: number, height: number, margin = 0): Rect {
    const m = margin / camera.k;
    return { x: -camera.x / camera.k - m, y: -camera.y / camera.k - m, w: width / camera.k + m * 2, h: height / camera.k + m * 2 };
}

export const intersects = (a: Rect, b: Rect) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

export const contains = (r: Rect, p: Point) => p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;

export function rectFromPoints(a: Point, b: Point): Rect {
    return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) };
}

export const nodeAt = (nodes: CanvasNode[], p: Point) => nodes.findLast((node) => contains(node, p));

export const sourcePort = (node: Rect): Point => ({ x: node.x + node.w, y: node.y + node.h / 2 });
export const targetPort = (node: Rect): Point => ({ x: node.x, y: node.y + node.h / 2 });

/** Control-point distance; the edge vertex shader uses the same formula. */
export const bendOf = (from: Point, to: Point) => Math.max(Math.abs(to.x - from.x) * 0.5, 40);

function segmentDistance(p: Point, a: Point, b: Point) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const length = dx * dx + dy * dy;
    const t = length ? clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / length, 0, 1) : 0;
    return Math.hypot(p.x - a.x - dx * t, p.y - a.y - dy * t);
}

export function edgeDistance(from: Point, to: Point, p: Point): number {
    const bend = bendOf(from, to);
    let best = Infinity;
    let previous = from;
    for (let i = 1; i <= 24; i++) {
        const t = i / 24;
        const u = 1 - t;
        const near = u * u * u + 3 * u * u * t;
        const far = 3 * u * t * t + t * t * t;
        const next = {
            x: near * from.x + far * to.x + 3 * u * t * (u - t) * bend,
            y: near * from.y + far * to.y,
        };
        best = Math.min(best, segmentDistance(p, previous, next));
        previous = next;
    }
    return best;
}

export function edgeAt(edges: CanvasEdge[], byId: ReadonlyMap<string, CanvasNode>, p: Point, tolerance: number) {
    return edges.findLast((edge) => edgeDistance(sourcePort(byId.get(edge.from)!), targetPort(byId.get(edge.to)!), p) <= tolerance);
}

export type Corner = "nw" | "ne" | "sw" | "se";

export function resizeRect(start: Rect, corner: Corner, dx: number, dy: number, min: { w: number; h: number }, keepRatio: boolean): Rect {
    const west = corner.endsWith("w");
    const north = corner.startsWith("n");
    let w = Math.max(min.w, start.w + (west ? -dx : dx));
    let h = Math.max(min.h, start.h + (north ? -dy : dy));
    if (keepRatio) {
        const scale = Math.max(Math.abs(dx) >= Math.abs(dy) ? w / start.w : h / start.h, min.w / start.w, min.h / start.h);
        w = start.w * scale;
        h = start.h * scale;
    }
    return { x: west ? start.x + start.w - w : start.x, y: north ? start.y + start.h - h : start.y, w, h };
}

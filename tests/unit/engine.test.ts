import { describe, expect, test } from "vitest";

import { AtlasAllocator, type Slot } from "../../src/engine/atlas";
import { edgeDistance, fitCamera, intersects, resizeRect, screenToWorld, springStep, viewRect, zoomAt } from "../../src/engine/geometry";
import { stressDoc } from "../../src/state/nodes";
import { CanvasStore } from "../../src/state/store";

describe("geometry", () => {
    test("zoomAt keeps the anchor fixed and clamps", () => {
        const camera = { x: 30, y: -20, k: 0.7 };
        const anchor = { x: 400, y: 300 };
        const before = screenToWorld(camera, anchor);
        const next = zoomAt(camera, anchor, 2.3);
        expect(screenToWorld(next, anchor).x).toBeCloseTo(before.x);
        expect(screenToWorld(next, anchor).y).toBeCloseTo(before.y);
        expect(zoomAt(camera, anchor, 100).k).toBe(5);
    });

    test("springStep has no sudden speed changes, overshoot or frame rate dependence", () => {
        const run = (frame: number) => {
            let state = { offset: 0, velocity: 0 };
            const speeds = [0];
            for (let time = 0; time < 2400; time += frame) {
                if (time < 1200 && time % 150 === 0) state.offset -= 0.1;
                state = springStep(state.offset, state.velocity, frame, 70);
                expect(state.offset).toBeLessThanOrEqual(0);
                speeds.push(state.velocity);
            }
            return { ...state, peak: Math.max(...speeds), jump: Math.max(...speeds.slice(1).map((speed, i) => Math.abs(speed - speeds[i]))) };
        };
        const { offset, peak, jump } = run(5);
        expect(offset).toBeCloseTo(0, 4);
        expect(jump).toBeLessThan(peak * 0.15);
        const once = springStep(-0.1, 0.0004, 30, 70);
        const half = springStep(-0.1, 0.0004, 15, 70);
        expect(springStep(half.offset, half.velocity, 15, 70).offset).toBeCloseTo(once.offset, 10);
    });

    test("fitCamera makes the bounds visible", () => {
        const bounds = { x: -500, y: 200, w: 4000, h: 1000 };
        const view = viewRect(fitCamera(bounds, 1200, 800), 1200, 800);
        expect(view.x).toBeLessThan(bounds.x);
        expect(view.x + view.w).toBeGreaterThan(bounds.x + bounds.w);
    });

    test("resizeRect anchors the opposite corner", () => {
        const start = { x: 100, y: 100, w: 300, h: 200 };
        const free = resizeRect(start, "nw", 1000, 1000, { w: 160, h: 100 }, false);
        expect(free).toEqual({ x: 240, y: 200, w: 160, h: 100 });
        const kept = resizeRect(start, "se", 150, 10, { w: 160, h: 100 }, true);
        expect(kept.w / kept.h).toBeCloseTo(1.5);
        expect(kept.w).toBeCloseTo(450);
    });

    test("edgeDistance is zero at the ends and midpoint of the curve", () => {
        const from = { x: 0, y: 0 };
        const to = { x: 400, y: 200 };
        for (const p of [from, to, { x: 200, y: 100 }]) expect(edgeDistance(from, to, p)).toBeLessThan(0.5);
        expect(edgeDistance(from, to, { x: 200, y: 0 })).toBeGreaterThan(20);
    });
});

describe("AtlasAllocator", () => {
    test("never hands out overlapping slots under churn", () => {
        const atlas = new AtlasAllocator(1024, 2);
        const live: Slot[] = [];
        let seed = 1;
        const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
        for (let i = 0; i < 3000; i++) {
            if (live.length && random() < 0.45) atlas.free(live.splice(Math.floor(random() * live.length), 1)[0]);
            const slot = atlas.alloc(20 + Math.floor(random() * 200), 20 + Math.floor(random() * 200));
            if (!slot) continue;
            expect(slot.x + slot.w).toBeLessThanOrEqual(1024);
            expect(slot.y + slot.h).toBeLessThanOrEqual(1024);
            expect(live.some((other) => other.page === slot.page && intersects(other, slot))).toBe(false);
            live.push(slot);
        }
        for (const slot of live) atlas.free(slot);
        expect(atlas.alloc(1024, 1024)).toMatchObject({ page: 0, x: 0, y: 0 });
    });

    test("rejects what cannot fit", () => {
        const atlas = new AtlasAllocator(256, 1);
        expect(atlas.alloc(257, 10)).toBeNull();
        expect(atlas.alloc(256, 256)).not.toBeNull();
        expect(atlas.alloc(1, 1)).toBeNull();
    });
});

describe("CanvasStore", () => {
    test("removing a node removes its edges, and undo restores both", () => {
        const store = new CanvasStore(stressDoc(3));
        const { doc } = store.get();
        store.select(["n1"]);
        store.removeSelected();
        expect(store.get().doc.nodes).toHaveLength(2);
        expect(store.get().doc.edges.some((edge) => edge.from === "n1" || edge.to === "n1")).toBe(false);
        store.undo();
        expect(store.get().doc).toBe(doc);
        store.redo();
        expect(store.get().doc.nodes).toHaveLength(2);
    });

    test("copies keep internal edges and get new ids", () => {
        const store = new CanvasStore(stressDoc(2));
        store.select(["n0", "n1"]);
        store.insertCopy(store.selectedPart(), { x: 10, y: 10 });
        const { doc, selection } = store.get();
        expect(doc.nodes).toHaveLength(4);
        expect(doc.edges).toHaveLength(2);
        expect(selection.has(doc.edges[1].from) && selection.has(doc.edges[1].to)).toBe(true);
    });

    test("rejects self and duplicate connections", () => {
        const store = new CanvasStore(stressDoc(2));
        store.connect("n0", "n0");
        store.connect("n0", "n1");
        expect(store.get().doc.edges).toHaveLength(1);
        store.connect("n1", "n0");
        expect(store.get().doc.edges).toHaveLength(2);
    });
});

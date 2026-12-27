import { describe, expect, test } from "vitest";

import type { CanvasDoc } from "../../src/engine/types";
import { packCanvas, unpackCanvas } from "../../src/state/canvas-file";

const box = { x: 1, y: 2, w: 300, h: 200 };
const doc: CanvasDoc = {
    nodes: [
        { ...box, id: "a", type: "text", title: "标题", text: "你好" },
        { ...box, id: "b", type: "image", title: "图", assetId: "m1" },
        { ...box, id: "c", type: "video", title: "视频", assetId: "m2" },
        { ...box, id: "d", type: "image", title: "同一张图", assetId: "m1" },
    ],
    edges: [{ id: "e", from: "a", to: "c" }],
};
const media = new Map([
    ["m1", new Blob([new Uint8Array([0, 1, 255])], { type: "image/png" })],
    ["m2", new Blob(["video bytes"], { type: "video/mp4" })],
]);

describe("canvas file", () => {
    test("round trip keeps content and media but renews every id", async () => {
        const result = await unpackCanvas(packCanvas({ name: "画布", doc, media }));
        expect(result.name).toBe("画布");
        const [a, b, c, d] = result.doc.nodes;
        expect(a).toEqual({ ...doc.nodes[0], id: a.id });
        expect(result.doc.edges).toMatchObject([{ from: a.id, to: c.id }]);
        expect(b.assetId).toBe(d.assetId);
        expect(result.media.size).toBe(2);
        const image = result.media.get(b.assetId!)!;
        expect(image.type).toBe("image/png");
        expect([...new Uint8Array(await image.arrayBuffer())]).toEqual([0, 1, 255]);
        expect(await result.media.get(c.assetId!)!.text()).toBe("video bytes");
        const old = ["a", "b", "c", "d", "e", "m1", "m2"];
        for (const id of [...result.doc.nodes, ...result.doc.edges].map((item) => item.id).concat(...result.media.keys())) expect(old).not.toContain(id);
    });

    test("rejects foreign, truncated and inconsistent files", async () => {
        const file = packCanvas({ name: "画布", doc, media });
        await expect(unpackCanvas(new Blob(["hello, not a canvas"]))).rejects.toThrow("不是画布文件");
        await expect(unpackCanvas(new Blob([]))).rejects.toThrow("不是画布文件");
        await expect(unpackCanvas(file.slice(0, file.size - 1))).rejects.toThrow("已损坏");
        await expect(unpackCanvas(file.slice(0, 40))).rejects.toThrow("已损坏");
        const dangling = { ...doc, edges: [{ id: "e", from: "a", to: "missing" }] };
        await expect(unpackCanvas(packCanvas({ name: "画布", doc: dangling, media }))).rejects.toThrow("已损坏");
    });
});

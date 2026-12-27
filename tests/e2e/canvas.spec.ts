import { type Page, type TestInfo, expect, test } from "@playwright/test";

const state = (page: Page) =>
    page.evaluate(() => {
        const { engine, store } = window.videoCanvas!;
        const { doc, selection, editing } = store.get();
        return { camera: engine.camera, backend: engine.backend, doc, selection: [...selection], editing };
    });

const backendOf = (info: TestInfo) => info.project.name.split(" ")[0];

/** Software WebGPU uploads are too slow for the full stress documents. */
const stressCount = (info: TestInfo, count: number) => (backendOf(info) === "webgpu" ? 300 : count);

async function open(page: Page, info: TestInfo, stress = 0) {
    await page.goto(`/?backend=${backendOf(info)}${stress ? `&stress=${stress}` : ""}`);
    await page.waitForFunction((count) => window.videoCanvas && (!count || window.videoCanvas.engine.nodes.length === count), stress);
    await settle(page);
}

const settle = async (page: Page) => {
    await page.waitForTimeout(150);
    await page.waitForFunction(() => window.videoCanvas!.engine.idle);
    await page.waitForTimeout(50);
};

/** Screen position of a point given as a fraction of a node's box. */
const at = (page: Page, index: number, fx = 0.5, fy = 0.5) =>
    page.evaluate(
        ([i, x, y]) => {
            const { camera, nodes } = window.videoCanvas!.engine;
            const node = nodes[i];
            return { x: (node.x + node.w * x) * camera.k + camera.x, y: (node.y + node.h * y) * camera.k + camera.y };
        },
        [index, fx, fy],
    );

async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2);
    await page.mouse.move(to.x, to.y);
    await page.mouse.up();
}

/** Number of distinct colors on screen inside a node, i.e. whether its content is really drawn. */
async function colorsIn(page: Page, index: number) {
    const a = await at(page, index, 0.05, 0.05);
    const b = await at(page, index, 0.95, 0.95);
    const png = await page.screenshot({ clip: { x: a.x, y: a.y, width: b.x - a.x, height: b.y - a.y } });
    return page.evaluate(async (data) => {
        const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
        const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d")!;
        context.drawImage(bitmap, 0, 0);
        return new Set(new Uint32Array(context.getImageData(0, 0, bitmap.width, bitmap.height).data.buffer)).size;
    }, png.toString("base64"));
}

const errors: string[] = [];

test.beforeEach(async ({ page }, info) => {
    errors.length = 0;
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => message.type() === "error" && errors.push(message.text()));
    await open(page, info);
    expect((await state(page)).backend).toBe(backendOf(info));
});

test.afterEach(() => expect(errors).toEqual([]));

test("draws node content and pans, zooms around the cursor", async ({ page }) => {
    for (const i of [0, 1, 2]) expect(await colorsIn(page, i)).toBeGreaterThan(10);

    const { camera } = await state(page);
    await drag(page, { x: 640, y: 80 }, { x: 740, y: 130 });
    const panned = (await state(page)).camera;
    expect(panned.x - camera.x).toBeCloseTo(100);
    expect(panned.y - camera.y).toBeCloseTo(50);

    const before = await at(page, 0);
    await page.mouse.move(before.x, before.y);
    await page.mouse.wheel(0, -300);
    await settle(page);
    const after = await at(page, 0);
    expect(after.x).toBeCloseTo(before.x);
    expect(after.y).toBeCloseTo(before.y);
    expect((await state(page)).camera.k).toBeGreaterThan(camera.k);
    expect(await colorsIn(page, 0)).toBeGreaterThan(10);
});

test("drags a node, then undoes and redoes", async ({ page }) => {
    const { doc, camera } = await state(page);
    const from = await at(page, 0);
    await drag(page, from, { x: from.x - 60, y: from.y + 90 });
    const moved = await state(page);
    expect(moved.doc.nodes[0].x - doc.nodes[0].x).toBeCloseTo(-60 / camera.k);
    expect(moved.selection).toEqual([doc.nodes[0].id]);
    await settle(page);
    expect(await colorsIn(page, 0)).toBeGreaterThan(10);
    await page.keyboard.press("Control+z");
    expect((await state(page)).doc.nodes[0].x).toBe(doc.nodes[0].x);
    await page.keyboard.press("Control+Shift+z");
    expect((await state(page)).doc.nodes[0].x).toBe(moved.doc.nodes[0].x);
});

test("edits text in place and persists it", async ({ page }) => {
    const p = await at(page, 1);
    await page.mouse.dblclick(p.x, p.y);
    await page.keyboard.press("Control+a");
    await page.keyboard.type("hello canvas");
    await settle(page);
    // Native hit testing must reach the textarea at its drawn position.
    expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.tagName, p)).toBe("TEXTAREA");
    await page.mouse.click(640, 80);
    expect((await state(page)).doc.nodes[1].text).toBe("hello canvas");
    expect((await state(page)).editing).toBeNull();
    await page.waitForTimeout(700);
    await page.reload();
    await page.waitForFunction(() => window.videoCanvas);
    expect((await state(page)).doc.nodes[1].text).toBe("hello canvas");
});

test("creates, connects, resizes, marquee-selects and deletes", async ({ page }) => {
    await page.mouse.dblclick(640, 90);
    await page.keyboard.type("new node");
    await page.keyboard.press("Escape");
    let current = await state(page);
    expect(current.doc.nodes).toHaveLength(4);
    expect(current.doc.nodes[3].text).toBe("new node");

    const source = await at(page, 1, 0.5, 0.5);
    await page.mouse.move(source.x, source.y);
    await drag(page, await at(page, 1, 1, 0.5), await at(page, 2));
    current = await state(page);
    expect(current.doc.edges).toHaveLength(3);
    expect(current.doc.edges[2]).toMatchObject({ from: current.doc.nodes[1].id, to: current.doc.nodes[2].id });

    const target = await at(page, 2);
    await page.mouse.click(target.x, target.y);
    const corner = await at(page, 2, 1, 1);
    await drag(page, corner, { x: corner.x + 80, y: corner.y + 40 });
    const resized = (await state(page)).doc.nodes[2];
    expect(resized.w).toBeCloseTo(280 + 80 / current.camera.k);
    expect(resized.h).toBeCloseTo(180 + 40 / current.camera.k);

    await page.mouse.click(300, 700);
    await page.keyboard.down("Control");
    await drag(page, { x: 200, y: 20 }, { x: 1200, y: 640 });
    await page.keyboard.up("Control");
    expect((await state(page)).selection).toHaveLength(4);
    await page.keyboard.press("Delete");
    expect((await state(page)).doc).toEqual({ nodes: [], edges: [] });
});

test("copies and pastes nodes with their edges", async ({ page }) => {
    await page.keyboard.press("Control+a");
    await page.keyboard.press("Control+c");
    await page.keyboard.press("Control+v");
    const { doc, selection } = await state(page);
    expect(doc.nodes).toHaveLength(6);
    expect(doc.edges).toHaveLength(4);
    expect(selection).toHaveLength(3);
});

test("imports a video whose frames keep updating on the canvas", async ({ page }) => {
    await page.keyboard.press("Control+a");
    await page.keyboard.press("Delete");
    await page.evaluate(async () => {
        const source = document.createElement("canvas");
        source.width = 320;
        source.height = 180;
        const context = source.getContext("2d")!;
        let hue = 0;
        const timer = setInterval(() => {
            context.fillStyle = `hsl(${(hue += 12)} 90% 50%)`;
            context.fillRect(0, 0, 320, 180);
        }, 33);
        const recorder = new MediaRecorder(source.captureStream(30), { mimeType: "video/webm" });
        const parts: Blob[] = [];
        recorder.ondataavailable = (event) => parts.push(event.data);
        recorder.start();
        await new Promise((resolve) => setTimeout(resolve, 1500));
        await new Promise((resolve) => {
            recorder.onstop = resolve;
            recorder.stop();
        });
        clearInterval(timer);
        const data = new DataTransfer();
        data.items.add(new File(parts, "clip.webm", { type: "video/webm" }));
        document.querySelector(".stage")!.dispatchEvent(new DragEvent("drop", { dataTransfer: data, clientX: 600, clientY: 400, bubbles: true, cancelable: true }));
    });
    await page.waitForFunction(() => window.videoCanvas!.engine.nodes.length === 1);
    await settle(page);

    // A real click on the play button proves that controls inside the canvas are hit at their drawn position.
    const node = (await state(page)).doc.nodes[0];
    const button = await at(page, 0, 24 / node.w, 1 - 20 / node.h);
    await page.mouse.click(button.x, button.y);
    await page.waitForFunction(() => !document.querySelector("video")!.paused);

    const center = await at(page, 0, 0.5, 0.4);
    const frames = new Set<string>();
    for (let i = 0; i < 6; i++) {
        frames.add((await page.screenshot({ clip: { x: center.x, y: center.y, width: 8, height: 8 } })).toString("base64"));
        await page.waitForTimeout(120);
    }
    expect(frames.size).toBeGreaterThan(2);
});

test("stays complete with many nodes", async ({ page }, info) => {
    const count = stressCount(info, 2000);
    await open(page, info, count);
    for (const i of [0, count / 2 - 1, count - 1]) expect(await colorsIn(page, i)).toBeGreaterThan(3);
    const p = await at(page, count / 2 - 1);
    await page.mouse.move(p.x, p.y);
    for (let i = 0; i < 12; i++) await page.mouse.wheel(0, -200);
    await settle(page);
    expect(await colorsIn(page, count / 2 - 1)).toBeGreaterThan(20);
});

test("spreads texture uploads over frames while zooming", async ({ page }, info) => {
    test.skip(info.project.name === "dom", "The DOM fallback has no textures");
    await open(page, info, stressCount(info, 1000));
    const uploads = await page.evaluate(async () => {
        const { engine } = window.videoCanvas!;
        const scene = engine["scene"];
        const upload = scene.upload.bind(scene);
        let count = 0;
        scene.upload = (...args) => {
            count++;
            upload(...args);
        };
        const { camera } = engine;
        const perFrame: number[] = [];
        for (let i = 0; i < 60; i++) {
            count = 0;
            engine.setCamera({ ...camera, k: camera.k * (1 + i / 20) });
            await new Promise(requestAnimationFrame);
            perFrame.push(count);
        }
        return perFrame;
    });
    expect(Math.max(...uploads)).toBeGreaterThan(0);
    expect(Math.max(...uploads)).toBeLessThanOrEqual(16);
    await settle(page);
    const blurry = await page.evaluate(() => {
        const { engine } = window.videoCanvas!;
        const entries = [...engine["entries"].values()].filter((entry) => entry.lastSeen === engine["tick"]);
        return { visible: entries.length, stale: entries.filter((entry) => Math.abs(entry.scale / (engine.camera.k * devicePixelRatio) - 1) > 0.001).length };
    });
    expect(blurry.visible).toBeGreaterThan(0);
    expect(blurry.stale).toBe(0);
});

test("updates all changing nodes in turn when uploads exceed the budget", async ({ page }, info) => {
    test.skip(info.project.name === "dom", "The DOM fallback has no textures");
    await open(page, info, 12);
    const updated = await page.evaluate(async () => {
        const { engine } = window.videoCanvas!;
        const scene = engine["scene"];
        const upload = scene.upload.bind(scene);
        const seen = new Set<Element>();
        scene.upload = (element, ...rest) => {
            seen.add(element);
            upload(element, ...rest);
            const end = performance.now() + 3;
            while (performance.now() < end);
        };
        const entries = [...engine["entries"].values()];
        // Like videos that have not been drawn yet.
        for (const entry of entries.slice(0, 4)) {
            engine["atlas"].free(entry.slot!);
            entry.slot = null;
        }
        for (let i = 0; i < 30; i++) {
            for (const entry of entries) entry.dirty = true;
            engine.setCamera({ ...engine.camera });
            await new Promise(requestAnimationFrame);
        }
        return seen.size;
    });
    expect(updated).toBe(12);
});

test("animates wheel zoom around the cursor and yields to dragging", async ({ page }) => {
    const { camera } = await state(page);
    const anchor = { x: 500, y: 300 };
    await page.mouse.move(anchor.x, anchor.y);
    const record = page.evaluate(async () => {
        const { engine } = window.videoCanvas!;
        const cameras = [engine.camera];
        const start = performance.now();
        while (performance.now() - start < 1500) {
            await new Promise(requestAnimationFrame);
            if (engine.camera !== cameras.at(-1)) cameras.push(engine.camera);
        }
        return cameras;
    });
    for (let i = 0; i < 3; i++) await page.mouse.wheel(0, -100);
    const cameras = await record;
    expect(cameras.length).toBeGreaterThan(8);
    for (let i = 1; i < cameras.length; i++) {
        expect(cameras[i].k).toBeGreaterThanOrEqual(cameras[i - 1].k);
        expect((anchor.x - cameras[i].x) / cameras[i].k).toBeCloseTo((anchor.x - camera.x) / camera.k);
        expect((anchor.y - cameras[i].y) / cameras[i].k).toBeCloseTo((anchor.y - camera.y) / camera.k);
    }
    expect(cameras.at(-1)!.k).toBeCloseTo(camera.k * 1.1 ** 3);

    await page.mouse.move(640, 80);
    await page.mouse.wheel(0, 500);
    await page.mouse.down();
    const held = (await state(page)).camera;
    await page.mouse.move(690, 110);
    await page.mouse.up();
    await settle(page);
    const dragged = (await state(page)).camera;
    expect(dragged.k).toBe(held.k);
    expect(dragged.x - held.x).toBeCloseTo(50);
    expect(dragged.y - held.y).toBeCloseTo(30);
});

test("redraws everything after the WebGPU device is lost", async ({ page }, info) => {
    test.skip(info.project.name !== "webgpu", "WebGPU only");
    const before = await page.screenshot();
    await page.evaluate(() => window.videoCanvas!.engine["device"]!.destroy());
    await page.waitForTimeout(500);
    await settle(page);
    expect((await page.screenshot()).equals(before)).toBe(true);
});

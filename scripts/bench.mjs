// Usage: npm run bench [-- --headed --uncapped --software --nodes=200,1000]
// Drives the camera of the built app and compares the backends. fps depends heavily on the GPU, and is limited by the
// display unless --uncapped is given. --software makes WebGPU work without a GPU.
// "slow" counts frames longer than 1.5x the refresh interval, "main ms" is the main-thread time per frame,
// "ready ms" is the time from navigation until every node is drawn sharply.
import { chromium } from "@playwright/test";
import { preview } from "vite";

const DURATION = 4000;
const uncapped = process.argv.includes("--uncapped");
const flags = ["--no-sandbox", "--enable-experimental-web-platform-features"];
if (uncapped) flags.push("--disable-gpu-vsync", "--disable-frame-rate-limit");
if (process.argv.includes("--software")) {
    flags.push("--enable-unsafe-webgpu", "--use-webgpu-adapter=swiftshader", "--enable-features=Vulkan", "--use-vulkan=swiftshader", "--use-angle=swiftshader", "--ignore-gpu-blocklist");
}
const server = await preview({ preview: { port: 12002, strictPort: true }, logLevel: "error" });
const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH ?? "/usr/bin/chromium",
    headless: !process.argv.includes("--headed"),
    args: flags,
});

async function measure(backend, nodes, motion) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const opened = performance.now();
    await page.goto(`http://localhost:12002/?stress=${nodes}&backend=${backend}`);
    await page.waitForFunction((count) => window.videoCanvas?.engine.nodes.length === count, nodes);
    const actual = await page.evaluate(() => window.videoCanvas.engine.backend);
    if (actual !== backend) throw new Error(`${backend} is unavailable, the page fell back to ${actual}`);
    await page.waitForFunction(() => {
        const { engine } = window.videoCanvas;
        return engine.idle && [...engine.entries.values()].every((entry) => engine.dom || entry.slot);
    }, null, { timeout: 120_000 });
    const ready = performance.now() - opened;
    await page.waitForTimeout(500);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Performance.enable");
    const busy = async () => (await cdp.send("Performance.getMetrics")).metrics.find((metric) => metric.name === "TaskDuration").value * 1000;
    const before = await busy();
    const result = await page.evaluate(
        ([duration, motion]) =>
            new Promise((resolve) => {
                const { engine } = window.videoCanvas;
                const fit = engine.camera;
                const frames = [];
                let start;
                let last;
                const step = (now) => {
                    start ??= now;
                    if (last) frames.push(now - last);
                    last = now;
                    const wave = Math.sin((now - start) / 400);
                    const k = motion === "zoom" ? fit.k * (1.6 + wave * 0.6) : motion === "pan-100%" ? 1 : fit.k;
                    engine.setCamera({ x: fit.x + (motion === "zoom" ? 0 : wave * 300), y: fit.y, k });
                    if (now - start < duration) return requestAnimationFrame(step);
                    frames.sort((a, b) => a - b);
                    const refresh = frames[Math.floor(frames.length * 0.1)];
                    resolve({ slow: frames.filter((ms) => ms > refresh * 1.5).length, max: frames.at(-1), frames: frames.length, fps: (frames.length / (now - start)) * 1000, p95: frames[Math.floor(frames.length * 0.95)] });
                };
                requestAnimationFrame(step);
            }),
        [DURATION, motion],
    );
    const main = ((await busy()) - before) / result.frames;
    await page.close();
    return { ...result, main, ready };
}

const page = await browser.newPage();
await page.goto("http://localhost:12002/?backend=dom");
const info = await page.evaluate(async () => {
    const gl = document.createElement("canvas").getContext("webgl2");
    const adapter = (await navigator.gpu?.requestAdapter())?.info;
    return {
        browser: navigator.userAgent.match(/Chrome\/\S+/)?.[0],
        webgl: gl.getParameter(gl.getExtension("WEBGL_debug_renderer_info").UNMASKED_RENDERER_WEBGL),
        webgpu: adapter ? [adapter.vendor, adapter.architecture, adapter.description].filter(Boolean).join(" ") : null,
    };
});
await page.close();
console.log(info);

const round = (value) => Number(value.toFixed(1));
const rows = [];
const counts = process.argv.find((arg) => arg.startsWith("--nodes="))?.slice(8).split(",").map(Number);
const backends = info.webgpu ? ["dom", "webgl", "webgpu"] : ["dom", "webgl"];
for (const nodes of counts ?? [200, 1000, 2000]) {
    for (const motion of ["pan-fit", "zoom", "pan-100%"]) {
        for (const backend of backends) {
            const { fps, p95, main, slow, max, ready } = await measure(backend, nodes, motion);
            rows.push({ nodes, motion, backend, fps: round(fps), "p95 ms": round(p95), "max ms": round(max), slow, "main ms": round(main), "ready ms": Math.round(ready) });
        }
    }
}
console.table(rows);
await browser.close();
await server.close();

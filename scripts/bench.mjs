// Usage: npm run bench [-- --headed]
// Drives the camera of the built app and compares both backends. fps depends heavily on the GPU;
// "slow" counts frames longer than 1.5x the refresh interval, "main ms" is the main-thread time per frame.
import { chromium } from "@playwright/test";
import { preview } from "vite";

const DURATION = 4000;
const server = await preview({ preview: { port: 12002, strictPort: true }, logLevel: "error" });
const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH ?? "/usr/bin/chromium",
    headless: !process.argv.includes("--headed"),
    args: ["--no-sandbox", "--enable-experimental-web-platform-features"],
});

async function measure(backend, nodes, motion) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(`http://localhost:12002/?stress=${nodes}&backend=${backend}`);
    await page.waitForFunction((count) => window.videoCanvas?.engine.nodes.length === count, nodes);
    await page.waitForTimeout(500);
    await page.waitForFunction(() => window.videoCanvas.engine.idle, null, { timeout: 60_000 });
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
    return { ...result, main };
}

const rows = [];
for (const nodes of [200, 1000, 2000]) {
    for (const motion of ["pan-fit", "zoom", "pan-100%"]) {
        const row = { nodes, motion };
        for (const backend of ["dom", "canvas"]) {
            const { fps, p95, main, slow, max } = await measure(backend, nodes, motion);
            row[`${backend} fps`] = Number(fps.toFixed(1));
            row[`${backend} p95 ms`] = Number(p95.toFixed(1));
            row[`${backend} max ms`] = Number(max.toFixed(1));
            row[`${backend} slow`] = slow;
            row[`${backend} main ms`] = Number(main.toFixed(1));
        }
        rows.push(row);
    }
}
console.table(rows);
await browser.close();
await server.close();

// Usage: npm run bench [-- --headed --uncapped --software --nodes=200,1000]
//        npm run bench -- --headed --videos=4,9,16 [--file=clip.mp4]
// Drives the camera of the built app and compares the backends. fps depends heavily on the GPU, and is limited by the
// display unless --uncapped is given. --software makes WebGPU work without a GPU.
// "slow" counts frames longer than 1.5x the refresh interval, "main ms" is the main-thread time per frame,
// "ready ms" is the time from navigation until every node is drawn sharply.
// "video fps" is how many distinct video frames per second reached the screen, averaged over all videos, and
// "worst video" is the same for the slowest one.
import { chromium } from "@playwright/test";
import { preview } from "vite";

const URL = "http://localhost:12002/";
const DURATION = 4000;
const option = (name) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
const numbers = (name) => option(name)?.split(",").map(Number);
const uncapped = process.argv.includes("--uncapped");
const flags = ["--no-sandbox", "--enable-experimental-web-platform-features"];
if (uncapped) flags.push("--disable-gpu-vsync", "--disable-frame-rate-limit");
if (process.argv.includes("--software")) {
    flags.push("--enable-unsafe-webgpu", "--use-webgpu-adapter=swiftshader", "--enable-features=Vulkan", "--use-vulkan=swiftshader", "--use-angle=swiftshader", "--ignore-gpu-blocklist");
}
const server = await preview({ preview: { port: 12002, strictPort: true }, logLevel: "error" });
const executablePath = process.env.CHROMIUM_PATH ?? (process.platform === "linux" ? "/usr/bin/chromium" : undefined);
const browser = await chromium.launch({
    // Without a path, Playwright locates the installed Chrome.
    ...(executablePath ? { executablePath } : { channel: "chrome" }),
    headless: !process.argv.includes("--headed"),
    args: flags,
});
const round = (value) => Number(value.toFixed(1));

async function openPage(backend, stress = 0) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(`${URL}?backend=${backend}${stress ? `&stress=${stress}` : ""}`);
    await page.waitForFunction((count) => window.videoCanvas && (!count || window.videoCanvas.engine.nodes.length === count), stress);
    const actual = await page.evaluate(() => window.videoCanvas.engine.backend);
    if (actual !== backend) throw new Error(`${backend} is unavailable, the page fell back to ${actual}`);
    return page;
}

const allDrawn = (page) =>
    page.waitForFunction(() => {
        const { engine } = window.videoCanvas;
        return engine.idle && [...engine.entries.values()].every((entry) => engine.dom || entry.slot);
    }, null, { timeout: 120_000 });

/** Moves the camera for DURATION and returns the columns shared by all tables. */
async function measure(page, motion) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Performance.enable");
    const busy = async () => (await cdp.send("Performance.getMetrics")).metrics.find((metric) => metric.name === "TaskDuration").value * 1000;
    const before = await busy();
    const { frames, elapsed } = await page.evaluate(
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
                    if (motion === "zoom") engine.setCamera({ ...fit, k: fit.k * (1.6 + wave * 0.6) });
                    // Never larger than the fitted view, so that every video stays visible.
                    else if (motion === "zoom-out") engine.setCamera({ ...fit, k: fit.k * (0.8 + wave * 0.2) });
                    else if (motion !== "still") engine.setCamera({ ...fit, x: fit.x + wave * 300, k: motion === "pan-100%" ? 1 : fit.k });
                    if (now - start < duration) return requestAnimationFrame(step);
                    resolve({ frames, elapsed: now - start });
                };
                requestAnimationFrame(step);
            }),
        [DURATION, motion],
    );
    const main = ((await busy()) - before) / frames.length;
    frames.sort((a, b) => a - b);
    const refresh = frames[Math.floor(frames.length * 0.1)];
    return {
        fps: round((frames.length / elapsed) * 1000),
        "p95 ms": round(frames[Math.floor(frames.length * 0.95)]),
        "max ms": round(frames.at(-1)),
        slow: frames.filter((ms) => ms > refresh * 1.5).length,
        "main ms": round(main),
    };
}

async function benchNodes(counts, backends) {
    const rows = [];
    for (const nodes of counts) {
        for (const motion of ["pan-fit", "zoom", "pan-100%"]) {
            for (const backend of backends) {
                const opened = performance.now();
                const page = await openPage(backend, nodes);
                await allDrawn(page);
                const ready = Math.round(performance.now() - opened);
                await page.waitForTimeout(500);
                rows.push({ nodes, motion, backend, ...(await measure(page, motion)), "ready ms": ready });
                await page.close();
            }
        }
    }
    return rows;
}

/** Records a moving 720p test pattern, long enough that no video loops while it is measured. */
async function recordClip() {
    const page = await browser.newPage();
    await page.goto(`${URL}?backend=dom`);
    const { type, data } = await page.evaluate(async () => {
        const canvas = document.createElement("canvas");
        canvas.width = 1280;
        canvas.height = 720;
        const context = canvas.getContext("2d");
        let frame = 0;
        const draw = () => {
            frame++;
            for (let i = 0; i < 16; i++) {
                context.fillStyle = `hsl(${i * 22 + frame * 3} 80% 50%)`;
                context.fillRect(i * 80, 0, 80, 720);
            }
            context.fillStyle = "#fff";
            context.fillRect((frame * 12) % 1280, 200, 120, 320);
            context.font = "160px sans-serif";
            context.fillText(String(frame), 60, 160);
        };
        draw();
        const timer = setInterval(draw, 1000 / 30);
        const type = ["video/mp4;codecs=avc1.42E01F", "video/webm;codecs=vp8"].find((item) => MediaRecorder.isTypeSupported(item));
        const recorder = new MediaRecorder(canvas.captureStream(30), { mimeType: type, videoBitsPerSecond: 6_000_000 });
        const parts = [];
        recorder.ondataavailable = (event) => parts.push(event.data);
        recorder.start();
        await new Promise((resolve) => setTimeout(resolve, 10_000));
        await new Promise((resolve) => {
            recorder.onstop = resolve;
            recorder.stop();
        });
        clearInterval(timer);
        const reader = new FileReader();
        await new Promise((resolve) => {
            reader.onload = resolve;
            reader.readAsDataURL(new Blob(parts));
        });
        return { type, data: reader.result.split(",")[1] };
    });
    await page.close();
    console.log(`clip: 1280x720, ${type}`);
    const mimeType = type.split(";")[0];
    return { name: `clip.${mimeType.split("/")[1]}`, mimeType, buffer: Buffer.from(data, "base64") };
}

async function playVideos(page, clip, count) {
    await page.setInputFiles("input[accept^=image]", clip);
    await page.waitForFunction(() => window.videoCanvas.engine.nodes.some((node) => node.type === "video"));
    await page.evaluate((count) => {
        const { engine, store } = window.videoCanvas;
        const source = engine.nodes.find((node) => node.type === "video");
        const columns = Math.ceil(Math.sqrt(count));
        const nodes = Array.from({ length: count }, (_, i) => ({ ...source, id: `v${i}`, x: (i % columns) * (source.w + 40), y: Math.floor(i / columns) * (source.h + 40) }));
        store.commit({ nodes, edges: [] });
    }, count);
    await page.waitForFunction((count) => {
        const videos = [...document.querySelectorAll("video")];
        return videos.length === count && videos.every((video) => video.readyState >= 3);
    }, count);
    await page.evaluate(async () => {
        const { engine } = window.videoCanvas;
        engine.fit();
        const shown = (window.shownFrames = new Map());
        for (const video of document.querySelectorAll("video")) {
            const stats = { count: 0, current: -1, uploaded: -1 };
            shown.set(video.closest(".node"), stats);
            const onFrame = (_, { mediaTime }) => {
                stats.current = mediaTime;
                if (engine.dom) stats.count++;
                video.requestVideoFrameCallback(onFrame);
            };
            video.requestVideoFrameCallback(onFrame);
            video.muted = true;
        }
        if (!engine.dom) {
            const upload = engine.scene.upload.bind(engine.scene);
            engine.scene.upload = (el, ...rest) => {
                upload(el, ...rest);
                const stats = shown.get(el);
                // The controls also cause uploads, so only count those with a new video frame.
                if (stats.current !== stats.uploaded) stats.count++;
                stats.uploaded = stats.current;
            };
        }
        await Promise.all([...document.querySelectorAll("video")].map((video) => video.play()));
    });
    await page.waitForTimeout(1000);
}

async function benchVideos(counts) {
    const clip = option("file") ?? (await recordClip());
    const rows = [];
    for (const videos of counts) {
        for (const motion of ["still", "pan-fit", "zoom-out"]) {
            for (const backend of ["dom", "webgl"]) {
                const page = await openPage(backend);
                await playVideos(page, clip, videos);
                const shown = () => page.evaluate(() => ({ time: performance.now(), counts: [...window.shownFrames.values()].map((stats) => stats.count) }));
                const before = await shown();
                const result = await measure(page, motion);
                const after = await shown();
                const rates = after.counts.map((count, i) => ((count - before.counts[i]) / (after.time - before.time)) * 1000);
                rows.push({ videos, motion, backend, ...result, "video fps": round(rates.reduce((a, b) => a + b) / videos), "worst video": round(Math.min(...rates)) });
                await page.close();
            }
        }
    }
    return rows;
}

const page = await browser.newPage();
await page.goto(`${URL}?backend=dom`);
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

const videos = numbers("videos");
console.table(videos ? await benchVideos(videos) : await benchNodes(numbers("nodes") ?? [200, 1000, 2000], info.webgpu ? ["dom", "webgl", "webgpu"] : ["dom", "webgl"]));
await browser.close();
await server.close();

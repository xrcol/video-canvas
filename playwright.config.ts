import { defineConfig } from "@playwright/test";

const launch = (args: string[]) => ({ launchOptions: { executablePath: process.env.CHROMIUM_PATH ?? "/usr/bin/chromium", args: ["--no-sandbox", ...args] } });

// Without a GPU, Chromium's default software compositor loses the device as soon as a WebGPU canvas is shown.
const SOFTWARE_WEBGPU = ["--enable-unsafe-webgpu", "--use-webgpu-adapter=swiftshader", "--enable-features=Vulkan", "--enable-experimental-web-platform-features", "--use-vulkan=swiftshader", "--use-angle=swiftshader", "--ignore-gpu-blocklist"];

export default defineConfig({
    testDir: "tests/e2e",
    use: { baseURL: "http://localhost:12001", viewport: { width: 1280, height: 800 } },
    webServer: {
        command: "npm run build && exec node node_modules/vite/bin/vite.js preview --port 12001 --strictPort",
        url: "http://localhost:12001",
        // Vite only releases its lock file on a graceful exit.
        gracefulShutdown: { signal: "SIGTERM", timeout: 5000 },
    },
    projects: [
        // What chrome://flags/#canvas-draw-element turns on.
        { name: "webgl", use: launch(["--enable-features=CanvasDrawElement"]) },
        // The current revision of the specification, with different geometry semantics.
        { name: "webgl (experimental)", use: launch(["--enable-experimental-web-platform-features"]) },
        { name: "webgpu", use: launch(SOFTWARE_WEBGPU) },
        // Chrome 157+ enables the API by default.
        { name: "dom", use: launch(["--disable-features=CanvasDrawElement"]) },
    ],
});

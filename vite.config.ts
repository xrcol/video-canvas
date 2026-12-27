import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

const server = { host: "0.0.0.0", port: 12000, allowedHosts: true as const };

export default defineConfig({
    plugins: [react()],
    server,
    preview: server,
    test: { include: ["tests/unit/**/*.test.ts"] },
});

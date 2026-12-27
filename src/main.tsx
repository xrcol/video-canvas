import { useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";

import { App, type AppProps } from "./App";
import type { Backend } from "./engine/engine";
import { requestGpuDevice } from "./engine/gpu-scene";
import { supportsHtmlInCanvas } from "./engine/html-in-canvas";
import { Library } from "./state/library";
import { stressDoc } from "./state/nodes";
import { CanvasStore } from "./state/store";
import "./styles.css";

function LibraryApp({ library, ...props }: Omit<AppProps, "store" | "library"> & { library: Library }) {
    const { store } = useSyncExternalStore(library.subscribe, library.get);
    return <App {...props} library={library} store={store} />;
}

const params = new URLSearchParams(location.search);
const stress = Number(params.get("stress"));
const requested = params.get("backend");
const drawable = requested !== "dom" && supportsHtmlInCanvas();
const device = drawable && requested === "webgpu" ? await requestGpuDevice() : null;
const backend: Backend = !drawable ? "dom" : device ? "webgpu" : "webgl";
const props = { backend, device, gpuMissing: requested === "webgpu" && !device };

createRoot(document.getElementById("root")!).render(
    stress ? <App {...props} library={null} store={new CanvasStore(stressDoc(stress))} /> : <LibraryApp {...props} library={await Library.load()} />,
);

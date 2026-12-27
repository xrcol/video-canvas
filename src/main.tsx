import { createRoot } from "react-dom/client";

import { App } from "./App";
import { supportsHtmlInCanvas } from "./engine/html-in-canvas";
import { stressDoc, welcomeDoc } from "./state/nodes";
import { loadDoc, saveDoc } from "./state/persistence";
import { CanvasStore } from "./state/store";
import "./styles.css";

const SAVE_DELAY = 400;

function autosave(store: CanvasStore) {
    let saved = store.get().doc;
    let timer = 0;
    const flush = () => {
        clearTimeout(timer);
        const { doc } = store.get();
        if (doc === saved) return;
        saved = doc;
        void saveDoc(doc);
    };
    store.subscribe(() => {
        clearTimeout(timer);
        timer = window.setTimeout(flush, SAVE_DELAY);
    });
    window.addEventListener("pagehide", flush);
}

const params = new URLSearchParams(location.search);
const stress = Number(params.get("stress"));
const backend = params.get("backend") !== "dom" && supportsHtmlInCanvas() ? "html-in-canvas" : "dom";
const store = new CanvasStore(stress ? stressDoc(stress) : ((await loadDoc()) ?? welcomeDoc()));
if (!stress) autosave(store);

createRoot(document.getElementById("root")!).render(<App store={store} backend={backend} />);

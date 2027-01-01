import type { CanvasDoc } from "../engine/types";
import { assetLibrary } from "./assets";
import { packCanvas, unpackCanvas } from "./canvas-file";
import { welcomeDoc } from "./nodes";
import { type CanvasInfo, addCanvas, deleteCanvas, listCanvases, loadAsset, loadDoc, loadLists, renameCanvas, saveDoc } from "./persistence";
import { CanvasStore } from "./store";

type LibraryState = { canvases: CanvasInfo[]; current: string; store: CanvasStore };

const SAVE_DELAY = 400;
const LAST_OPENED_KEY = "video-canvas:last-opened";

function autosave(id: string, store: CanvasStore) {
    let saved = store.get().doc;
    let timer = 0;
    const flush = () => {
        clearTimeout(timer);
        const { doc } = store.get();
        if (doc === saved) return;
        saved = doc;
        void saveDoc(id, doc);
    };
    store.subscribe(() => {
        clearTimeout(timer);
        timer = window.setTimeout(flush, SAVE_DELAY);
    });
    window.addEventListener("pagehide", flush);
}

/** All canvases and the one being shown. */
export class Library {
    private state!: LibraryState;
    /** Kept for the whole session, so that undo still works after switching back. */
    private stores = new Map<string, Promise<CanvasStore>>();
    private listeners = new Set<() => void>();

    private constructor() {}

    static async load() {
        const library = new Library();
        const { canvases, assets } = await loadLists();
        assetLibrary.update(assets);
        const last = localStorage.getItem(LAST_OPENED_KEY);
        const first = canvases.find(({ id }) => id === last) ?? canvases[0];
        if (first) await library.show(first.id, canvases);
        else await library.add("画布 1", welcomeDoc());
        return library;
    }

    get = () => this.state;

    subscribe = (listener: () => void) => {
        this.listeners.add(listener);
        return () => void this.listeners.delete(listener);
    };

    open(id: string) {
        return this.show(id, this.state.canvases);
    }

    create() {
        const names = new Set(this.state.canvases.map(({ name }) => name));
        let number = this.state.canvases.length + 1;
        while (names.has(`画布 ${number}`)) number++;
        return this.add(`画布 ${number}`, { nodes: [], edges: [] });
    }

    async rename(id: string, name: string) {
        this.update({ canvases: await renameCanvas(id, name) });
    }

    async remove(id: string) {
        const { canvases, current } = this.state;
        if (id === current) {
            const index = canvases.findIndex((item) => item.id === id);
            const next = canvases[index + 1] ?? canvases[index - 1];
            await (next ? this.open(next.id) : this.create());
        }
        this.update({ canvases: await deleteCanvas(id) });
        this.stores.delete(id);
    }

    async export() {
        const { canvases, current, store } = this.state;
        const { doc } = store.get();
        const { name } = canvases.find(({ id }) => id === current)!;
        const media = new Map<string, Blob>();
        for (const { assetId } of doc.nodes) {
            const blob = assetId && !media.has(assetId) && (await loadAsset(assetId));
            if (blob) media.set(assetId, blob);
        }
        return { name, file: packCanvas({ name, doc, media }) };
    }

    /** Always adds a canvas, existing ones are never changed. */
    async import(file: Blob) {
        const { name, doc, media } = await unpackCanvas(file);
        await this.add(name, doc, media);
    }

    /** Names of the canvases that show each asset, including changes that are not saved yet. */
    async assetUsage() {
        const usage = new Map<string, string[]>();
        for (const { id, name } of await listCanvases()) {
            const doc = (await this.stores.get(id))?.get().doc ?? (await loadDoc(id));
            for (const assetId of new Set(doc?.nodes.map((node) => node.assetId))) {
                if (assetId) usage.set(assetId, [...(usage.get(assetId) ?? []), name]);
            }
        }
        return usage;
    }

    private async add(name: string, doc: CanvasDoc, media: ReadonlyMap<string, Blob> = new Map()) {
        const id = crypto.randomUUID();
        const { canvases, assets } = await addCanvas({ id, name }, doc, media);
        assetLibrary.update(assets);
        await this.show(id, canvases);
    }

    private async show(id: string, canvases: CanvasInfo[]) {
        let store = this.stores.get(id);
        if (!store) {
            store = this.loadStore(id);
            this.stores.set(id, store);
            store.catch(() => this.stores.delete(id));
        }
        this.update({ canvases, current: id, store: await store });
        localStorage.setItem(LAST_OPENED_KEY, id);
    }

    private async loadStore(id: string) {
        const doc = await loadDoc(id);
        if (!doc) throw new Error("画布已不存在，可能在其他标签页中被删除");
        const store = new CanvasStore(doc);
        autosave(id, store);
        return store;
    }

    private update(patch: Partial<LibraryState>) {
        this.state = { ...this.state, ...patch };
        for (const listener of this.listeners) listener();
    }
}

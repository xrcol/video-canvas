import type { CanvasDoc } from "../engine/types";

export type CanvasInfo = { id: string; name: string };

/** The canvas list lives next to the documents, whose keys are canvas ids. */
const LIST_KEY = "canvases";
/** Key of the only document before there were multiple canvases. It stays in use as a canvas id. */
const LEGACY_ID = "current";

const request = <T,>(req: IDBRequest<T>) =>
    new Promise<T>((resolve, reject) => {
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });

let database: Promise<IDBDatabase> | undefined;

function open() {
    database ??= (() => {
        const req = indexedDB.open("video-canvas", 1);
        req.onupgradeneeded = () => {
            req.result.createObjectStore("docs");
            req.result.createObjectStore("assets");
        };
        return request(req);
    })();
    return database;
}

async function store(name: "docs" | "assets", mode: IDBTransactionMode) {
    return (await open()).transaction(name, mode).objectStore(name);
}

const committed = (tx: IDBTransaction) =>
    new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
    });

/** Lists the canvases and removes documents and media that no canvas uses. */
export async function loadCanvases(): Promise<CanvasInfo[]> {
    const tx = (await open()).transaction(["docs", "assets"], "readwrite");
    const docs = tx.objectStore("docs");
    const assets = tx.objectStore("assets");
    const keys = await request(docs.getAllKeys());
    const list: CanvasInfo[] = (await request(docs.get(LIST_KEY))) ?? (keys.includes(LEGACY_ID) ? [{ id: LEGACY_ID, name: "画布 1" }] : []);
    docs.put(list, LIST_KEY);

    // Deleted media is kept during a session so that undo works, and collected on the next load.
    const used = new Set<IDBValidKey>();
    for (const key of keys) {
        if (key === LIST_KEY) continue;
        if (!list.some(({ id }) => id === key)) {
            docs.delete(key);
            continue;
        }
        const doc: CanvasDoc = await request(docs.get(key));
        for (const { assetId } of doc.nodes) if (assetId) used.add(assetId);
    }
    for (const key of await request(assets.getAllKeys())) if (!used.has(key)) assets.delete(key);
    return list;
}

/** Changes the stored list rather than a copy in memory, which another tab may have made stale. */
async function updateList(docs: IDBObjectStore, change: (list: CanvasInfo[]) => CanvasInfo[]) {
    const list = change((await request(docs.get(LIST_KEY))) ?? []);
    docs.put(list, LIST_KEY);
    return list;
}

/** Stores a canvas together with its media, or nothing at all. */
export async function addCanvas(info: CanvasInfo, doc: CanvasDoc, media: ReadonlyMap<string, Blob>) {
    const tx = (await open()).transaction(["docs", "assets"], "readwrite");
    const done = committed(tx);
    for (const [id, blob] of media) tx.objectStore("assets").put(blob, id);
    tx.objectStore("docs").put(doc, info.id);
    const [list] = await Promise.all([updateList(tx.objectStore("docs"), (items) => [...items, info]), done]);
    return list;
}

export async function renameCanvas(id: string, name: string) {
    return updateList(await store("docs", "readwrite"), (items) => items.map((item) => (item.id === id ? { ...item, name } : item)));
}

export async function deleteCanvas(id: string) {
    const docs = await store("docs", "readwrite");
    docs.delete(id);
    return updateList(docs, (items) => items.filter((item) => item.id !== id));
}

export async function loadDoc(id: string): Promise<CanvasDoc | undefined> {
    return request((await store("docs", "readonly")).get(id));
}

/** A single request, because it also has to work while the page is closing. */
export async function saveDoc(id: string, doc: CanvasDoc) {
    await request((await store("docs", "readwrite")).put(doc, id));
}

export async function loadAsset(id: string): Promise<Blob | undefined> {
    return request((await store("assets", "readonly")).get(id));
}

export async function saveAsset(blob: Blob) {
    const id = crypto.randomUUID();
    await request((await store("assets", "readwrite")).put(blob, id));
    return id;
}

const urls = new Map<string, Promise<string>>();

export function assetUrl(id: string) {
    let url = urls.get(id);
    if (!url) {
        url = (async () => {
            const blob = await loadAsset(id);
            if (!blob) throw new Error("素材已丢失");
            return URL.createObjectURL(blob);
        })();
        urls.set(id, url);
    }
    return url;
}

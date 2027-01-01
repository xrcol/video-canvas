import type { CanvasDoc } from "../engine/types";

export type CanvasInfo = { id: string; name: string };
export type AssetInfo = { id: string; name: string; type: "image" | "video"; size: number };

/** The lists live next to the documents, whose keys are canvas ids. */
const LIST_KEY = "canvases";
const ASSETS_KEY = "assets";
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

/** Describes media by the first node that shows it. */
function assetsIn(doc: CanvasDoc) {
    const found = new Map<string, Omit<AssetInfo, "size">>();
    for (const { assetId, type, title } of doc.nodes) {
        if (assetId && type !== "text" && !found.has(assetId)) found.set(assetId, { id: assetId, name: title, type });
    }
    return found;
}

/** Reads both lists, and removes documents and media that belong to neither of them. */
export async function loadLists(): Promise<{ canvases: CanvasInfo[]; assets: AssetInfo[] }> {
    const tx = (await open()).transaction(["docs", "assets"], "readwrite");
    const docs = tx.objectStore("docs");
    const blobs = tx.objectStore("assets");
    const keys = await request(docs.getAllKeys());
    const canvases: CanvasInfo[] = (await request(docs.get(LIST_KEY))) ?? (keys.includes(LEGACY_ID) ? [{ id: LEGACY_ID, name: "画布 1" }] : []);
    docs.put(canvases, LIST_KEY);

    const assets: AssetInfo[] = (await request(docs.get(ASSETS_KEY))) ?? [];
    const listed = new Set<IDBValidKey>(assets.map(({ id }) => id));
    for (const key of keys) {
        if (key === LIST_KEY || key === ASSETS_KEY) continue;
        if (!canvases.some(({ id }) => id === key)) {
            docs.delete(key);
            continue;
        }
        // Media imported before there was an asset list is only known from the documents.
        for (const [id, info] of assetsIn(await request(docs.get(key)))) {
            const blob: Blob | undefined = listed.has(id) ? undefined : await request(blobs.get(id));
            if (!blob) continue;
            listed.add(id);
            assets.push({ ...info, size: blob.size });
        }
    }
    docs.put(assets, ASSETS_KEY);
    for (const key of await request(blobs.getAllKeys())) if (!listed.has(key)) blobs.delete(key);
    return { canvases, assets };
}

/** Changes the stored list rather than a copy in memory, which another tab may have made stale. */
async function updateList<T extends CanvasInfo | AssetInfo>(docs: IDBObjectStore, key: string, change: (list: T[]) => T[]) {
    const list = change((await request(docs.get(key))) ?? []);
    docs.put(list, key);
    return list;
}

/** Stores a canvas together with its media, or nothing at all. */
export async function addCanvas(info: CanvasInfo, doc: CanvasDoc, media: ReadonlyMap<string, Blob>) {
    const tx = (await open()).transaction(["docs", "assets"], "readwrite");
    const done = committed(tx);
    const docs = tx.objectStore("docs");
    for (const [id, blob] of media) tx.objectStore("assets").put(blob, id);
    docs.put(doc, info.id);
    const added = [...assetsIn(doc).values()].flatMap((asset) => {
        const blob = media.get(asset.id);
        return blob ? [{ ...asset, size: blob.size }] : [];
    });
    const [canvases, assets] = await Promise.all([
        updateList<CanvasInfo>(docs, LIST_KEY, (items) => [...items, info]),
        updateList<AssetInfo>(docs, ASSETS_KEY, (items) => [...items, ...added]),
        done,
    ]);
    return { canvases, assets };
}

export async function listCanvases(): Promise<CanvasInfo[]> {
    return (await request((await store("docs", "readonly")).get(LIST_KEY))) ?? [];
}

export async function renameCanvas(id: string, name: string) {
    return updateList<CanvasInfo>(await store("docs", "readwrite"), LIST_KEY, (items) => items.map((item) => (item.id === id ? { ...item, name } : item)));
}

export async function deleteCanvas(id: string) {
    const docs = await store("docs", "readwrite");
    docs.delete(id);
    return updateList<CanvasInfo>(docs, LIST_KEY, (items) => items.filter((item) => item.id !== id));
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

const urls = new Map<string, Promise<string>>();

export async function saveAsset(info: AssetInfo, blob: Blob) {
    const tx = (await open()).transaction(["docs", "assets"], "readwrite");
    const done = committed(tx);
    tx.objectStore("assets").put(blob, info.id);
    const [list] = await Promise.all([updateList<AssetInfo>(tx.objectStore("docs"), ASSETS_KEY, (items) => [...items, info]), done]);
    return list;
}

export async function renameAsset(id: string, name: string) {
    return updateList<AssetInfo>(await store("docs", "readwrite"), ASSETS_KEY, (items) => items.map((item) => (item.id === id ? { ...item, name } : item)));
}

export async function deleteAssets(ids: ReadonlySet<string>) {
    const tx = (await open()).transaction(["docs", "assets"], "readwrite");
    const done = committed(tx);
    for (const id of ids) tx.objectStore("assets").delete(id);
    const [list] = await Promise.all([updateList<AssetInfo>(tx.objectStore("docs"), ASSETS_KEY, (items) => items.filter((item) => !ids.has(item.id))), done]);
    for (const id of ids) {
        void urls.get(id)?.then(URL.revokeObjectURL, () => {});
        urls.delete(id);
    }
    return list;
}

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

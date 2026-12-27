import type { CanvasDoc } from "../engine/types";

const DOC_KEY = "current";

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

export async function loadDoc(): Promise<CanvasDoc | undefined> {
    const doc: CanvasDoc | undefined = await request((await store("docs", "readonly")).get(DOC_KEY));
    // Deleted media is kept during a session so that undo works, and collected on the next load.
    const used = new Set<IDBValidKey>(doc?.nodes.flatMap((node) => node.assetId ?? []));
    const assets = await store("assets", "readwrite");
    for (const key of await request(assets.getAllKeys())) if (!used.has(key)) assets.delete(key);
    return doc;
}

export async function saveDoc(doc: CanvasDoc) {
    await request((await store("docs", "readwrite")).put(doc, DOC_KEY));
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
            const blob: Blob | undefined = await request((await store("assets", "readonly")).get(id));
            if (!blob) throw new Error("素材已丢失");
            return URL.createObjectURL(blob);
        })();
        urls.set(id, url);
    }
    return url;
}

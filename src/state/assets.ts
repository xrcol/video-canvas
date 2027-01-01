import { type AssetInfo, deleteAssets, renameAsset, saveAsset } from "./persistence";

let assets: AssetInfo[] = [];
const listeners = new Set<() => void>();

function update(next: AssetInfo[]) {
    assets = next;
    for (const listener of listeners) listener();
}

/** Images and videos shared by all canvases, oldest first. They stay until the user deletes them. */
export const assetLibrary = {
    get: () => assets,
    subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => void listeners.delete(listener);
    },
    update,
    rename: async (id: string, name: string) => update(await renameAsset(id, name)),
    remove: async (ids: ReadonlySet<string>) => update(await deleteAssets(ids)),
};

export async function mediaSize(url: string, type: AssetInfo["type"]) {
    if (type === "image") {
        const image = new Image();
        image.src = url;
        await image.decode();
        return { w: image.naturalWidth, h: image.naturalHeight };
    }
    const el = document.createElement("video");
    el.preload = "metadata";
    el.src = url;
    await new Promise((resolve, reject) => {
        el.onloadedmetadata = resolve;
        el.onerror = () => reject(new Error("浏览器无法解码该视频"));
    });
    return { w: el.videoWidth, h: el.videoHeight };
}

/** Skips files that are not media and reports media the browser cannot decode. */
export async function importAssets(files: Iterable<File>, onError: (message: string) => void) {
    const added: AssetInfo[] = [];
    for (const file of files) {
        const type = /^(image|video)\//.exec(file.type)?.[1] as AssetInfo["type"] | undefined;
        if (!type) continue;
        const url = URL.createObjectURL(file);
        try {
            await mediaSize(url, type);
            const info: AssetInfo = { id: crypto.randomUUID(), name: file.name, type, size: file.size };
            update(await saveAsset(info, file));
            added.push(info);
        } catch (error) {
            onError(`无法导入 ${file.name}：${(error as Error).message}`);
        } finally {
            URL.revokeObjectURL(url);
        }
    }
    return added;
}

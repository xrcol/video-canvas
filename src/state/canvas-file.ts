import type { CanvasDoc, CanvasNode } from "../engine/types";

/**
 * Layout: magic, JSON length (uint32, little endian), JSON, then the media bytes back to back.
 * Media is never read into memory, so large videos can be exported and imported.
 */
const MAGIC = "VCANVAS1";
const PREFIX_SIZE = MAGIC.length + 4;

export const FILE_EXTENSION = ".vcanvas";

type Header = { name: string; doc: CanvasDoc; media: { id: string; type: string; size: number }[] };

export type CanvasFile = { name: string; doc: CanvasDoc; media: Map<string, Blob> };

export function packCanvas({ name, doc, media }: CanvasFile) {
    const header: Header = { name, doc, media: [...media].map(([id, { type, size }]) => ({ id, type, size })) };
    const json = new TextEncoder().encode(JSON.stringify(header));
    const length = new DataView(new ArrayBuffer(4));
    length.setUint32(0, json.length, true);
    return new Blob([MAGIC, length, json, ...media.values()]);
}

/** Checks the file and gives nodes, edges and media new ids, so that it can be imported repeatedly. */
export async function unpackCanvas(file: Blob): Promise<CanvasFile> {
    const prefix = await file.slice(0, PREFIX_SIZE).arrayBuffer();
    if (prefix.byteLength < PREFIX_SIZE || new TextDecoder().decode(prefix.slice(0, MAGIC.length)) !== MAGIC) throw new Error("不是画布文件");
    let offset = PREFIX_SIZE + new DataView(prefix).getUint32(MAGIC.length, true);
    try {
        const header: Header = JSON.parse(await file.slice(PREFIX_SIZE, offset).text());
        const mediaIds = new Map<string, string>();
        const media = new Map<string, Blob>();
        for (const { id, type, size } of header.media) {
            const end = offset + size;
            if (!(size >= 0 && end <= file.size)) throw new Error("truncated");
            mediaIds.set(id, crypto.randomUUID());
            media.set(mediaIds.get(id)!, file.slice(offset, end, String(type)));
            offset = end;
        }
        return { name: String(header.name), doc: renewIds(header.doc, mediaIds), media };
    } catch (error) {
        throw new Error("画布文件已损坏", { cause: error });
    }
}

function renewIds(doc: CanvasDoc, mediaIds: Map<string, string>): CanvasDoc {
    const nodeIds = new Map<string, string>();
    const nodes = doc.nodes.map(({ id, type, title, text, assetId, x, y, w, h }): CanvasNode => {
        if (!["text", "image", "video"].includes(type) || ![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) throw new Error("invalid node");
        nodeIds.set(id, crypto.randomUUID());
        const node: CanvasNode = { id: nodeIds.get(id)!, type, title: String(title), x, y, w, h };
        if (type === "text") node.text = String(text ?? "");
        // Media that was already missing during the export keeps showing as missing.
        else node.assetId = mediaIds.get(assetId!) ?? crypto.randomUUID();
        return node;
    });
    const edges = doc.edges.map(({ from, to }) => {
        if (!nodeIds.has(from) || !nodeIds.has(to)) throw new Error("invalid edge");
        return { id: crypto.randomUUID(), from: nodeIds.get(from)!, to: nodeIds.get(to)! };
    });
    return { nodes, edges };
}

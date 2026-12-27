import type { CanvasDoc, CanvasNode, Point } from "../engine/types";
import { saveAsset } from "./persistence";

export const MIN_NODE_SIZE = { w: 160, h: 100 };

const MEDIA_WIDTH = 360;
const VIDEO_BAR_HEIGHT = 40;

export function textNode(center: Point, text = "", title = "文本"): CanvasNode {
    return { id: crypto.randomUUID(), type: "text", title, text, x: center.x - 140, y: center.y - 90, w: 280, h: 180 };
}

async function mediaSize(url: string, video: boolean) {
    if (!video) {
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

export async function mediaNode(file: File, center: Point): Promise<CanvasNode> {
    const video = file.type.startsWith("video/");
    const url = URL.createObjectURL(file);
    const natural = await mediaSize(url, video).finally(() => URL.revokeObjectURL(url));
    const w = MEDIA_WIDTH;
    const h = Math.round((w * natural.h) / natural.w) + (video ? VIDEO_BAR_HEIGHT : 0);
    return { id: crypto.randomUUID(), type: video ? "video" : "image", title: file.name, assetId: await saveAsset(file), x: center.x - w / 2, y: center.y - h / 2, w, h };
}

export function welcomeDoc(): CanvasDoc {
    const nodes = [
        textNode({ x: 0, y: 0 }, "双击空白处新建文本，双击节点进入编辑。\n\n把图片或视频拖进来，会生成媒体节点。", "开始"),
        textNode({ x: 400, y: -120 }, "拖动空白处平移，滚轮缩放。\nCtrl / Cmd + 拖动可以框选。", "视图"),
        textNode({ x: 400, y: 120 }, "悬停节点，从右侧圆点拖到另一个节点即可连线。", "连线"),
    ];
    return { nodes, edges: nodes.slice(1).map((node) => ({ id: crypto.randomUUID(), from: nodes[0].id, to: node.id })) };
}

/** Synthetic document for `?stress=N`. */
export function stressDoc(count: number): CanvasDoc {
    const columns = Math.ceil(Math.sqrt(count * 1.4));
    const nodes = Array.from({ length: count }, (_, i): CanvasNode => ({
        ...textNode({ x: (i % columns) * 340, y: Math.floor(i / columns) * 240 }, `第 ${i} 个节点。The quick brown fox jumps over the lazy dog.\n\n用于压力测试的多行文本内容，包含换行与中英文混排。`, `节点 ${i}`),
        id: `n${i}`,
    }));
    const edges = nodes.slice(1).flatMap((node, i) => ((i + 1) % columns ? [{ id: `e${i}`, from: `n${i}`, to: node.id }] : []));
    return { nodes, edges };
}

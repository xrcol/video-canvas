import { Film, Pencil, Trash2, Upload, X } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { assetLibrary, importAssets } from "../state/assets";
import type { Library } from "../state/library";
import { type AssetInfo, assetUrl } from "../state/persistence";
import { ASSET_DRAG_TYPE } from "./interactions";
import { NameInput } from "./NameInput";

const FILTERS = [
    { value: "all", label: "全部" },
    { value: "image", label: "图片" },
    { value: "video", label: "视频" },
] as const;

const formatSize = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.ceil(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);
const totalSize = (assets: AssetInfo[]) => formatSize(assets.reduce((sum, { size }) => sum + size, 0));

type AssetPanelProps = { library: Library; onInsert: (asset: AssetInfo) => void; onMessage: (message: string) => void; onClose: () => void };

export function AssetPanel({ library, onInsert, onMessage, onClose }: AssetPanelProps) {
    const assets = useSyncExternalStore(assetLibrary.subscribe, assetLibrary.get);
    const [filter, setFilter] = useState<(typeof FILTERS)[number]["value"]>("all");
    const [query, setQuery] = useState("");
    const [renaming, setRenaming] = useState<string | null>(null);
    const fileInput = useRef<HTMLInputElement>(null);
    const shown = assets.filter(({ name, type }) => (filter === "all" || filter === type) && name.toLowerCase().includes(query.trim().toLowerCase())).reverse();

    const run = (label: string, action: () => Promise<void>) => {
        action().catch((error: Error) => onMessage(`${label}失败：${error.message}`));
    };
    const remove = async ({ id, name }: AssetInfo) => {
        const canvases = (await library.assetUsage()).get(id);
        if (canvases) onMessage(`“${name}”正在画布${canvases.map((canvas) => `“${canvas}”`).join("、")}中使用，请先从画布中删除`);
        else if (confirm(`删除素材“${name}”？此操作无法撤销。`)) await assetLibrary.remove(new Set([id]));
    };
    const removeUnused = async () => {
        const usage = await library.assetUsage();
        const unused = assets.filter(({ id }) => !usage.has(id));
        if (!unused.length) onMessage("没有未使用的素材");
        else if (confirm(`删除 ${unused.length} 个没有被任何画布使用的素材（${totalSize(unused)}）？此操作无法撤销。`)) await assetLibrary.remove(new Set(unused.map(({ id }) => id)));
    };

    return (
        <section
            className="asset-panel panel"
            aria-label="素材库"
            onDragOver={(event) => event.preventDefault()}
            onDrop={(event) => {
                event.preventDefault();
                if (!event.dataTransfer.types.includes(ASSET_DRAG_TYPE)) void importAssets([...event.dataTransfer.files], onMessage);
            }}
        >
            <header>
                <strong>素材库</strong>
                <button type="button" title="导入素材" onClick={() => fileInput.current!.click()}>
                    <Upload size={16} />
                </button>
                <button type="button" title="关闭素材库" onClick={onClose}>
                    <X size={16} />
                </button>
            </header>
            <input className="asset-search" type="search" aria-label="搜索素材" placeholder="搜索素材" value={query} onChange={(event) => setQuery(event.target.value)} />
            <div className="asset-filters">
                {FILTERS.map(({ value, label }) => (
                    <button key={value} type="button" aria-pressed={filter === value} onClick={() => setFilter(value)}>
                        {label}
                    </button>
                ))}
            </div>
            {shown.length ? (
                <ul>
                    {shown.map((asset) => (
                        <li key={asset.id} draggable={renaming !== asset.id} onDragStart={(event) => event.dataTransfer.setData(ASSET_DRAG_TYPE, JSON.stringify(asset))}>
                            <button type="button" className="asset-thumb" title={`${asset.name}（${formatSize(asset.size)}），点击或拖动添加到画布`} onClick={() => onInsert(asset)}>
                                <Thumbnail asset={asset} />
                                {asset.type === "video" && <Film size={14} />}
                            </button>
                            {renaming === asset.id ? (
                                <NameInput label="素材名称" name={asset.name} onRename={(name) => run("重命名", () => assetLibrary.rename(asset.id, name))} onClose={() => setRenaming(null)} />
                            ) : (
                                <span className="asset-name">{asset.name}</span>
                            )}
                            <div className="asset-actions">
                                <button type="button" title={`重命名 ${asset.name}`} onClick={() => setRenaming(asset.id)}>
                                    <Pencil size={13} />
                                </button>
                                <button type="button" title={`删除 ${asset.name}`} onClick={() => run("删除素材", () => remove(asset))}>
                                    <Trash2 size={13} />
                                </button>
                            </div>
                        </li>
                    ))}
                </ul>
            ) : (
                <p>{assets.length ? "没有符合条件的素材" : "还没有素材，把图片或视频拖到这里"}</p>
            )}
            <footer>
                <span>
                    {assets.length} 个，共 {totalSize(assets)}
                </span>
                <button type="button" onClick={() => run("清理素材", removeUnused)}>
                    清理未使用
                </button>
            </footer>
            <input
                ref={fileInput}
                type="file"
                accept="image/*,video/*"
                aria-label="素材文件"
                multiple
                hidden
                onChange={(event) => {
                    void importAssets([...event.target.files!], onMessage);
                    event.target.value = "";
                }}
            />
        </section>
    );
}

/** Media is only loaded while it is scrolled into view, because there can be hundreds of large files. */
function Thumbnail({ asset: { id, type } }: { asset: AssetInfo }) {
    const ref = useRef<HTMLSpanElement>(null);
    const [visible, setVisible] = useState(false);
    const [url, setUrl] = useState<string>();
    useEffect(() => {
        const observer = new IntersectionObserver((entries) => setVisible(entries[entries.length - 1].isIntersecting));
        observer.observe(ref.current!);
        return () => observer.disconnect();
    }, []);
    useEffect(() => {
        if (!visible) return;
        let active = true;
        assetUrl(id).then(
            (value) => active && setUrl(value),
            () => active && setUrl(undefined),
        );
        return () => {
            active = false;
        };
    }, [id, visible]);

    return (
        <span ref={ref}>
            {visible && url && (type === "video" ? <video src={url} preload="metadata" muted playsInline /> : <img src={url} alt="" draggable={false} decoding="async" />)}
        </span>
    );
}

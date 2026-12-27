import { ChevronDown, Download, Pencil, Plus, Trash2, Upload } from "lucide-react";
import { useRef, useState, useSyncExternalStore } from "react";

import { FILE_EXTENSION } from "../state/canvas-file";
import type { Library } from "../state/library";

function download(name: string, file: Blob) {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(file);
    link.download = name.replace(/[\\/:*?"<>|]/g, "_") + FILE_EXTENSION;
    link.click();
    // The download reads the blob after click() has returned.
    setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}

export function CanvasMenu({ library, onError }: { library: Library; onError: (message: string) => void }) {
    const { canvases, current } = useSyncExternalStore(library.subscribe, library.get);
    const [renaming, setRenaming] = useState<string | null>(null);
    const menu = useRef<HTMLDivElement>(null);
    const fileInput = useRef<HTMLInputElement>(null);

    const run = (label: string, action: () => Promise<void>) => {
        action().catch((error: Error) => onError(`${label}失败：${error.message}`));
    };
    const runAndClose = (label: string, action: () => Promise<void>) => {
        menu.current!.hidePopover();
        run(label, action);
    };

    return (
        <div className="canvas-bar panel">
            <button type="button" className="canvas-current" title="切换画布" popoverTarget="canvas-menu">
                <span>{canvases.find(({ id }) => id === current)?.name}</span>
                <ChevronDown size={16} />
            </button>
            <div ref={menu} id="canvas-menu" className="canvas-menu panel" popover="auto">
                <ul>
                    {canvases.map(({ id, name }) => (
                        <li key={id} data-current={id === current || undefined}>
                            {renaming === id ? (
                                <input
                                    autoFocus
                                    aria-label="画布名称"
                                    defaultValue={name}
                                    onFocus={(event) => event.target.select()}
                                    onKeyDown={(event) => {
                                        // Enter and Escape belong to the input method while it is composing.
                                        if (event.nativeEvent.isComposing || (event.key !== "Enter" && event.key !== "Escape")) return;
                                        event.preventDefault();
                                        if (event.key === "Escape") event.currentTarget.value = name;
                                        event.currentTarget.blur();
                                    }}
                                    onBlur={(event) => {
                                        const next = event.target.value.trim();
                                        setRenaming(null);
                                        if (next && next !== name) run("重命名", () => library.rename(id, next));
                                    }}
                                />
                            ) : (
                                <button type="button" className="canvas-name" onClick={() => runAndClose("打开画布", () => library.open(id))}>
                                    {name}
                                </button>
                            )}
                            <button type="button" title={`重命名 ${name}`} onClick={() => setRenaming(id)}>
                                <Pencil size={14} />
                            </button>
                            <button
                                type="button"
                                title={`删除 ${name}`}
                                onClick={() => confirm(`删除“${name}”？此操作无法撤销。`) && run("删除画布", () => library.remove(id))}
                            >
                                <Trash2 size={14} />
                            </button>
                        </li>
                    ))}
                </ul>
                <hr />
                <button type="button" onClick={() => runAndClose("新建画布", () => library.create())}>
                    <Plus size={16} />
                    新建画布
                </button>
                <button type="button" onClick={() => fileInput.current!.click()}>
                    <Upload size={16} />
                    导入画布
                </button>
                <button
                    type="button"
                    onClick={() =>
                        runAndClose("导出画布", async () => {
                            const { name, file } = await library.export();
                            download(name, file);
                        })
                    }
                >
                    <Download size={16} />
                    导出当前画布
                </button>
            </div>
            <input
                ref={fileInput}
                type="file"
                accept={FILE_EXTENSION}
                aria-label="画布文件"
                hidden
                onChange={(event) => {
                    const file = event.target.files![0];
                    event.target.value = "";
                    if (file) runAndClose("导入画布", () => library.import(file));
                }}
            />
        </div>
    );
}

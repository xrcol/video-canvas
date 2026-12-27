import { type Page, type TestInfo, expect, test } from "@playwright/test";

const errors: string[] = [];

const ready = (page: Page) => page.waitForFunction(() => window.videoCanvas?.engine.idle);
const texts = (page: Page) => page.evaluate(() => window.videoCanvas!.store.get().doc.nodes.map((node) => node.text));
const names = (page: Page) => page.locator(".canvas-menu li").allTextContents();
const current = (page: Page) => page.locator(".canvas-current");
const openMenu = (page: Page) => current(page).click();
const urlOf = (info: TestInfo) => `/?backend=${info.project.name.split(" ")[0]}`;

/** Pasting creates a text node without depending on positions. */
const paste = (page: Page, text: string) =>
    page.evaluate((value) => {
        const clipboardData = new DataTransfer();
        clipboardData.setData("text/plain", value);
        document.dispatchEvent(new ClipboardEvent("paste", { clipboardData }));
    }, text);

test.beforeEach(async ({ page }, info) => {
    errors.length = 0;
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => message.type() === "error" && errors.push(message.text()));
    await page.goto(urlOf(info));
    await ready(page);
});

test.afterEach(() => expect(errors).toEqual([]));

test("creates, switches, renames and deletes canvases", async ({ page }) => {
    const welcome = await texts(page);
    await openMenu(page);
    await page.getByRole("button", { name: "新建画布" }).click();
    await expect(current(page)).toHaveText("画布 2");
    expect(await texts(page)).toEqual([]);
    await paste(page, "second");

    // Switching right away must not lose the change that is still waiting to be saved.
    await openMenu(page);
    await page.getByRole("button", { name: "画布 1", exact: true }).click();
    await expect(current(page)).toHaveText("画布 1");
    expect(await texts(page)).toEqual(welcome);

    await openMenu(page);
    await page.getByRole("button", { name: "重命名 画布 2" }).click();
    await page.getByRole("textbox", { name: "画布名称" }).fill("分镜");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("button", { name: "分镜", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "分镜", exact: true }).click();
    await expect(current(page)).toHaveText("分镜");
    expect(await texts(page)).toEqual(["second"]);
    await page.keyboard.press("Control+z");
    expect(await texts(page)).toEqual([]);
    await page.keyboard.press("Control+Shift+z");

    await page.waitForTimeout(600);
    await page.reload();
    await ready(page);
    await expect(current(page)).toHaveText("分镜");
    expect(await texts(page)).toEqual(["second"]);

    page.on("dialog", (dialog) => void dialog.accept());
    await openMenu(page);
    await page.getByRole("button", { name: "删除 分镜" }).click();
    await expect(current(page)).toHaveText("画布 1");
    await expect.poll(() => names(page)).toEqual(["画布 1"]);
    await page.reload();
    await ready(page);
    expect(await names(page)).toEqual(["画布 1"]);
    expect(await texts(page)).toEqual(welcome);
});

test("keeps the document saved before there were multiple canvases", async ({ page }) => {
    await page.evaluate(async () => {
        localStorage.clear();
        const open = indexedDB.open("video-canvas");
        await new Promise((resolve) => (open.onsuccess = resolve));
        const tx = open.result.transaction(["docs", "assets"], "readwrite");
        const node = { type: "text", title: "旧", text: "old work", x: 0, y: 0, w: 280, h: 180, id: "old" };
        tx.objectStore("docs").clear();
        tx.objectStore("docs").put({ nodes: [node, { ...node, id: "media", type: "image", assetId: "kept" }], edges: [] }, "current");
        const canvas = new OffscreenCanvas(8, 8);
        canvas.getContext("2d")!.fillRect(0, 0, 8, 8);
        // Stored after an await, so in its own transaction.
        await new Promise((resolve) => (tx.oncomplete = resolve));
        const png = await canvas.convertToBlob();
        const assets = open.result.transaction("assets", "readwrite");
        assets.objectStore("assets").put(png, "kept");
        assets.objectStore("assets").put(png, "unused");
        await new Promise((resolve) => (assets.oncomplete = resolve));
    });
    await page.reload();
    await ready(page);
    await expect(current(page)).toHaveText("画布 1");
    expect((await texts(page))[0]).toBe("old work");
    await expect(page.locator("img.node-media")).toHaveCount(1);
    const assets = await page.evaluate(async () => {
        const open = indexedDB.open("video-canvas");
        await new Promise((resolve) => (open.onsuccess = resolve));
        const keys = open.result.transaction("assets").objectStore("assets").getAllKeys();
        await new Promise((resolve) => (keys.onsuccess = resolve));
        return keys.result;
    });
    expect(assets).toEqual(["kept"]);
});

test("exports a canvas with media and imports it in another browser", async ({ page, browser }, info) => {
    await page.evaluate(async () => {
        const canvas = new OffscreenCanvas(64, 48);
        canvas.getContext("2d")!.fillRect(0, 0, 64, 48);
        const clipboardData = new DataTransfer();
        clipboardData.items.add(new File([await canvas.convertToBlob()], "shot.png", { type: "image/png" }));
        document.dispatchEvent(new ClipboardEvent("paste", { clipboardData }));
    });
    await page.waitForFunction(() => window.videoCanvas!.engine.nodes.length === 4);
    await openMenu(page);
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "导出当前画布" }).click();
    expect((await download).suggestedFilename()).toBe("画布 1.vcanvas");
    const path = info.outputPath("canvas.vcanvas");
    await (await download).saveAs(path);

    const other = await (await browser.newContext()).newPage();
    await other.goto(urlOf(info));
    await ready(other);
    await other.getByLabel("画布文件").setInputFiles(path);
    await other.waitForFunction(() => window.videoCanvas!.engine.nodes.length === 4);
    // The canvas that was open before stays.
    expect(await names(other)).toEqual(["画布 1", "画布 1"]);
    expect(await texts(other)).toEqual(await texts(page));
    await other.reload();
    await ready(other);
    await other.waitForFunction(() => document.querySelector<HTMLImageElement>("img.node-media")?.naturalWidth === 64);

    await other.getByLabel("画布文件").setInputFiles({ name: "x.vcanvas", mimeType: "", buffer: Buffer.from("something else") });
    await expect(other.getByRole("alert")).toHaveText("导入画布失败：不是画布文件");
    expect(await names(other)).toHaveLength(2);
    await other.context().close();
});

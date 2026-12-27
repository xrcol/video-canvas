export type Slot = { page: number; x: number; y: number; w: number; h: number };

type Segment = { x: number; w: number };
type Shelf = { y: number; h: number; free: Segment[] };

const SHELF_STEP = 32;

/**
 * Shelf allocator over a fixed number of square pages. Shelf heights are quantized so that freed
 * slots are reusable by nodes of similar size, which is the common case on a canvas.
 */
export class AtlasAllocator {
    private pages: Shelf[][] = [];

    constructor(
        readonly pageSize: number,
        readonly maxPages: number,
    ) {}

    alloc(w: number, h: number): Slot | null {
        const shelfHeight = Math.min(Math.ceil(h / SHELF_STEP) * SHELF_STEP, this.pageSize);
        if (w > this.pageSize || h > shelfHeight) return null;
        for (let page = 0; page < this.maxPages; page++) {
            this.pages[page] ??= [];
            const slot = this.allocInPage(page, w, h, shelfHeight);
            if (slot) return slot;
        }
        return null;
    }

    free(slot: Slot) {
        const shelves = this.pages[slot.page];
        const shelf = shelves.find((item) => item.y === slot.y)!;
        const segments = [...shelf.free, { x: slot.x, w: slot.w }].sort((a, b) => a.x - b.x);
        shelf.free = [];
        for (const segment of segments) {
            const last = shelf.free.at(-1);
            if (last && last.x + last.w === segment.x) last.w += segment.w;
            else shelf.free.push(segment);
        }
        // Trailing empty shelves are dropped so that their height can be split differently.
        while (shelves.length && this.isEmpty(shelves.at(-1)!)) shelves.pop();
    }

    private isEmpty(shelf: Shelf) {
        return shelf.free[0]?.w === this.pageSize;
    }

    private allocInPage(page: number, w: number, h: number, shelfHeight: number): Slot | null {
        const shelves = this.pages[page];
        let shelf: Shelf | undefined;
        for (const item of shelves) {
            const fits = item.h >= shelfHeight && (this.isEmpty(item) || item.h <= shelfHeight * 1.5);
            if (fits && (!shelf || item.h < shelf.h) && item.free.some((segment) => segment.w >= w)) shelf = item;
        }
        if (!shelf) {
            const last = shelves.at(-1);
            const y = last ? last.y + last.h : 0;
            if (y + shelfHeight > this.pageSize) return null;
            shelf = { y, h: shelfHeight, free: [{ x: 0, w: this.pageSize }] };
            shelves.push(shelf);
        }

        const index = shelf.free.findIndex((segment) => segment.w >= w);
        const segment = shelf.free[index];
        const slot = { page, x: segment.x, y: shelf.y, w, h };
        segment.x += w;
        segment.w -= w;
        if (!segment.w) shelf.free.splice(index, 1);
        return slot;
    }
}

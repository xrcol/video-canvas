export type Point = { x: number; y: number };
export type Rect = { x: number; y: number; w: number; h: number };
export type Camera = { x: number; y: number; k: number };

export type NodeType = "text" | "image" | "video";

export type CanvasNode = Rect & {
    id: string;
    type: NodeType;
    title: string;
    text?: string;
    /** Key of the media blob in IndexedDB. */
    assetId?: string;
};

export type CanvasEdge = { id: string; from: string; to: string };

/** Nodes are ordered back to front. */
export type CanvasDoc = { nodes: CanvasNode[]; edges: CanvasEdge[] };

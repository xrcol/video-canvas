import type { CanvasDoc, CanvasEdge, CanvasNode, Point } from "../engine/types";

export type Snapshot = {
    doc: CanvasDoc;
    /** Holds both node and edge ids. */
    selection: ReadonlySet<string>;
    editing: string | null;
};

const HISTORY_LIMIT = 100;

export class CanvasStore {
    private snapshot: Snapshot;
    private past: CanvasDoc[] = [];
    private future: CanvasDoc[] = [];
    private listeners = new Set<() => void>();

    constructor(doc: CanvasDoc) {
        this.snapshot = { doc, selection: new Set(), editing: null };
    }

    get = () => this.snapshot;

    subscribe = (listener: () => void) => {
        this.listeners.add(listener);
        return () => void this.listeners.delete(listener);
    };

    get canUndo() {
        return this.past.length > 0;
    }

    get canRedo() {
        return this.future.length > 0;
    }

    commit(doc: CanvasDoc, selection: Iterable<string> = this.snapshot.selection) {
        this.past = [...this.past, this.snapshot.doc].slice(-HISTORY_LIMIT);
        this.future = [];
        this.restore(doc, selection);
    }

    undo() {
        const doc = this.past.pop();
        if (!doc) return;
        this.future.push(this.snapshot.doc);
        this.restore(doc);
    }

    redo() {
        const doc = this.future.pop();
        if (!doc) return;
        this.past.push(this.snapshot.doc);
        this.restore(doc);
    }

    select(selection: Iterable<string>) {
        this.update({ selection: new Set(selection) });
    }

    edit(id: string | null) {
        this.update({ editing: id });
    }

    addNodes(nodes: CanvasNode[]) {
        const { doc } = this.snapshot;
        this.commit({ ...doc, nodes: [...doc.nodes, ...nodes] }, nodes.map((node) => node.id));
    }

    patchNode(id: string, patch: Partial<CanvasNode>) {
        const { doc } = this.snapshot;
        this.commit({ ...doc, nodes: doc.nodes.map((node) => (node.id === id ? { ...node, ...patch } : node)) });
    }

    connect(from: string, to: string) {
        const { doc } = this.snapshot;
        if (from === to || doc.edges.some((edge) => edge.from === from && edge.to === to)) return;
        this.commit({ ...doc, edges: [...doc.edges, { id: crypto.randomUUID(), from, to }] });
    }

    removeSelected() {
        const { doc, selection } = this.snapshot;
        if (!selection.size) return;
        const gone = (id: string) => selection.has(id);
        this.commit(
            { nodes: doc.nodes.filter((node) => !gone(node.id)), edges: doc.edges.filter((edge) => !gone(edge.id) && !gone(edge.from) && !gone(edge.to)) },
            [],
        );
    }

    /** Copies nodes together with the edges between them. */
    insertCopy(source: CanvasDoc, offset: Point) {
        const ids = new Map(source.nodes.map((node) => [node.id, crypto.randomUUID() as string]));
        const nodes = source.nodes.map((node) => ({ ...node, id: ids.get(node.id)!, x: node.x + offset.x, y: node.y + offset.y }));
        const edges: CanvasEdge[] = source.edges.map((edge) => ({ id: crypto.randomUUID(), from: ids.get(edge.from)!, to: ids.get(edge.to)! }));
        const { doc } = this.snapshot;
        this.commit({ nodes: [...doc.nodes, ...nodes], edges: [...doc.edges, ...edges] }, ids.values());
    }

    selectedPart(): CanvasDoc {
        const { doc, selection } = this.snapshot;
        return { nodes: doc.nodes.filter((node) => selection.has(node.id)), edges: doc.edges.filter((edge) => selection.has(edge.from) && selection.has(edge.to)) };
    }

    private restore(doc: CanvasDoc, selection: Iterable<string> = this.snapshot.selection) {
        const ids = new Set([...doc.nodes, ...doc.edges].map((item) => item.id));
        const { editing } = this.snapshot;
        this.update({ doc, selection: new Set([...selection].filter((id) => ids.has(id))), editing: editing && ids.has(editing) ? editing : null });
    }

    private update(patch: Partial<Snapshot>) {
        this.snapshot = { ...this.snapshot, ...patch };
        for (const listener of this.listeners) listener();
    }
}

import type { Slot } from "./atlas";
import { wgsl } from "./gpu-shaders";
import { CLEAR_COLOR, EDGE_STRIDE, MAX_PAGES, NODE_STRIDE, type Scene, edgeSegments, gridLayout } from "./scene";
import type { Camera } from "./types";

type Batch = { buffer: GPUBuffer | null; count: number };

const FRAME_FLOATS = 12;

/** Resolves to null when WebGPU, or its HTML-in-Canvas support, is unavailable. */
export async function requestGpuDevice() {
    if (!navigator.gpu || !("drawElementImageToTexture" in GPUQueue.prototype)) return null;
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) return null;
    const device = await adapter.requestDevice();
    device.addEventListener("uncapturederror", (event) => console.error(event.error.message));
    return device;
}

/** WebGPU counterpart of `GlScene`. */
export class GpuScene implements Scene {
    readonly pageSize: number;
    private context: GPUCanvasContext;
    private layout: GPUBindGroupLayout;
    private pipelines: Record<"grid" | "edge" | "node", GPURenderPipeline>;
    private uniforms: GPUBuffer;
    private frame = new Float32Array(FRAME_FLOATS);
    private sampler: GPUSampler;
    private blank: GPUTexture;
    private pages: GPUTexture[] = [];
    private bindGroup: GPUBindGroup;
    private nodes: Batch = { buffer: null, count: 0 };
    private edges: Batch = { buffer: null, count: 0 };

    constructor(
        private canvas: HTMLCanvasElement,
        private device: GPUDevice,
    ) {
        const context = canvas.getContext("webgpu");
        if (!context) throw new Error("此浏览器无法创建 WebGPU 上下文");
        this.context = context;
        const format = navigator.gpu.getPreferredCanvasFormat();
        context.configure({ device, format, alphaMode: "opaque" });
        this.pageSize = Math.min(4096, device.limits.maxTextureDimension2D);
        this.uniforms = device.createBuffer({ size: FRAME_FLOATS * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
        this.sampler = device.createSampler({ minFilter: "linear", magFilter: "linear" });
        this.blank = this.texture(1);
        this.layout = device.createBindGroupLayout({
            entries: [
                { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: {} },
                { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
                ...Array.from({ length: MAX_PAGES }, (_, i) => ({ binding: i + 2, visibility: GPUShaderStage.FRAGMENT, texture: {} })),
            ],
        });
        this.bindGroup = this.bind();
        const module = device.createShaderModule({ code: wgsl });
        const layout = device.createPipelineLayout({ bindGroupLayouts: [this.layout] });
        const pipeline = (name: string, sizes: number[]) => this.pipeline(name, sizes, module, layout, format);
        this.pipelines = { grid: pipeline("grid", []), edge: pipeline("edge", [4, 1]), node: pipeline("node", [4, 4, 2]) };
    }

    upload(element: Element, slot: Slot, width: number, height: number) {
        if (this.pages.length <= slot.page) {
            while (this.pages.length <= slot.page) this.pages.push(this.texture(this.pageSize));
            this.bindGroup = this.bind();
        }
        this.device.queue.drawElementImageToTexture(
            { source: element, sourceX: 0, sourceY: 0, sourceWidth: width, sourceHeight: height },
            { texture: this.pages[slot.page], origin: [slot.x, slot.y], size: [slot.w, slot.h], premultipliedAlpha: true },
        );
    }

    setNodes(data: Float32Array<ArrayBuffer>) {
        this.fill(this.nodes, data, NODE_STRIDE);
    }

    setEdges(data: Float32Array<ArrayBuffer>) {
        this.fill(this.edges, data, EDGE_STRIDE);
    }

    draw(camera: Camera, dpr: number, snap: boolean) {
        const { device, frame } = this;
        const { width, height } = this.canvas;
        // Unlike WebGL, WebGPU rejects an empty canvas.
        if (!width || !height) return;
        const { cell, columns, rows } = gridLayout(camera, dpr, width, height);
        const segments = edgeSegments(camera);
        frame.set([camera.x * dpr, camera.y * dpr, camera.k * dpr, dpr, width, height, cell, columns, segments, snap ? 1 : 0, this.pageSize]);
        device.queue.writeBuffer(this.uniforms, 0, frame);

        const encoder = device.createCommandEncoder();
        const pass = encoder.beginRenderPass({
            colorAttachments: [{ view: this.context.getCurrentTexture().createView(), clearValue: [...CLEAR_COLOR], loadOp: "clear", storeOp: "store" }],
        });
        pass.setBindGroup(0, this.bindGroup);
        pass.setPipeline(this.pipelines.grid);
        pass.draw(4, columns * rows);
        for (const [pipeline, { buffer, count }, vertices] of [
            [this.pipelines.edge, this.edges, (segments + 1) * 2],
            [this.pipelines.node, this.nodes, 4],
        ] as const) {
            if (!count) continue;
            pass.setPipeline(pipeline);
            pass.setVertexBuffer(0, buffer);
            pass.draw(vertices, count);
        }
        pass.end();
        device.queue.submit([encoder.finish()]);
    }

    private fill(batch: Batch, data: Float32Array<ArrayBuffer>, stride: number) {
        batch.count = data.length / stride;
        if (!batch.count) return;
        if (!batch.buffer || batch.buffer.size < data.byteLength) {
            batch.buffer?.destroy();
            batch.buffer = this.device.createBuffer({ size: data.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
        }
        this.device.queue.writeBuffer(batch.buffer, 0, data);
    }

    private bind() {
        return this.device.createBindGroup({
            layout: this.layout,
            entries: [
                { binding: 0, resource: { buffer: this.uniforms } },
                { binding: 1, resource: this.sampler },
                ...Array.from({ length: MAX_PAGES }, (_, i) => ({ binding: i + 2, resource: (this.pages[i] ?? this.blank).createView() })),
            ],
        });
    }

    private texture(size: number) {
        return this.device.createTexture({
            size: [size, size],
            format: "rgba8unorm",
            usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
        });
    }

    private pipeline(name: string, sizes: number[], module: GPUShaderModule, layout: GPUPipelineLayout, format: GPUTextureFormat) {
        let arrayStride = 0;
        const attributes = sizes.map((size, shaderLocation) => {
            const offset = arrayStride;
            arrayStride += size * 4;
            return { shaderLocation, offset, format: (size === 1 ? "float32" : `float32x${size}`) as GPUVertexFormat };
        });
        const blend = { srcFactor: "one", dstFactor: "one-minus-src-alpha" } as const;
        return this.device.createRenderPipeline({
            layout,
            vertex: { module, entryPoint: `${name}Vertex`, buffers: sizes.length ? [{ arrayStride, stepMode: "instance", attributes }] : [] },
            fragment: { module, entryPoint: `${name}Fragment`, targets: [{ format, blend: { color: blend, alpha: blend } }] },
            primitive: { topology: "triangle-strip" },
        });
    }
}

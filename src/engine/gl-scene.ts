import type { Slot } from "./atlas";
import { MAX_PAGES, edgeFragment, edgeVertex, gridFragment, gridVertex, nodeFragment, nodeVertex } from "./shaders";
import type { Camera } from "./types";

export const NODE_STRIDE = 10;
export const EDGE_STRIDE = 5;

type Batch = { vao: WebGLVertexArrayObject; buffer: WebGLBuffer; count: number };

/** Owns every WebGL object. Camera changes only touch uniforms. */
export class GlScene {
    readonly pageSize: number;
    private gl: WebGL2RenderingContext;
    private programs: Record<"grid" | "edge" | "node", WebGLProgram>;
    private nodes: Batch;
    private edges: Batch;
    private pages: WebGLTexture[] = [];
    private blank: WebGLTexture;

    constructor(canvas: HTMLCanvasElement) {
        const gl = canvas.getContext("webgl2", { antialias: false, premultipliedAlpha: true });
        if (!gl) throw new Error("此浏览器无法创建 WebGL2 上下文");
        this.gl = gl;
        this.pageSize = Math.min(4096, gl.getParameter(gl.MAX_TEXTURE_SIZE));
        this.programs = {
            grid: this.program(gridVertex, gridFragment),
            edge: this.program(edgeVertex, edgeFragment),
            node: this.program(nodeVertex, nodeFragment),
        };
        this.nodes = this.batch([4, 4, 2]);
        this.edges = this.batch([4, 1]);
        this.blank = this.texture(1);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
        gl.useProgram(this.programs.node);
        gl.uniform1iv(gl.getUniformLocation(this.programs.node, "pages"), Array.from({ length: MAX_PAGES }, (_, i) => i));
        gl.uniform1f(gl.getUniformLocation(this.programs.node, "pageSize"), this.pageSize);
    }

    upload(element: Element, slot: Slot, width: number, height: number) {
        const { gl } = this;
        gl.activeTexture(gl.TEXTURE0);
        while (this.pages.length <= slot.page) this.pages.push(this.texture(this.pageSize));
        gl.bindTexture(gl.TEXTURE_2D, this.pages[slot.page]);
        gl.texElementSubImage2D(gl.TEXTURE_2D, 0, slot.x, slot.y, element, { sx: 0, sy: 0, swidth: width, sheight: height, width: slot.w, height: slot.h });
    }

    setNodes(data: Float32Array) {
        this.fill(this.nodes, data, NODE_STRIDE);
    }

    setEdges(data: Float32Array) {
        this.fill(this.edges, data, EDGE_STRIDE);
    }

    /** `snap` aligns nodes to device pixels, which is sharper but makes them jitter while the scale changes. */
    draw(camera: Camera, dpr: number, snap: boolean) {
        const { gl } = this;
        const { width, height } = gl.canvas;
        gl.viewport(0, 0, width, height);
        gl.clearColor(0.067, 0.071, 0.086, 1);
        gl.clear(gl.COLOR_BUFFER_BIT);
        for (let i = 0; i < MAX_PAGES; i++) {
            gl.activeTexture(gl.TEXTURE0 + i);
            gl.bindTexture(gl.TEXTURE_2D, this.pages[i] ?? this.blank);
        }
        const use = (program: WebGLProgram) => {
            gl.useProgram(program);
            gl.uniform3f(gl.getUniformLocation(program, "camera"), camera.x * dpr, camera.y * dpr, camera.k * dpr);
            gl.uniform2f(gl.getUniformLocation(program, "resolution"), width, height);
            gl.uniform1f(gl.getUniformLocation(program, "dpr"), dpr);
        };
        use(this.programs.grid);
        let cell = 32 * camera.k * dpr;
        while (cell < 24 * dpr) cell *= 4;
        const columns = Math.ceil(width / cell) + 1;
        gl.uniform1f(gl.getUniformLocation(this.programs.grid, "cell"), cell);
        gl.uniform1i(gl.getUniformLocation(this.programs.grid, "columns"), columns);
        gl.bindVertexArray(null);
        gl.drawArrays(gl.POINTS, 0, columns * (Math.ceil(height / cell) + 1));
        use(this.programs.edge);
        const segments = camera.k < 0.3 ? 6 : 24;
        gl.uniform1f(gl.getUniformLocation(this.programs.edge, "segments"), segments);
        gl.bindVertexArray(this.edges.vao);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, (segments + 1) * 2, this.edges.count);
        use(this.programs.node);
        gl.uniform1f(gl.getUniformLocation(this.programs.node, "snap"), snap ? 1 : 0);
        gl.bindVertexArray(this.nodes.vao);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.nodes.count);
    }

    private fill(batch: Batch, data: Float32Array, stride: number) {
        const { gl } = this;
        gl.bindBuffer(gl.ARRAY_BUFFER, batch.buffer);
        gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
        batch.count = data.length / stride;
    }

    private batch(sizes: number[]): Batch {
        const { gl } = this;
        const vao = gl.createVertexArray();
        const buffer = gl.createBuffer();
        gl.bindVertexArray(vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        const stride = sizes.reduce((sum, size) => sum + size, 0) * 4;
        let offset = 0;
        sizes.forEach((size, location) => {
            gl.enableVertexAttribArray(location);
            gl.vertexAttribPointer(location, size, gl.FLOAT, false, stride, offset);
            gl.vertexAttribDivisor(location, 1);
            offset += size * 4;
        });
        gl.bindVertexArray(null);
        return { vao, buffer, count: 0 };
    }

    private texture(size: number) {
        const { gl } = this;
        const texture = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, size, size);
        for (const filter of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, filter, gl.LINEAR);
        for (const wrap of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, wrap, gl.CLAMP_TO_EDGE);
        return texture;
    }

    private program(vertex: string, fragment: string) {
        const { gl } = this;
        const program = gl.createProgram();
        for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
            const shader = gl.createShader(type)!;
            gl.shaderSource(shader, source);
            gl.compileShader(shader);
            gl.attachShader(program, shader);
            if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(shader) ?? "shader");
        }
        gl.linkProgram(program);
        if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(gl.getProgramInfoLog(program) ?? "link");
        return program;
    }
}

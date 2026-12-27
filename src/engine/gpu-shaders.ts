import { MAX_PAGES } from "./scene";

const pages = Array.from({ length: MAX_PAGES }, (_, i) => i);

/** WGSL counterpart of `shaders.ts`; both must produce the same image. */
export const wgsl = `
struct Frame {
    camera: vec3f,
    dpr: f32,
    resolution: vec2f,
    cell: f32,
    columns: f32,
    segments: f32,
    snap: f32,
    pageSize: f32,
}
@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(1) var pageSampler: sampler;
${pages.map((i) => `@group(0) @binding(${i + 2}) var page${i}: texture_2d<f32>;`).join("\n")}

fn toClip(p: vec2f) -> vec4f {
    return vec4f(p.x / frame.resolution.x * 2. - 1., 1. - p.y / frame.resolution.y * 2., 0., 1.);
}

struct GridOut {
    @builtin(position) position: vec4f,
    @location(0) offset: vec2f,
}

@vertex fn gridVertex(@builtin(vertex_index) vertex: u32, @builtin(instance_index) instance: u32) -> GridOut {
    let columns = u32(frame.columns);
    let dot = vec2f(f32(instance % columns), f32(instance / columns));
    let start = frame.camera.xy - frame.cell * floor(frame.camera.xy / frame.cell);
    let offset = (vec2f(f32(vertex & 1), f32(vertex >> 1)) - .5) * (2. * frame.dpr + 1.);
    return GridOut(toClip(start + dot * frame.cell + offset), offset);
}

@fragment fn gridFragment(in: GridOut) -> @location(0) vec4f {
    return vec4f(.6, .62, .7, 1.) * .28 * clamp(frame.dpr + .5 - length(in.offset), 0., 1.);
}

struct EdgeOut {
    @builtin(position) position: vec4f,
    @location(0) @interpolate(flat) selected: f32,
    @location(1) side: f32,
}

@vertex fn edgeVertex(@builtin(vertex_index) vertex: u32, @location(0) ends: vec4f, @location(1) selected: f32) -> EdgeOut {
    let t = f32(vertex >> 1) / frame.segments;
    let u = 1. - t;
    let a = ends.xy;
    let d = ends.zw;
    let bend = max(abs(d.x - a.x) * .5, 40.);
    let b = a + vec2f(bend, 0.);
    let c = d - vec2f(bend, 0.);
    let p = u*u*u*a + 3.*u*u*t*b + 3.*u*t*t*c + t*t*t*d;
    let tangent = normalize(u*u*(b - a) + 2.*u*t*(c - b) + t*t*(d - c));
    let side = (f32(vertex & 1) * 2. - 1.) * (select(1., 1.5, selected > .5) * frame.dpr + .5);
    return EdgeOut(toClip(p * frame.camera.z + frame.camera.xy + vec2f(-tangent.y, tangent.x) * side), selected, side);
}

@fragment fn edgeFragment(in: EdgeOut) -> @location(0) vec4f {
    let halfWidth = select(1., 1.5, in.selected > .5) * frame.dpr;
    let rgb = select(vec3f(.42, .44, .52), vec3f(.49, .55, 1.), in.selected > .5);
    return vec4f(rgb, 1.) * clamp(halfWidth + .5 - abs(in.side), 0., 1.);
}

struct NodeOut {
    @builtin(position) position: vec4f,
    @location(0) @interpolate(flat) slot: vec4f,
    @location(1) @interpolate(flat) state: vec2f,
    @location(2) @interpolate(flat) size: vec2f,
    @location(3) local: vec2f,
}

@vertex fn nodeVertex(@builtin(vertex_index) vertex: u32, @location(0) rect: vec4f, @location(1) slot: vec4f, @location(2) state: vec2f) -> NodeOut {
    var origin = rect.xy * frame.camera.z + frame.camera.xy;
    let size = rect.zw * frame.camera.z;
    if (frame.snap > .5 && abs(slot.z - size.x) < 1.) { origin = floor(origin + .5); }
    let pad = select(0., 4. * frame.dpr, state.y > .5);
    let local = vec2f(f32(vertex & 1), f32(vertex >> 1)) * (size + pad * 2.) - pad;
    return NodeOut(toClip(origin + local), slot, state, size, local);
}

fn samplePage(page: i32, uv: vec2f) -> vec4f {
    switch page {
        ${pages.map((i) => `case ${i}: { return textureSampleLevel(page${i}, pageSampler, uv, 0.); }`).join("\n        ")}
        default: { return vec4f(0.); }
    }
}

@fragment fn nodeFragment(in: NodeOut) -> @location(0) vec4f {
    let texel = (in.slot.xy + clamp(in.local / in.size * in.slot.zw, vec2f(.5), in.slot.zw - .5)) / frame.pageSize;
    if (in.state.x >= 0. && in.state.y < .5) { return samplePage(i32(in.state.x), texel); }
    let radius = 12. * frame.camera.z;
    let q = abs(in.local - in.size * .5) - in.size * .5 + radius;
    let d = length(max(q, vec2f(0.))) + min(max(q.x, q.y), 0.) - radius;
    var color = vec4f(0.);
    if (all(in.local >= vec2f(0.)) && all(in.local <= in.size)) {
        if (in.state.x < 0.) { color = vec4f(.125, .13, .16, 1.) * clamp(.5 - d, 0., 1.); }
        else { color = samplePage(i32(in.state.x), texel); }
    }
    if (in.state.y > .5) { color += vec4f(.49, .55, 1., 1.) * clamp(frame.dpr + .5 - abs(d - frame.dpr), 0., 1.) * (1. - color.a); }
    return color;
}
`;

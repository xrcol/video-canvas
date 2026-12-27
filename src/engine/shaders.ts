import { MAX_PAGES } from "./scene";

/** `camera` is in device pixels: xy = translation, z = scale. */
const common = `#version 300 es
precision highp float;
uniform vec3 camera;
uniform vec2 resolution;
uniform float dpr;
`;

const toClip = `
vec4 toClip(vec2 p) { return vec4(p.x / resolution.x * 2. - 1., 1. - p.y / resolution.y * 2., 0., 1.); }
`;

/** One point sprite per grid dot; a full-screen pass costs far more on weak GPUs. */
export const gridVertex = `${common}${toClip}
uniform float cell;
uniform int columns;
void main() {
    vec2 dot = vec2(gl_VertexID % columns, gl_VertexID / columns);
    gl_PointSize = 2. * dpr + 1.;
    gl_Position = toClip(mod(camera.xy, cell) + dot * cell);
}`;

export const gridFragment = `${common}
out vec4 color;
void main() {
    float d = length(gl_PointCoord - .5) * (2. * dpr + 1.);
    color = vec4(.6, .62, .7, 1.) * .28 * clamp(dpr + .5 - d, 0., 1.);
}`;

export const edgeVertex = `${common}${toClip}
layout(location = 0) in vec4 ends;
layout(location = 1) in float selected;
uniform float segments;
flat out float vSelected;
out float vSide;
void main() {
    float t = float(gl_VertexID >> 1) / segments;
    float u = 1. - t;
    vec2 a = ends.xy, d = ends.zw;
    float bend = max(abs(d.x - a.x) * .5, 40.);
    vec2 b = a + vec2(bend, 0.), c = d - vec2(bend, 0.);
    vec2 p = u*u*u*a + 3.*u*u*t*b + 3.*u*t*t*c + t*t*t*d;
    vec2 tangent = normalize(u*u*(b - a) + 2.*u*t*(c - b) + t*t*(d - c));
    float side = float(gl_VertexID & 1) * 2. - 1.;
    float halfWidth = (selected > .5 ? 1.5 : 1.) * dpr + .5;
    vSide = side * halfWidth;
    vSelected = selected;
    gl_Position = toClip(p * camera.z + camera.xy + vec2(-tangent.y, tangent.x) * vSide);
}`;

export const edgeFragment = `${common}
flat in float vSelected;
in float vSide;
out vec4 color;
void main() {
    float halfWidth = (vSelected > .5 ? 1.5 : 1.) * dpr;
    vec3 rgb = vSelected > .5 ? vec3(.49, .55, 1.) : vec3(.42, .44, .52);
    color = vec4(rgb, 1.) * clamp(halfWidth + .5 - abs(vSide), 0., 1.);
}`;

export const nodeVertex = `${common}${toClip}
layout(location = 0) in vec4 rect;
layout(location = 1) in vec4 slot;
layout(location = 2) in vec2 state;
uniform float snap;
flat out vec4 vSlot;
flat out vec2 vState;
flat out vec2 vSize;
out vec2 vLocal;
void main() {
    vec2 origin = rect.xy * camera.z + camera.xy;
    vec2 size = rect.zw * camera.z;
    // Texels map 1:1 to device pixels here, so snapping keeps text sharp.
    if (snap > .5 && abs(slot.z - size.x) < 1.) origin = floor(origin + .5);
    float pad = state.y > .5 ? 4. * dpr : 0.;
    vLocal = vec2(gl_VertexID & 1, gl_VertexID >> 1) * (size + pad * 2.) - pad;
    vSlot = slot;
    vState = state;
    vSize = size;
    gl_Position = toClip(origin + vLocal);
}`;

const samplePages = Array.from({ length: MAX_PAGES }, (_, i) => `if (page == ${i}) return textureLod(pages[${i}], uv, 0.);`).join("\n    ");

export const nodeFragment = `${common}
uniform sampler2D pages[${MAX_PAGES}];
uniform float pageSize;
flat in vec4 vSlot;
flat in vec2 vState;
flat in vec2 vSize;
in vec2 vLocal;
out vec4 color;
vec4 samplePage(int page, vec2 uv) {
    ${samplePages}
    return vec4(0.);
}
void main() {
    vec2 texel = (vSlot.xy + clamp(vLocal / vSize * vSlot.zw, vec2(.5), vSlot.zw - .5)) / pageSize;
    // The snapshot already has rounded corners, so the distance field is only needed for outlines and placeholders.
    if (vState.x >= 0. && vState.y < .5) {
        color = samplePage(int(vState.x), texel);
        return;
    }
    float radius = 12. * camera.z;
    vec2 q = abs(vLocal - vSize * .5) - vSize * .5 + radius;
    float d = length(max(q, 0.)) + min(max(q.x, q.y), 0.) - radius;
    color = vec4(0.);
    if (all(greaterThanEqual(vLocal, vec2(0.))) && all(lessThanEqual(vLocal, vSize))) {
        if (vState.x < 0.) color = vec4(.125, .13, .16, 1.) * clamp(.5 - d, 0., 1.);
        else color = samplePage(int(vState.x), texel);
    }
    if (vState.y > .5) color += vec4(.49, .55, 1., 1.) * clamp(dpr + .5 - abs(d - dpr), 0., 1.) * (1. - color.a);
}`;

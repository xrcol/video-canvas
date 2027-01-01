# video-canvas

Infinite canvas rendered with HTML-in-Canvas. Commands are in `README.md`.

## Structure

- `src/engine/engine.ts`: camera, frame scheduling, atlas uploads, native geometry sync. Independent of React.
- `src/engine/gl-scene.ts`, `shaders.ts`: WebGL2 renderer (default). `gpu-scene.ts`, `gpu-shaders.ts`: WebGPU renderer (`?backend=webgpu`). Both implement `Scene` in `scene.ts` and must draw the same image. `dom-scene.ts`: fallback renderer (DOM nodes, SVG edges).
- `src/state/library.ts`: all canvases, one `CanvasStore` each, autosave. `persistence.ts`: IndexedDB. `canvas-file.ts`: `.vcanvas` export format; files already exported must stay readable, so change `MAGIC` when the layout changes and keep the old reader.
- `src/state/assets.ts`: images and videos shared by all canvases. An asset and its list entry are written in one transaction, and media without a list entry is deleted on the next load.
- `src/state/store.ts`: document, selection, history. `src/components/interactions.ts`: all pointer and keyboard input.

## Rules

- The engine owns node position and size. React must not re-render during pan, zoom or drag; drag previews call `engine.setDoc` and only the final document is committed to the store.
- Use `engine.zoomBy` for user zooming (animated) and `engine.setCamera` for everything else (immediate, cancels the animation).
- Camera-only frames run in `requestAnimationFrame`. Do not call `canvas.requestPaint()` per frame: it repaints all drawable children.
- Nodes are hit tested against the document. Controls that need native events must be inside a `data-interactive` element.
- `bendOf` in `geometry.ts` and the edge vertex shader must use the same formula.

## HTML-in-Canvas in Chromium

- Chrome 157+ enables the API by default; use `--disable-features=CanvasDrawElement` to test the DOM fallback.
- An element can only be uploaded after its first `paint` event.
- In Chromium 156 only, `chrome://flags/#canvas-draw-element` and `--enable-experimental-web-platform-features` behave differently. With the former, `updateElementGeometry` only opts an element into hit testing and its position comes from the CSS transform (see `usesCssGeometry`). Test both.
- The API changes between milestones. Run the E2E tests against current Chrome releases too (`CHROMIUM_PATH=... npm run test:e2e`, builds from Chrome for Testing).
- Changing a drawable element's CSS transform fires `paint` and forces a re-upload.

## Benchmarking

- Without a GPU, WebGL and WebGPU run on SwiftShader, so fps says little about real hardware. WebGPU then also needs the flags in `playwright.config.ts`, otherwise the device is lost once the canvas is shown.
- `will-change: transform` on `.world`, or a WebGL canvas below it, made the DOM fallback many times slower. Check the DOM baseline before claiming a speedup.

/** Typings for the subset of https://github.com/WICG/html-in-canvas used by the renderer. */
export interface CanvasPaintEvent extends Event {
    readonly changedElements: readonly Element[];
}

declare global {
    interface HTMLCanvasElement {
        onpaint: ((event: CanvasPaintEvent) => void) | null;
        requestPaint(): void;
        updateElementGeometry(element: Element, options?: { preserveHitTestOrder?: boolean; canvasTransform?: DOMMatrixInit }): void;
        clearElementGeometry(element: Element): void;
        getElementTransform(element: Element): DOMMatrix;
    }

    interface WebGL2RenderingContext {
        texElementSubImage2D(
            target: GLenum,
            level: GLint,
            xoffset: GLint,
            yoffset: GLint,
            element: Element,
            config?: { sx: number; sy: number; swidth: number; sheight: number; width: number; height: number },
        ): void;
    }

    interface GPUQueue {
        drawElementImageToTexture(
            source: { source: Element; sourceX?: number; sourceY?: number; sourceWidth?: number; sourceHeight?: number },
            destination: GPUCopyExternalImageDestInfo & { size?: GPUExtent3D },
        ): void;
    }
}

declare module "react" {
    interface HTMLAttributes<T> {
        drawable?: "";
    }
}

/**
 * With only chrome://flags/#canvas-draw-element enabled, Chromium 156 uses `updateElementGeometry` only to opt an
 * element into hit testing, and takes its position from the CSS transform instead. That mode is recognizable by
 * `getElementTransform` still requiring a second argument, which is a TypeError. Chromium 157+ accepts the call but
 * throws an InvalidStateError because this canvas is not in the document.
 */
export function usesCssGeometry() {
    const canvas = document.createElement("canvas");
    const child = canvas.appendChild(document.createElement("div"));
    canvas.setAttribute("content", "drawable");
    child.setAttribute("drawable", "");
    try {
        canvas.getElementTransform(child);
        return false;
    } catch (error) {
        return error instanceof TypeError;
    }
}

/** Older builds shipped `layoutsubtree` with a different API; only the `content="drawable"` revision is supported. */
export function supportsHtmlInCanvas() {
    return "content" in HTMLCanvasElement.prototype && "updateElementGeometry" in HTMLCanvasElement.prototype && "texElementSubImage2D" in WebGL2RenderingContext.prototype;
}

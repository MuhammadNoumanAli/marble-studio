import type { WebGLRenderer } from "three";

export interface RendererDiagnostics {
  webglVersion: 1 | 2;
  vendor: string;
  renderer: string;
  unmaskedVendor: string | null;
  unmaskedRenderer: string | null;
  rendererString: string;
  maxTextureSize: number;
  maxRenderbufferSize: number;
  maxTextureImageUnits: number;
  maxVertexUniformVectors: number;
  maxSamples: number;
  drawingBufferWidth: number;
  drawingBufferHeight: number;
  gpuTimerAvailable: boolean;
  contextLosses: number;
}

export type RendererClass = "hardware-verified" | "unverified" | "software";

export interface RendererClassification {
  rendererClass: RendererClass;
  label: string;
}

const SOFTWARE_TOKENS = [
  "swiftshader",
  "llvmpipe",
  "software",
  "microsoft basic render",
  "basic render driver",
  "gdi generic",
];

/**
 * Timer and requestAnimationFrame quantisation (16.7 ms at 60 Hz, 33.3 ms at
 * 30 Hz) plus millisecond rounding can push an otherwise on-budget frame over
 * the limit by a fraction of a millisecond. Half a millisecond keeps a passing
 * renderer from being classified as over budget by rounding alone.
 */
const FRAME_TIME_TOLERANCE_MS = 0.5;

function readString(gl: WebGL2RenderingContext, parameter: number): string {
  const value: unknown = gl.getParameter(parameter);
  return typeof value === "string" ? value : "unavailable";
}

/**
 * Records the WebGL context as exposed to the page. A missing or masked renderer
 * string is reported as unavailable, never guessed.
 */
export function collectRendererDiagnostics(
  renderer: WebGLRenderer,
  contextLosses = 0,
): RendererDiagnostics {
  const gl = renderer.getContext() as WebGL2RenderingContext;
  const debugInfo = gl.getExtension("WEBGL_debug_renderer_info") as {
    UNMASKED_VENDOR_WEBGL: number;
    UNMASKED_RENDERER_WEBGL: number;
  } | null;

  const unmaskedVendor = debugInfo ? readString(gl, debugInfo.UNMASKED_VENDOR_WEBGL) : null;
  const unmaskedRenderer = debugInfo ? readString(gl, debugInfo.UNMASKED_RENDERER_WEBGL) : null;
  const vendor = readString(gl, gl.VENDOR);
  const maskedRenderer = readString(gl, gl.RENDERER);
  const rendererString = unmaskedRenderer ?? maskedRenderer;

  const webglVersion: 1 | 2 =
    typeof WebGL2RenderingContext !== "undefined" && gl instanceof WebGL2RenderingContext ? 2 : 1;

  return {
    webglVersion,
    vendor,
    renderer: maskedRenderer,
    unmaskedVendor,
    unmaskedRenderer,
    rendererString,
    maxTextureSize: gl.getParameter(gl.MAX_TEXTURE_SIZE) as number,
    maxRenderbufferSize: gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) as number,
    maxTextureImageUnits: gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS) as number,
    maxVertexUniformVectors: gl.getParameter(gl.MAX_VERTEX_UNIFORM_VECTORS) as number,
    maxSamples: gl.getParameter(gl.MAX_SAMPLES) as number,
    drawingBufferWidth: gl.drawingBufferWidth,
    drawingBufferHeight: gl.drawingBufferHeight,
    gpuTimerAvailable: gl.getExtension("EXT_disjoint_timer_query_webgl2") !== null,
    contextLosses,
  };
}

export function isSoftwareRenderer(diagnostics: RendererDiagnostics): boolean {
  const haystack = [diagnostics.rendererString, diagnostics.unmaskedRenderer, diagnostics.renderer]
    .filter((value): value is string => Boolean(value))
    .join(" ")
    .toLowerCase();
  return SOFTWARE_TOKENS.some((token) => haystack.includes(token));
}

/**
 * Classification requires a non-software renderer string *and* a measured
 * frame time within budget; a string alone is evidence, not verification.
 */
export function classifyRenderer(
  diagnostics: RendererDiagnostics,
  measuredP95FrameMs: number | null,
  budgetMs: number,
): RendererClassification {
  if (isSoftwareRenderer(diagnostics)) {
    return { rendererClass: "software", label: "software rendering (slow)" };
  }
  if (
    diagnostics.rendererString === "unavailable" ||
    measuredP95FrameMs === null ||
    !Number.isFinite(measuredP95FrameMs)
  ) {
    return { rendererClass: "unverified", label: "renderer unverified" };
  }
  if (measuredP95FrameMs > budgetMs * 4) {
    return { rendererClass: "software", label: "software rendering (slow)" };
  }
  if (measuredP95FrameMs <= budgetMs + FRAME_TIME_TOLERANCE_MS) {
    return {
      rendererClass: "hardware-verified",
      label: `hardware verified — ${diagnostics.rendererString}`,
    };
  }
  return { rendererClass: "unverified", label: "renderer unverified (over budget)" };
}

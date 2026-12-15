import type { ThumbnailConfigV1 } from "@marble-studio/shared-types";
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import {
  CANVAS_HEIGHT,
  CANVAS_WIDTH,
  RESIZE_HANDLES,
  cloneConfig,
  findLayer,
  hitTestLayer,
  layerCorners,
  moveGuide,
  removeLayer,
  resizeLayer,
  snapMove,
  updateLayer,
  type AlignmentGuide,
  type Point,
  type ResizeHandle,
} from "./thumbnail-model";
import {
  drawThumbnail,
  preloadThumbnailAssets,
  type ThumbnailAssetCache,
} from "./thumbnail-renderer";

export type StageZoom = number | "fit";

interface ThumbnailStageProps {
  config: ThumbnailConfigV1;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  onTransientConfig: (config: ThumbnailConfigV1) => void;
  onCommitTransient: (previous: ThumbnailConfigV1) => void;
  onCommitConfig: (config: ThumbnailConfigV1) => void;
  onZoomChange: (zoom: StageZoom) => void;
  zoom: StageZoom;
  showGuides: boolean;
  snapEnabled: boolean;
  assets: ThumbnailAssetCache;
  onFontError: (message: string) => void;
  onScaleChange?: (scale: number) => void;
}

type DragState =
  | {
      kind: "move";
      pointerId: number;
      layerId: string;
      startConfig: ThumbnailConfigV1;
      startLayer: Pick<
        ThumbnailConfigV1["layers"][number],
        "id" | "x" | "y" | "width" | "height" | "rotation"
      >;
      startPoint: Point;
      moved: boolean;
    }
  | {
      kind: "resize";
      pointerId: number;
      layerId: string;
      handle: ResizeHandle;
      startConfig: ThumbnailConfigV1;
      startLayer: Pick<
        ThumbnailConfigV1["layers"][number],
        "id" | "x" | "y" | "width" | "height" | "rotation"
      >;
      startPoint: Point;
      moved: boolean;
    }
  | {
      kind: "guide";
      pointerId: number;
      guideId: string;
      startConfig: ThumbnailConfigV1;
      startGuide: { id: string; axis: "x" | "y"; position: number };
      startPoint: Point;
      moved: boolean;
    };

const ZOOM_STOPS = [0.25, 0.5, 0.75, 1];

export function ThumbnailStage({
  config,
  selectedId,
  onSelect,
  onTransientConfig,
  onCommitTransient,
  onCommitConfig,
  onZoomChange,
  zoom,
  showGuides,
  snapEnabled,
  assets,
  onFontError,
  onScaleChange,
}: ThumbnailStageProps) {
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const stageCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const [availableWidth, setAvailableWidth] = useState(960);
  const [snapGuides, setSnapGuides] = useState<AlignmentGuide[]>([]);
  const dpr = Math.min(2, typeof window === "undefined" ? 1 : window.devicePixelRatio || 1);

  const scale =
    zoom === "fit" ? Math.min(1.5, Math.max(0.25, (availableWidth - 24) / CANVAS_WIDTH)) : zoom;
  const displayWidth = Math.max(120, Math.round(CANVAS_WIDTH * scale));
  const displayHeight = Math.max(68, Math.round(CANVAS_HEIGHT * scale));

  useEffect(() => {
    onScaleChange?.(scale);
  }, [scale, onScaleChange]);

  useEffect(() => {
    const wrapper = wrapperRef.current;
    if (!wrapper) {
      return;
    }
    const update = () => {
      const width = wrapper.clientWidth - 24;
      if (width > 0) {
        setAvailableWidth(width);
      }
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(wrapper);
    return () => observer.disconnect();
  }, []);

  // Paint the stage canvas; redraw once fonts and images have resolved.
  useEffect(() => {
    const canvas = stageCanvasRef.current;
    if (!canvas) {
      return;
    }
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) {
      return;
    }
    let active = true;
    drawThumbnail(ctx, config, assets);
    preloadThumbnailAssets(config, assets)
      .then(() => {
        if (active) {
          drawThumbnail(ctx, config, assets);
        }
      })
      .catch((error: unknown) => {
        if (active) {
          onFontError(error instanceof Error ? error.message : String(error));
        }
      });
    return () => {
      active = false;
    };
  }, [config, assets, onFontError]);

  // Selection, rulers and guides live on a separate overlay canvas.
  useEffect(() => {
    const overlay = overlayCanvasRef.current;
    if (!overlay) {
      return;
    }
    const ctx = overlay.getContext("2d");
    if (!ctx) {
      return;
    }
    const ppc = overlay.width / CANVAS_WIDTH;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, overlay.width, overlay.height);

    if (showGuides) {
      ctx.save();
      ctx.strokeStyle = "rgba(148, 163, 184, 0.28)";
      ctx.lineWidth = Math.max(1, 1 / ppc);
      for (const x of [CANVAS_WIDTH / 3, CANVAS_WIDTH / 2, (CANVAS_WIDTH * 2) / 3]) {
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, CANVAS_HEIGHT);
        ctx.stroke();
      }
      for (const y of [CANVAS_HEIGHT / 3, CANVAS_HEIGHT / 2, (CANVAS_HEIGHT * 2) / 3]) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(CANVAS_WIDTH, y);
        ctx.stroke();
      }
      ctx.setLineDash([8, 6]);
      ctx.strokeStyle = "rgba(56, 189, 248, 0.4)";
      ctx.strokeRect(48, 48, CANVAS_WIDTH - 96, CANVAS_HEIGHT - 96);
      ctx.setLineDash([]);
      for (const guide of config.guides) {
        ctx.strokeStyle = "#22d3ee";
        ctx.lineWidth = Math.max(1, 2 / ppc);
        ctx.beginPath();
        if (guide.axis === "x") {
          ctx.moveTo(guide.position, 0);
          ctx.lineTo(guide.position, CANVAS_HEIGHT);
        } else {
          ctx.moveTo(0, guide.position);
          ctx.lineTo(CANVAS_WIDTH, guide.position);
        }
        ctx.stroke();
      }
      ctx.restore();
    }

    if (snapGuides.length > 0) {
      ctx.save();
      ctx.strokeStyle = "#f472b6";
      ctx.lineWidth = Math.max(1.5, 2.5 / ppc);
      for (const guide of snapGuides) {
        ctx.beginPath();
        if (guide.axis === "x") {
          ctx.moveTo(guide.position, 0);
          ctx.lineTo(guide.position, CANVAS_HEIGHT);
        } else {
          ctx.moveTo(0, guide.position);
          ctx.lineTo(CANVAS_WIDTH, guide.position);
        }
        ctx.stroke();
      }
      ctx.restore();
    }

    const selected = selectedId ? findLayer(config, selectedId) : null;
    if (selected) {
      const corners = layerCorners(selected);
      ctx.save();
      ctx.strokeStyle = selected.locked ? "#f59e0b" : "#38bdf8";
      ctx.lineWidth = Math.max(1.5, 2.5 / ppc);
      if (selected.locked || !selected.visible) {
        ctx.setLineDash([10, 6]);
      }
      ctx.beginPath();
      ctx.moveTo(corners.nw.x, corners.nw.y);
      ctx.lineTo(corners.ne.x, corners.ne.y);
      ctx.lineTo(corners.se.x, corners.se.y);
      ctx.lineTo(corners.sw.x, corners.sw.y);
      ctx.closePath();
      ctx.stroke();
      ctx.setLineDash([]);
      if (!selected.locked) {
        for (const handle of RESIZE_HANDLES) {
          const corner = corners[handle];
          ctx.beginPath();
          ctx.arc(corner.x, corner.y, 7 / ppc, 0, Math.PI * 2);
          ctx.fillStyle = "#ffffff";
          ctx.fill();
          ctx.lineWidth = Math.max(1.5, 2.5 / ppc);
          ctx.strokeStyle = "#0284c7";
          ctx.stroke();
        }
      }
      ctx.restore();
    }
  }, [config, selectedId, snapGuides, showGuides, displayWidth, displayHeight, dpr]);

  const toCanvasPoint = (event: { clientX: number; clientY: number }): Point => {
    const overlay = overlayCanvasRef.current!;
    const rect = overlay.getBoundingClientRect();
    const width = rect.width || displayWidth;
    const height = rect.height || displayHeight;
    return {
      x: ((event.clientX - rect.left) / width) * CANVAS_WIDTH,
      y: ((event.clientY - rect.top) / height) * CANVAS_HEIGHT,
    };
  };

  const handlePointerDown = (event: PointerEvent<HTMLCanvasElement>) => {
    if (event.button !== 0) {
      return;
    }
    const overlay = overlayCanvasRef.current;
    if (!overlay) {
      return;
    }
    event.preventDefault();
    overlay.focus();
    overlay.setPointerCapture(event.pointerId);
    const point = toCanvasPoint(event);
    const hitRadius = 12 / Math.max(scale, 0.1);
    const current = config;
    const selected = selectedId ? findLayer(current, selectedId) : null;

    if (selected && !selected.locked) {
      const corners = layerCorners(selected);
      for (const handle of RESIZE_HANDLES) {
        const corner = corners[handle];
        if (Math.hypot(corner.x - point.x, corner.y - point.y) <= hitRadius) {
          dragRef.current = {
            kind: "resize",
            pointerId: event.pointerId,
            layerId: selected.id,
            handle,
            startConfig: cloneConfig(current),
            startLayer: {
              id: selected.id,
              x: selected.x,
              y: selected.y,
              width: selected.width,
              height: selected.height,
              rotation: selected.rotation,
            },
            startPoint: point,
            moved: false,
          };
          return;
        }
      }
    }

    if (showGuides) {
      for (const guide of current.guides) {
        const distance =
          guide.axis === "x"
            ? Math.abs(guide.position - point.x)
            : Math.abs(guide.position - point.y);
        if (distance <= 6 / Math.max(scale, 0.1)) {
          dragRef.current = {
            kind: "guide",
            pointerId: event.pointerId,
            guideId: guide.id,
            startConfig: cloneConfig(current),
            startGuide: { id: guide.id, axis: guide.axis, position: guide.position },
            startPoint: point,
            moved: false,
          };
          return;
        }
      }
    }

    const hit = hitTestLayer(current, point);
    if (!hit) {
      dragRef.current = null;
      if (selectedId) {
        onSelect(null);
      }
      return;
    }
    if (hit.id !== selectedId) {
      onSelect(hit.id);
    }
    dragRef.current = {
      kind: "move",
      pointerId: event.pointerId,
      layerId: hit.id,
      startConfig: cloneConfig(current),
      startLayer: {
        id: hit.id,
        x: hit.x,
        y: hit.y,
        width: hit.width,
        height: hit.height,
        rotation: hit.rotation,
      },
      startPoint: point,
      moved: false,
    };
  };

  const handlePointerMove = (event: PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) {
      return;
    }
    const point = toCanvasPoint(event);
    const dx = point.x - drag.startPoint.x;
    const dy = point.y - drag.startPoint.y;
    if (!drag.moved && Math.hypot(dx, dy) * scale < 2) {
      return;
    }
    drag.moved = true;

    if (drag.kind === "move") {
      let x = drag.startLayer.x + dx;
      let y = drag.startLayer.y + dy;
      if (snapEnabled) {
        const snap = snapMove(drag.startConfig, drag.startLayer, x, y, 8 / Math.max(scale, 0.1));
        x = snap.x;
        y = snap.y;
        setSnapGuides(snap.guides);
      } else if (snapGuides.length > 0) {
        setSnapGuides([]);
      }
      onTransientConfig(
        updateLayer(drag.startConfig, drag.layerId, {
          x: Math.round(x),
          y: Math.round(y),
        }),
      );
    } else if (drag.kind === "resize") {
      const box = resizeLayer(drag.startLayer, drag.handle, dx, dy, 16);
      onTransientConfig(
        updateLayer(drag.startConfig, drag.layerId, {
          x: Math.round(box.x),
          y: Math.round(box.y),
          width: Math.round(box.width),
          height: Math.round(box.height),
        }),
      );
    } else {
      const raw = drag.startGuide.position + (drag.startGuide.axis === "x" ? dx : dy);
      onTransientConfig(moveGuide(drag.startConfig, drag.guideId, raw));
    }
  };

  const handlePointerUp = (event: PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) {
      return;
    }
    dragRef.current = null;
    setSnapGuides([]);
    const overlay = overlayCanvasRef.current;
    if (overlay?.hasPointerCapture(event.pointerId)) {
      overlay.releasePointerCapture(event.pointerId);
    }
    if (drag.moved) {
      onCommitTransient(drag.startConfig);
    }
  };

  const handlePointerCancel = (event: PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) {
      return;
    }
    dragRef.current = null;
    setSnapGuides([]);
    if (drag.moved) {
      onTransientConfig(drag.startConfig);
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLCanvasElement>) => {
    if (event.key === "Escape") {
      onSelect(null);
      return;
    }
    const selected = selectedId ? findLayer(config, selectedId) : null;
    if (!selected) {
      return;
    }
    if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      if (!selected.locked) {
        onCommitConfig(removeLayer(config, selected.id));
        onSelect(null);
      }
      return;
    }
    if (selected.locked) {
      return;
    }
    const arrows: Record<string, [number, number]> = {
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      ArrowUp: [0, -1],
      ArrowDown: [0, 1],
    };
    const direction = arrows[event.key];
    if (!direction) {
      return;
    }
    event.preventDefault();
    const step = event.shiftKey ? 10 : 1;
    const nextX = Math.min(4000, Math.max(-2000, selected.x + direction[0] * step));
    const nextY = Math.min(4000, Math.max(-2000, selected.y + direction[1] * step));
    onCommitConfig(updateLayer(config, selected.id, { x: nextX, y: nextY }));
  };

  const zoomIndex = ZOOM_STOPS.findIndex((stop) => Math.abs(stop - scale) < 0.01);

  return (
    <div className="space-y-2">
      <div
        ref={wrapperRef}
        className="flex min-h-[220px] w-full items-center justify-center overflow-auto rounded-xl border border-border bg-[radial-gradient(circle_at_center,rgba(148,163,184,0.12),transparent_70%)] p-3"
      >
        <div
          className="relative shrink-0 overflow-hidden rounded-lg shadow-2xl ring-1 ring-border"
          style={{ width: displayWidth, height: displayHeight }}
        >
          <canvas
            ref={stageCanvasRef}
            width={CANVAS_WIDTH}
            height={CANVAS_HEIGHT}
            className="absolute inset-0 h-full w-full"
            data-testid="thumbnail-stage-canvas"
          />
          <canvas
            ref={overlayCanvasRef}
            width={Math.max(1, Math.round(displayWidth * dpr))}
            height={Math.max(1, Math.round(displayHeight * dpr))}
            className="absolute inset-0 h-full w-full cursor-crosshair touch-none outline-none focus-visible:ring-2 focus-visible:ring-ring"
            data-testid="thumbnail-overlay-canvas"
            tabIndex={0}
            aria-label="Thumbnail canvas. Drag layers to move, corners to resize, arrow keys to nudge."
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerCancel}
            onKeyDown={handleKeyDown}
          />
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <span className="font-mono tabular-nums" data-testid="thumbnail-scale">
          {Math.round(scale * 100)}% · 1280×720
        </span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            className="rounded border border-border px-2 py-0.5 hover:bg-accent disabled:opacity-40"
            data-testid="zoom-out"
            disabled={zoomIndex <= 0 && scale <= ZOOM_STOPS[0]!}
            onClick={() => {
              const next = ZOOM_STOPS.filter((stop) => stop < scale - 0.001).pop();
              onZoomChange(next ?? ZOOM_STOPS[0]!);
            }}
          >
            −
          </button>
          <button
            type="button"
            className="rounded border border-border px-2 py-0.5 hover:bg-accent disabled:opacity-40"
            data-testid="zoom-in"
            disabled={zoomIndex === ZOOM_STOPS.length - 1}
            onClick={() => {
              const next = ZOOM_STOPS.find((stop) => stop > scale + 0.001);
              onZoomChange(next ?? ZOOM_STOPS[ZOOM_STOPS.length - 1]!);
            }}
          >
            +
          </button>
          <button
            type="button"
            className="rounded border border-border px-2 py-0.5 hover:bg-accent"
            data-testid="zoom-50"
            onClick={() => onZoomChange(0.5)}
          >
            50%
          </button>
          <button
            type="button"
            className="rounded border border-border px-2 py-0.5 hover:bg-accent"
            data-testid="zoom-100"
            onClick={() => onZoomChange(1)}
          >
            100%
          </button>
          <button
            type="button"
            className="rounded border border-border px-2 py-0.5 hover:bg-accent"
            data-testid="zoom-fit"
            onClick={() => onZoomChange("fit")}
          >
            Fit
          </button>
        </div>
      </div>
    </div>
  );
}

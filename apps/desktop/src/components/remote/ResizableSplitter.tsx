import React, { useCallback, useEffect, useRef, useState } from "react";

export type SplitterOrientation = "horizontal" | "vertical";

export interface ResizableSplitterProps {
  /**
   * "horizontal" = vertical divider bar separating Left ↔ Right panes (col-resize, uses `.hex-splitter-h`).
   * "vertical"   = horizontal divider bar separating Top ↕ Bottom panes (row-resize, uses `.hex-splitter-v`).
   */
  orientation: SplitterOrientation;
  /** Called continuously during pointer drag with cumulative pixel delta from drag start (dx for horizontal, dy for vertical). */
  onDragStart?: () => number;
  /** Called with the new value or delta: receives (deltaPx, startValue). */
  onDragDelta: (deltaPx: number, startValue: number) => void;
  /** Called when drag ends cleanly (e.g. to trigger xterm fit or persist final value). */
  onDragEnd?: () => void;
  /** Double-click resets the pane size/ratio to its default. */
  onDoubleClickReset?: () => void;
  title?: string;
  className?: string;
  "data-testid"?: string;
}

/**
 * Rock-solid HexHub draggable panel splitter.
 * Uses Pointer Events + a temporary full-screen transparent cursor shield overlay
 * so xterm.js `<canvas>` / iframes / scrollbars can never swallow pointermove/pointerup.
 */
export const ResizableSplitter: React.FC<ResizableSplitterProps> = ({
  orientation,
  onDragStart,
  onDragDelta,
  onDragEnd,
  onDoubleClickReset,
  title = "拖动调整面板大小，双击重置默认比例",
  className = "",
  "data-testid": testId,
}) => {
  const [dragging, setDragging] = useState(false);

  // Keep latest callbacks in refs so active drag listeners never stale-close
  const onDragStartRef = useRef(onDragStart);
  const onDragDeltaRef = useRef(onDragDelta);
  const onDragEndRef = useRef(onDragEnd);
  onDragStartRef.current = onDragStart;
  onDragDeltaRef.current = onDragDelta;
  onDragEndRef.current = onDragEnd;

  const cleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      cleanupRef.current?.();
      cleanupRef.current = null;
    };
  }, []);

  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      // Only respond to primary button
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();

      const startCoord = orientation === "horizontal" ? e.clientX : e.clientY;
      const startVal = onDragStartRef.current ? onDragStartRef.current() : 0;

      // Capture pointer on handle as an additional safeguard
      const targetEl = e.currentTarget;
      try {
        targetEl.setPointerCapture(e.pointerId);
      } catch {
        // ignore if unsupported
      }

      // Mount a temporary full-screen transparent shield so xterm canvas cannot steal pointer events
      const shield = document.createElement("div");
      shield.setAttribute("data-splitter-shield", "true");
      shield.style.position = "fixed";
      shield.style.inset = "0";
      shield.style.zIndex = "9999";
      shield.style.background = "transparent";
      shield.style.cursor = orientation === "horizontal" ? "col-resize" : "row-resize";
      shield.style.userSelect = "none";
      document.body.appendChild(shield);

      const prevBodyCursor = document.body.style.cursor;
      const prevBodyUserSelect = document.body.style.userSelect;
      document.body.style.cursor = orientation === "horizontal" ? "col-resize" : "row-resize";
      document.body.style.userSelect = "none";

      setDragging(true);

      let rafId = 0;
      let latestCoord = startCoord;

      const flush = () => {
        rafId = 0;
        const delta = latestCoord - startCoord;
        onDragDeltaRef.current(delta, startVal);
      };

      const onMove = (ev: PointerEvent) => {
        ev.preventDefault();
        latestCoord = orientation === "horizontal" ? ev.clientX : ev.clientY;
        if (!rafId) {
          rafId = requestAnimationFrame(flush);
        }
      };

      const finish = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", finish);
        window.removeEventListener("pointercancel", finish);
        window.removeEventListener("blur", finish);
        if (rafId) {
          cancelAnimationFrame(rafId);
          rafId = 0;
          onDragDeltaRef.current(latestCoord - startCoord, startVal);
        }
        try {
          if (targetEl.hasPointerCapture(e.pointerId)) {
            targetEl.releasePointerCapture(e.pointerId);
          }
        } catch {
          // ignore
        }
        if (shield.parentNode) {
          shield.parentNode.removeChild(shield);
        }
        document.body.style.cursor = prevBodyCursor;
        document.body.style.userSelect = prevBodyUserSelect;
        cleanupRef.current = null;
        setDragging(false);
        onDragEndRef.current?.();
      };

      cleanupRef.current = finish;
      window.addEventListener("pointermove", onMove, { passive: false });
      window.addEventListener("pointerup", finish);
      window.addEventListener("pointercancel", finish);
      window.addEventListener("blur", finish);
    },
    [orientation]
  );

  const baseClass = orientation === "horizontal" ? "hex-splitter-h" : "hex-splitter-v";

  return (
    <div
      role="separator"
      aria-orientation={orientation === "horizontal" ? "vertical" : "horizontal"}
      title={title}
      data-dragging={dragging ? "true" : "false"}
      data-testid={testId}
      onPointerDown={handlePointerDown}
      onDoubleClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onDoubleClickReset?.();
      }}
      className={`${baseClass} select-none touch-none ${className}`.trim()}
    />
  );
};

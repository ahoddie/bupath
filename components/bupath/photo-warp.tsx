"use client";

import { useEffect, useRef } from "react";

/* The pointer leaves a soft ripple in the photo that settles back after it moves on. */
const CELL = 5, R = 90, AMP = 7, WAVE = 26, LIFE = 750, TRAIL = 14;

type Pt = { x: number; y: number; t: number };

export function PhotoWarp() {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const cv = ref.current, fig = cv?.parentElement, img = fig?.querySelector("img");
    const ctx = cv?.getContext("2d");
    if (!cv || !fig || !img || !ctx) return;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    let W = 0, H = 0, dpr = 1, raf = 0;
    let pts: Pt[] = [];
    const src = document.createElement("canvas"), sx = src.getContext("2d")!;

    /* The photo, cropped the way the page shows it, at screen resolution. */
    function setup() {
      W = fig!.clientWidth; H = fig!.clientHeight; dpr = devicePixelRatio || 1;
      if (!W || !H || !img!.naturalWidth) return;
      cv!.width = src.width = Math.round(W * dpr); cv!.height = src.height = Math.round(H * dpr);
      const iw = img!.naturalWidth, ih = img!.naturalHeight, sc = Math.max(W / iw, H / ih), dw = iw * sc, dh = ih * sc;
      sx.imageSmoothingQuality = "high";
      sx.drawImage(img!, (W - dw) * 0.5 * dpr, (H - dh) * 0.45 * dpr, dw * dpr, dh * dpr);
    }

    function frame(now: number) {
      pts = pts.filter((p) => now - p.t < LIFE);
      ctx!.setTransform(1, 0, 0, 1, 0, 0);
      ctx!.clearRect(0, 0, cv!.width, cv!.height);
      if (!pts.length) { raf = 0; return; }
      const live = pts.map((p) => { const k = 1 - (now - p.t) / LIFE; return { ...p, s: k * k * (3 - 2 * k), age: (now - p.t) / 1000 }; });
      const minX = Math.max(0, Math.min(...live.map((p) => p.x)) - R), maxX = Math.min(W, Math.max(...live.map((p) => p.x)) + R);
      const minY = Math.max(0, Math.min(...live.map((p) => p.y)) - R), maxY = Math.min(H, Math.max(...live.map((p) => p.y)) + R);
      const c = CELL * dpr;
      for (let y = Math.floor(minY / CELL) * CELL; y < maxY; y += CELL) {
        for (let x = Math.floor(minX / CELL) * CELL; x < maxX; x += CELL) {
          let ox = 0, oy = 0;
          const cx = x + CELL / 2, cy = y + CELL / 2;
          for (const p of live) {
            const dx = cx - p.x, dy = cy - p.y, r = Math.hypot(dx, dy);
            if (r >= R || r < 0.001) continue;
            const fall = Math.exp(-(r * r) / (R * R * 0.35)) * p.s;
            const push = AMP * fall * Math.sin(r / WAVE * Math.PI * 2 - p.age * 9);
            ox += (dx / r) * push; oy += (dy / r) * push;
          }
          if (!ox && !oy) continue;
          const sxp = Math.min(Math.max(0, (x - ox) * dpr), src.width - c), syp = Math.min(Math.max(0, (y - oy) * dpr), src.height - c);
          ctx!.drawImage(src, sxp, syp, c, c, x * dpr, y * dpr, c + 1, c + 1);
        }
      }
      raf = requestAnimationFrame(frame);
    }

    const kick = () => { if (!raf) raf = requestAnimationFrame(frame); };
    const onMove = (e: PointerEvent) => {
      if (e.pointerType === "touch") return;
      if (!W || W !== fig.clientWidth || H !== fig.clientHeight) setup();
      const b = fig.getBoundingClientRect();
      pts.push({ x: e.clientX - b.left, y: e.clientY - b.top, t: performance.now() });
      if (pts.length > TRAIL) pts.shift();
      kick();
    };

    fig.addEventListener("pointermove", onMove);
    if (img.complete) setup(); else img.addEventListener("load", setup);
    addEventListener("resize", setup);
    return () => {
      cancelAnimationFrame(raf);
      fig.removeEventListener("pointermove", onMove);
      img.removeEventListener("load", setup);
      removeEventListener("resize", setup);
    };
  }, []);

  return <canvas ref={ref} className="warp" aria-hidden="true" />;
}

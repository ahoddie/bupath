"use client";

import { useEffect, useRef } from "react";

/* The pointer presses a dent into the photo: nearby tiles shrink and pull in toward it, then ease back out. */
const CELL = 14, R = 92, PULL = 0.14, SHRINK = 0.26, FADE = 700;

export function PhotoWarp() {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const cv = ref.current, fig = cv?.parentElement, img = fig?.querySelector("img");
    const ctx = cv?.getContext("2d");
    if (!cv || !fig || !img || !ctx) return;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    let W = 0, H = 0, dpr = 1, cols = 0, rows = 0, a = new Float32Array(0);
    let mx = -999, my = -999, inside = false, raf = 0, last = 0, cur = 0;
    const src = document.createElement("canvas"), sx = src.getContext("2d")!;
    const css = (n: string) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();

    /* The photo, cropped the way the page shows it, at screen resolution. */
    function setup() {
      W = fig!.clientWidth; H = fig!.clientHeight; dpr = devicePixelRatio || 1;
      if (!W || !H || !img!.naturalWidth) return;
      cv!.width = src.width = Math.round(W * dpr); cv!.height = src.height = Math.round(H * dpr);
      ctx!.setTransform(dpr, 0, 0, dpr, 0, 0);
      const iw = img!.naturalWidth, ih = img!.naturalHeight, sc = Math.max(W / iw, H / ih), dw = iw * sc, dh = ih * sc;
      sx.imageSmoothingQuality = "high";
      sx.drawImage(img!, (W - dw) * 0.5 * dpr, (H - dh) * 0.45 * dpr, dw * dpr, dh * dpr);
      cols = Math.ceil(W / CELL); rows = Math.ceil(H / CELL); a = new Float32Array(cols * rows);
    }

    function frame(now: number) {
      const dt = Math.min(64, now - (last || now)); last = now;
      if (inside) {
        const c0 = Math.max(0, Math.floor((mx - R) / CELL)), c1 = Math.min(cols - 1, Math.ceil((mx + R) / CELL));
        const r0 = Math.max(0, Math.floor((my - R) / CELL)), r1 = Math.min(rows - 1, Math.ceil((my + R) / CELL));
        for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) {
          const d = Math.hypot(c * CELL + CELL / 2 - mx, r * CELL + CELL / 2 - my);
          if (d >= R) continue;
          let t = 1 - d / R; t = t * t * (3 - 2 * t);
          const i = r * cols + c;
          if (t > a[i]) a[i] += (t - a[i]) * 0.22;
        }
      }
      cur += ((inside ? 1 : 0) - cur) * 0.2;

      ctx!.clearRect(0, 0, W, H);
      const paper = css("--paper"), ink = css("--ink"), red = css("--red");
      let live = cur > 0.01;

      /* Paper under every pressed cell, so the gaps read as holes. */
      ctx!.fillStyle = paper;
      for (let i = 0; i < a.length; i++) {
        if (a[i] <= 0.002) continue;
        live = true;
        ctx!.globalAlpha = Math.min(0.75, a[i] * 1.6);
        ctx!.fillRect((i % cols) * CELL, Math.floor(i / cols) * CELL, CELL, CELL);
      }

      /* Each tile keeps its own piece of the photo, smaller and pulled toward the pointer. */
      for (let i = 0; i < a.length; i++) {
        const v = a[i];
        if (v <= 0.002) continue;
        const x = (i % cols) * CELL, y = Math.floor(i / cols) * CELL;
        const dx = mx - (x + CELL / 2), dy = my - (y + CELL / 2);
        const s = CELL * (1 - SHRINK * v);
        const px = x + CELL / 2 + dx * PULL * v - s / 2, py = y + CELL / 2 + dy * PULL * v - s / 2;
        ctx!.globalAlpha = 1;
        ctx!.drawImage(src, x * dpr, y * dpr, CELL * dpr, CELL * dpr, px, py, s, s);
        ctx!.globalAlpha = 0.14 * v * v;
        ctx!.fillStyle = ink;
        ctx!.fillRect(px, py, s, s);
        a[i] = Math.max(0, v - dt / FADE);
      }

      if (cur > 0.01 && mx >= 0) {
        const x = Math.floor(mx / CELL) * CELL, y = Math.floor(my / CELL) * CELL, ins = 2 + (1 - cur) * CELL * 0.4;
        ctx!.globalAlpha = cur;
        ctx!.fillStyle = red; ctx!.strokeStyle = ink; ctx!.lineWidth = 1;
        ctx!.beginPath(); ctx!.roundRect(x + ins + 0.5, y + ins + 0.5, CELL - ins * 2 - 1, CELL - ins * 2 - 1, 2); ctx!.fill(); ctx!.stroke();
      }
      ctx!.globalAlpha = 1;
      raf = live ? requestAnimationFrame(frame) : 0;
      if (!raf) { last = 0; ctx!.clearRect(0, 0, W, H); }
    }

    const kick = () => { if (!raf) raf = requestAnimationFrame(frame); };
    const onMove = (e: PointerEvent) => {
      if (e.pointerType === "touch") return;
      if (!cols || W !== fig.clientWidth || H !== fig.clientHeight) setup();
      const b = fig.getBoundingClientRect();
      mx = e.clientX - b.left; my = e.clientY - b.top; inside = true; kick();
    };
    const onLeave = () => { inside = false; kick(); };

    fig.addEventListener("pointermove", onMove);
    fig.addEventListener("pointerleave", onLeave);
    if (img.complete) setup(); else img.addEventListener("load", setup);
    addEventListener("resize", setup);
    return () => {
      cancelAnimationFrame(raf);
      fig.removeEventListener("pointermove", onMove);
      fig.removeEventListener("pointerleave", onLeave);
      img.removeEventListener("load", setup);
      removeEventListener("resize", setup);
    };
  }, []);

  return <canvas ref={ref} className="warp" aria-hidden="true" />;
}

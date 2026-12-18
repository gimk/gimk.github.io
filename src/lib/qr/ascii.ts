/**
 * ascii.ts — draws an animated QR code as monospace glyphs on a canvas.
 *
 * Each module is two glyph columns wide and one row tall, so the cells stay
 * square. Fixed, content and error-correction modules draw as solid blocks;
 * the filler and remainder modules play a texture field. The quiet zone is
 * plain. The filler animation (wave, ripple or spiral) is picked at random on
 * each mount: every frame is a complete, scannable QR code (see core.ts).
 *
 * Colours come from the theme: --color-ink glyphs on a --color-page ground.
 * Light mode: black on orange-50. Dark mode: white on slate-950, so the code
 * is inverted there (the iPhone camera and Google Lens read inverted codes).
 */
import { build, frame, type Layout } from "./core";

const QZ = 4; // quiet zone, in modules

/** The theme's page and ink colours, as "r g b" triplets (see global.css). */
function themeColours(): { paper: string; ink: string } {
  const css = getComputedStyle(document.documentElement);
  const v = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
  return { paper: v("--color-page", "255 247 237"), ink: v("--color-ink", "0 0 0") };
}
const UPDATES_PER_SECOND = 12;

/**
 * Filler animations, from the QR maker artifact. Each returns true where the
 * filler should be dark. x, y in modules, c = centre, t in seconds.
 */
type Pattern = (x: number, y: number, c: number, t: number) => boolean;
const PATTERNS: Record<string, Pattern> = {
  // Wave: diagonal bands that travel.
  wave: (x, y, _c, t) => Math.sin((x * 0.8 + y * 0.6) / 1.6 - t * 3) > 0,
  // Ripple: rings that grow from the centre.
  ripple: (x, y, c, t) => Math.sin(Math.hypot(x - c, y - c) * 0.55 - t * 2) > 0,
  // Spiral: three arms that turn.
  spiral: (x, y, c, t) => Math.sin(Math.atan2(y - c, x - c) * 3 + Math.hypot(x - c, y - c) / 1.6 - t * 3) > 0,
};

/** The texture field for the filler modules. */
function fieldAt(x: number, y: number, t: number): number {
  return Math.sin(x * 0.35 + y * 0.25 + t * 1.3);
}

/** The glyph for one half-module cell. h is the glyph column (0 or 1). */
function asciiGlyph(cls: number, dark: boolean, x: number, y: number, h: number, t: number): string {
  if (cls !== 2 && cls !== 4) return dark ? "█" : " ";
  const v = fieldAt(x + h * 0.5, y, t);
  if (dark) return v > 0 ? "█" : "▓";
  return v < -0.33 ? " " : v < 0.33 ? "·" : ".";
}

/**
 * Mount an animated ASCII QR code for `text` on `canvas`.
 * Returns a cleanup function that stops the animation and all observers.
 */
export function mountAsciiQr(canvas: HTMLCanvasElement, text: string, opts?: { cssSize?: number }): () => void {
  const cssSize = opts?.cssSize ?? 136;
  // The minimum version for the text, but at least 5: the filler then gets about a third of the modules.
  const L: Layout = build({ text, ecl: "M", version: "auto", minVersion: 5, mask: "auto" });
  const S = L.size;
  const W = S + QZ * 2;
  // A new pattern each time the card mounts (each page visit).
  // Never the same pattern twice in a row in this tab, so each visit changes.
  let previous: string | null = null;
  try {
    previous = sessionStorage.getItem("qr-pattern");
  } catch {
    /* storage blocked: a plain random pick */
  }
  const names = Object.keys(PATTERNS).filter((n) => n !== previous);
  const name = names[Math.floor(Math.random() * names.length)];
  try {
    sessionStorage.setItem("qr-pattern", name);
  } catch {
    /* storage blocked */
  }
  const pattern = PATTERNS[name];
  canvas.dataset.pattern = name;

  // Module size in device pixels: even, at least 4.
  // Draw at 2x or more, even on 1x screens: each glyph column needs whole
  // pixels, and CSS scales the canvas down to cssSize.
  const dpr = Math.max(2, window.devicePixelRatio || 1);
  // Nearest even size, so each module splits into two whole glyph columns.
  const px = Math.max(4, 2 * Math.round((cssSize * dpr) / W / 2));
  const cw = px / 2; // glyph column width
  const side = W * px;
  canvas.width = side;
  canvas.height = side;
  canvas.style.width = `${(W * px) / dpr}px`;
  canvas.style.height = `${(W * px) / dpr}px`;

  const ctx = canvas.getContext("2d");
  if (!ctx) return () => {};
  const g = ctx;
  let { paper, ink } = themeColours();

  // Glyph atlas: each (glyph, alpha) pre-rendered once per module size.
  const atlas = new Map<string, HTMLCanvasElement>();
  let atlasPx = 0;
  function glyphCell(ch: string, alpha: number): HTMLCanvasElement | null {
    if (ch === " ") return null;
    if (atlasPx !== px) {
      atlas.clear();
      atlasPx = px;
    }
    const key = `${ch}|${alpha}`;
    const cached = atlas.get(key);
    if (cached) return cached;
    const cell = document.createElement("canvas");
    cell.width = cw;
    cell.height = px;
    const g = cell.getContext("2d");
    if (!g) return null;
    g.font = `600 ${px * 0.92}px "JetBrains Mono", ui-monospace, monospace`;
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillStyle = `rgb(${ink} / ${alpha})`;
    if (ch === "█") g.fillRect(0, 0, cw, px);
    g.fillText(ch, cw / 2, px / 2);
    atlas.set(key, cell);
    return cell;
  }

  function drawFrame(t: number): void {
    const mods = frame(L, (x, y) => pattern(x, y, S / 2, t));
    g.imageSmoothingEnabled = false;
    g.fillStyle = `rgb(${paper})`;
    g.fillRect(0, 0, side, side);

    // The code itself. The quiet zone around it stays plain.
    for (let y = 0; y < S; y++)
      for (let x = 0; x < S; x++) {
        const i = y * S + x;
        const cls = L.cls[i];
        const dark = mods[i] === 1;
        const gx = (x + QZ) * px;
        const gy = (y + QZ) * px;
        g.fillStyle = `rgb(${paper})`;
        for (let h = 0; h < 2; h++) {
          const cx = gx + h * cw;
          g.fillRect(cx, gy, cw, px);
          const ch = asciiGlyph(cls, dark, x, y, h, t);
          const cell = glyphCell(ch, !dark && (cls === 2 || cls === 4) ? 0.35 : 1);
          if (cell) g.drawImage(cell, cx, gy);
        }
      }
  }

  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  let destroyed = false;
  let raf = 0;
  let last = 0;
  let acc = 0;
  let t = 0;
  let inView = true;

  function tick(now: number): void {
    raf = requestAnimationFrame(tick);
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    t += dt;
    acc += dt;
    if (acc >= 1 / UPDATES_PER_SECOND) {
      acc %= 1 / UPDATES_PER_SECOND;
      drawFrame(t);
    }
  }
  function startLoop(): void {
    if (raf || !begun || reduced || destroyed || !inView || document.hidden) return;
    last = performance.now();
    acc = 0;
    raf = requestAnimationFrame(tick);
  }
  function stopLoop(): void {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
  }

  const io = new IntersectionObserver((entries) => {
    inView = entries.some((e) => e.isIntersecting);
    if (inView) startLoop();
    else stopLoop();
  });
  io.observe(canvas);

  const onVisibility = () => {
    if (document.hidden) stopLoop();
    else startLoop();
  };
  document.addEventListener("visibilitychange", onVisibility);

  // The theme toggle switches the `dark` class on <html>: take the new colours.
  const themeObserver = new MutationObserver(() => {
    ({ paper, ink } = themeColours());
    atlas.clear();
    if (begun) drawFrame(t);
  });
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });

  // Wait for the font before the first draw; draw anyway if it fails.
  let begun = false;
  const begin = () => {
    if (begun || destroyed) return;
    begun = true;
    atlas.clear();
    drawFrame(t);
    startLoop();
  };
  if (typeof document.fonts?.load === "function") {
    document.fonts.load("600 20px \"JetBrains Mono\"").then(begin, begin);
  } else {
    begin();
  }

  return () => {
    destroyed = true;
    stopLoop();
    io.disconnect();
    themeObserver.disconnect();
    document.removeEventListener("visibilitychange", onVisibility);
  };
}
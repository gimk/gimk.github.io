/**
 * The globe in the home hero. The home script owns the page states, the scroll
 * target and the inks. This controller owns the globe buffer, its labels and
 * the two short transitions between the wave and the globe.
 */
import type { AsciiEngine } from "./ascii/engine";
import { Globe, GLOBE_RADIUS, siteDots, type GlobeDot } from "./ascii/globe";
import type { AsciiState, Rect } from "./ascii/types";
import { SITES } from "./sites";

export interface Point {
  x: number;
  y: number;
}

export interface HomeGlobeHooks {
  readonly heroIndex: number;
  waveHero(): AsciiState;
  scrollTarget(): number;
  registerHome(): void;
  setHeroState(state: AsciiState): void;
  applyInks(): void;
  /** The point if the event is in the hero toggle zone, otherwise null. */
  zone(event: PointerEvent | MouseEvent): Point | null;
}

export interface HomeGlobe {
  readonly active: boolean;
  readonly transitioning: boolean;
  readonly presence: number;
  /** The part of the globe that is on screen, before the scroll fade. */
  readonly inkWeight: number;
  prepare(): void;
  toggle(point?: Point): void;
  centre(): Point;
  /** Run one home frame. True means that a transition owns the engine target. */
  update(now: number, scrollTarget: number): boolean;
  destroy(): void;
}

const wrapPi = (a: number) => {
  const t = (((a + Math.PI) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  return t - Math.PI;
};
const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
const clamp01 = (v: number) => clamp(v, 0, 1);
const smoothstep = (a: number, b: number, x: number) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};
const DEG = Math.PI / 180;
// The globe opens on Europe (12 E, 46 N) and rests there before it turns.
const TARGET_YAW = -12 * DEG;
const INITIAL_PITCH = 46 * DEG;
const EUROPE_REST_MS = 4500;
const IDLE_PITCH = 0.35;
const GLOBE_INTENSITY = 1.55;
const GLOBE_AMBIENT = 0.12;
// Non-zero warp enables the engine's glyph scatter; this stays visually rigid.
const GLOBE_WARP = 1e-4;
const GLOBE_SHAPE = "home-globe";
const AUTO_SPEED = 0.2;

const LABEL_LIFT = 26;
const LABEL_ACTIVE_LIFT = 34;
const LABEL_SCREEN_PAD = 8;
const LABEL_HEADER_CLEARANCE = 72;
const LABEL_DIM_RATE = 10;
const LABEL_VISIBILITY_MIN = 0.02;
const LABEL_SPRING_STIFFNESS = 130;
const LABEL_SPRING_DAMPING = 10;
const LABEL_SPRING_STEP = 1 / 240;
const LABEL_MAX_DISTANCE = 70;
const LABEL_POP_SPEED = 160;
const LABEL_TILT_FACTOR = 0.012;
const LABEL_MAX_TILT = 7;

// Transition timeline (ms). The engine smooths k, so k itself is linear.
const OPEN_MS = 1500;
const CLOSE_MS = 1200;
const OPEN_SPIN_MS = 150;
// Start with the settled globe so no label sits away from its scattered dot.
const LABEL_START_MS = 1500;
const LABEL_STEP_MS = 70;
const LABEL_FADE_MS = 250;
const CLOSE_LABEL_FADE_MS = 200;
const TOGGLE_MIN_PROGRESS = 0.6;

// Extra yaw when the opening spin starts, decaying into the autorotation.
const SPIN_SPEED = 7;
const SPIN_DECAY = 2.4;
const SPIN_TOTAL = SPIN_SPEED / SPIN_DECAY;
// Start one whole spin before Europe: it comes in over Asia, never the Pacific.
const INITIAL_YAW = TARGET_YAW - SPIN_TOTAL;

// Double click / tap: two taps within this time and distance.
const DOUBLE_TAP_MS = 380;
const DOUBLE_TAP_DIST = 30;

interface LabelSpring {
  x: number;
  y: number;
  vx: number;
  vy: number;
  initialized: boolean;
}
interface LabelRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

type Phase = "off" | "opening" | "on" | "closing";

export function createHomeGlobe(engine: AsciiEngine, hooks: HomeGlobeHooks): HomeGlobe {
  const root = document.documentElement;
  const layer = document.getElementById("home-globe")!;
  const labelsLayer = document.getElementById("home-globe-labels")!;
  const grab = document.getElementById("home-globe-grab")!;
  const srList = document.getElementById("home-globe-sr-sites")!;
  const toggleButton = document.getElementById("home-globe-toggle")!;
  const labels = [...labelsLayer.querySelectorAll<HTMLElement>(".home-globe-label")];
  const labelNames = labels.map((label) => label.querySelector<HTMLElement>(".home-globe-label-name")!);
  const labelBoxes = labels.map((label) => label.querySelector<HTMLElement>(".home-globe-label-box")!);
  const labelLines = labels.map((label) => label.querySelector<HTMLElement>(".home-globe-label-line")!);
  const labelPins = labels.map((label) => label.querySelector<HTMLElement>(".home-globe-label-pin")!);
  const labelLinks = [...labelsLayer.querySelectorAll<HTMLAnchorElement>(".home-globe-label-link")];
  const labelMetrics = labelBoxes.map(() => ({ width: 0, height: 0 }));
  const siteLinks = [...srList.querySelectorAll<HTMLAnchorElement>("[data-site-link]")];

  // Found sites stay in memory for this visit. There is no stored state.
  const found = SITES.map(() => false);
  let dots: GlobeDot[] = [];
  let globe: Globe | null = null;
  let phase: Phase = "off";
  let presence = 0;
  let inkWeight = 0;
  let destroyed = false;
  let activeInstalled = false;

  // Preparation is split into idle steps. A toggle cancels the remaining steps
  // and builds anything that is still missing at that moment.
  const idleWindow = window as Window & {
    requestIdleCallback?: (callback: () => void) => number;
    cancelIdleCallback?: (id: number) => void;
  };
  const pendingIdle = new Map<number, boolean>();
  let preparationStarted = false;

  function scheduleIdle(callback: () => void) {
    let id = 0;
    const run = () => {
      pendingIdle.delete(id);
      if (!destroyed) callback();
    };
    if (idleWindow.requestIdleCallback) {
      id = idleWindow.requestIdleCallback(run);
      pendingIdle.set(id, true);
    } else {
      id = window.setTimeout(run, 40);
      pendingIdle.set(id, false);
    }
  }

  function cancelPreparation() {
    for (const [id, idle] of pendingIdle) {
      if (idle) idleWindow.cancelIdleCallback?.(id);
      else clearTimeout(id);
    }
    pendingIdle.clear();
  }

  function ensureBuilt() {
    cancelPreparation();
    if (globe) return;
    dots = siteDots(SITES);
    globe = new Globe(dots);
    globe.update(INITIAL_YAW, INITIAL_PITCH, -1, 0, found, 0);
  }

  function prepare() {
    if (destroyed || preparationStarted || globe || phase !== "off") return;
    preparationStarted = true;
    scheduleIdle(() => {
      dots = siteDots(SITES);
      scheduleIdle(() => {
        globe = new Globe(dots);
        scheduleIdle(() => {
          globe?.update(INITIAL_YAW, INITIAL_PITCH, -1, 0, found, 0);
        });
      });
    });
  }

  // View state. The interaction constants and springs are the same as before.
  let yaw = INITIAL_YAW;
  let pitch = INITIAL_PITCH;
  let drawnYaw = yaw;
  let drawnPitch = pitch;
  let active = -1;
  let pinned = -1;
  let flight: number | null = null;
  let interacted = false;
  let autoRotating = false;
  /** 0..1: the autorotation starts gently. */
  let autoRamp = 0;
  let openedAt = 0;
  let angularSpeed = 0;
  let velocityYaw = 0;
  let velocityPitch = 0;
  let held = false;
  let pointerId: number | null = null;
  let lastPointerX = 0;
  let lastPointerY = 0;
  let lastPointerTime = 0;
  let lastMoveAt = 0;
  let totalMovement = 0;
  let lastInteraction = performance.now();
  let lastFrame = performance.now();
  let transitionT0 = 0;
  let transitionFrom = 0;
  let transitionRate = 0;
  let transitionDuration = 1;
  let k = 0;
  let spinStarted = false;
  let spinBoost = 0;
  let labelsShownAt: number | null = null;
  let resizeObserver: ResizeObserver | null = null;
  /** Where the engine's cursor lens is lit, or null when it is off. */
  let lensPoint: Point | null = null;

  const lastLabelOpacity: number[] = new Array(labels.length).fill(0);
  const labelDim: number[] = new Array(labels.length).fill(1);
  const labelWasActive: boolean[] = new Array(labels.length).fill(false);
  const labelSprings: LabelSpring[] = labels.map(() => ({
    x: 0,
    y: 0,
    vx: 0,
    vy: 0,
    initialized: false,
  }));
  const labelRects: LabelRect[] = labels.map(() => ({ left: 0, top: 0, width: 0, height: 0 }));

  function syncButton() {
    const on = phase !== "off";
    const text = on ? "Show the animation" : "Show my sites on a globe";
    if (toggleButton.textContent !== text) toggleButton.textContent = text;
    toggleButton.setAttribute("aria-pressed", String(on));
  }

  function resetView() {
    yaw = engine.reducedMotion ? TARGET_YAW : INITIAL_YAW;
    pitch = INITIAL_PITCH;
    drawnYaw = yaw;
    drawnPitch = pitch;
    active = -1;
    pinned = -1;
    flight = null;
    interacted = false;
    autoRotating = false;
    angularSpeed = 0;
    velocityYaw = 0;
    velocityPitch = 0;
    held = false;
    pointerId = null;
    totalMovement = 0;
    lastInteraction = performance.now();
    k = 0;
    spinStarted = false;
    spinBoost = 0;
    labelsShownAt = null;
    presence = 0;
    inkWeight = 0;
    lastLabelOpacity.fill(0);
    labelDim.fill(1);
    labelWasActive.fill(false);
    for (const spring of labelSprings) {
      spring.x = 0;
      spring.y = 0;
      spring.vx = 0;
      spring.vy = 0;
      spring.initialized = false;
    }
    grab.classList.remove("is-dragging");
  }

  const markFound = (i: number) => {
    found[i] = true;
  };

  // ---- Geometry ----

  const geometry = () => {
    const wide = innerWidth >= 768;
    const D = wide
      ? Math.min(innerHeight * 0.8, innerWidth * 0.46)
      : Math.min(innerWidth * 0.92, innerHeight * 0.42);
    const cx = wide ? innerWidth * 0.745 : innerWidth * 0.5;
    const cy = wide ? innerHeight * 0.53 : innerHeight * 0.3;
    return { wide, D, cx, cy, S: D / GLOBE_RADIUS };
  };
  const frameRect = (): Rect => {
    const g = geometry();
    const side = g.D * 1.9;
    return { x: g.cx - side / 2, y: g.cy - side / 2, w: side, h: side };
  };
  const focusRect = (): Rect => {
    const g = geometry();
    return { x: g.cx - g.S / 2, y: g.cy - g.S / 2, w: g.S, h: g.S };
  };
  const globeState: AsciiState = {
    id: "home-globe",
    field: "calm",
    shape: GLOBE_SHAPE,
    frame: frameRect,
    focus: focusRect,
    intensity: GLOBE_INTENSITY,
    ambient: GLOBE_AMBIENT,
    shapeScale: 1,
    warp: GLOBE_WARP,
    texture: 0.15,
  };

  /** The dot edge and the spring target above it, using the shown view. */
  function labelTarget(i: number, p: { x: number; y: number }, g: ReturnType<typeof geometry>) {
    const px = g.cx + (p.x * g.D) / 2;
    const py = g.cy + (p.y * g.D) / 2;
    const radius = i === active ? 0.075 : found[i] ? 0.05 : 0.042;
    const edgeY = py - Math.sin(radius) * (g.D / 2);
    const lift = i === active ? LABEL_ACTIVE_LIFT : LABEL_LIFT;
    return { px, edgeY, x: px, y: edgeY - lift };
  }

  function labelRectangle(i: number, p: { x: number; y: number }, spring: LabelSpring) {
    const metrics = labelMetrics[i]!;
    const shift = -(50 + 38 * p.x);
    const rawLeft = spring.x + (shift / 100) * metrics.width;
    const maxLeft = Math.max(LABEL_SCREEN_PAD, innerWidth - LABEL_SCREEN_PAD - metrics.width);
    const left = clamp(rawLeft, LABEL_SCREEN_PAD, maxLeft);
    const offsetX = left - rawLeft;
    const anchorX = spring.x + offsetX;
    const minBottom = LABEL_HEADER_CLEARANCE + metrics.height;
    const maxBottom = Math.max(minBottom, innerHeight - LABEL_SCREEN_PAD);
    const anchorY = clamp(spring.y, minBottom, maxBottom);
    const top = anchorY - metrics.height;
    return { left, top, width: metrics.width, height: metrics.height, anchorX, anchorY };
  }

  /** Integrate one label with fixed spring substeps and a bounded lag. */
  function moveLabel(
    i: number,
    targetX: number,
    targetY: number,
    dt: number,
    opacity: number,
    isActive: boolean,
    reduced: boolean,
  ): LabelSpring {
    const spring = labelSprings[i]!;
    const wasVisible = lastLabelOpacity[i]! > LABEL_VISIBILITY_MIN;
    const becameActive = isActive && !labelWasActive[i]!;
    const snap = !spring.initialized || reduced || opacity <= LABEL_VISIBILITY_MIN;
    if (snap) {
      spring.x = targetX;
      spring.y = targetY;
      spring.vx = 0;
      spring.vy = 0;
      spring.initialized = true;
    }
    if (!reduced && opacity > LABEL_VISIBILITY_MIN && (!wasVisible || becameActive)) {
      spring.vy = -LABEL_POP_SPEED;
    }
    if (!reduced && opacity > LABEL_VISIBILITY_MIN) {
      let remaining = dt;
      while (remaining > 0) {
        const step = Math.min(LABEL_SPRING_STEP, remaining);
        spring.vx +=
          (LABEL_SPRING_STIFFNESS * (targetX - spring.x) - LABEL_SPRING_DAMPING * spring.vx) * step;
        spring.vy +=
          (LABEL_SPRING_STIFFNESS * (targetY - spring.y) - LABEL_SPRING_DAMPING * spring.vy) * step;
        spring.x += spring.vx * step;
        spring.y += spring.vy * step;

        const dx = spring.x - targetX;
        const dy = spring.y - targetY;
        const distance = Math.hypot(dx, dy);
        if (distance > LABEL_MAX_DISTANCE) {
          const nx = dx / distance;
          const ny = dy / distance;
          spring.x = targetX + nx * LABEL_MAX_DISTANCE;
          spring.y = targetY + ny * LABEL_MAX_DISTANCE;
          const outwardSpeed = spring.vx * nx + spring.vy * ny;
          if (outwardSpeed > 0) {
            spring.vx -= outwardSpeed * nx;
            spring.vy -= outwardSpeed * ny;
          }
        }
        remaining -= step;
      }
    } else {
      spring.vx = 0;
      spring.vy = 0;
    }
    labelWasActive[i] = isActive;
    return spring;
  }

  function setActive(next: number, speed = angularSpeed) {
    active = next;
    if (next >= 0 && interacted && !autoRotating && speed < 2.5) markFound(next);
  }

  function markInteraction() {
    interacted = true;
    lastInteraction = performance.now();
    autoRotating = false;
  }

  function flyTo(i: number) {
    flight = i;
    velocityYaw = 0;
    velocityPitch = 0;
  }

  function easeToDot(i: number, dt: number, rate: number): boolean {
    const dy = wrapPi(-dots[i]!.lon - yaw);
    const dp = clamp(dots[i]!.lat, -1.25, 1.25) - pitch;
    if (engine.reducedMotion) {
      yaw += dy;
      pitch += dp;
      return true;
    }
    const blend = 1 - Math.exp(-dt * rate);
    yaw += dy * blend;
    pitch += dp * blend;
    return Math.abs(dy) < 0.001 && Math.abs(dp) < 0.001;
  }

  function nearestTap(x: number, y: number): number {
    if (!globe) return -1;
    const g = geometry();
    const gl = globe;
    let nearest = -1;
    let nearestDistance = Infinity;
    for (let i = 0; i < dots.length; i++) {
      const p = gl.project(dots[i]!.lat, dots[i]!.lon, yaw, pitch);
      if (p.z <= 0.1) continue;
      const px = g.cx + (p.x * g.D) / 2;
      const py = g.cy + (p.y * g.D) / 2;
      const distance = Math.hypot(x - px, y - py);
      if (distance <= 30 && distance < nearestDistance) {
        nearest = i;
        nearestDistance = distance;
      }
    }
    if (nearest >= 0) return nearest;
    for (let i = 0; i < dots.length; i++) {
      if (lastLabelOpacity[i]! <= 0.3) continue;
      const p = gl.project(dots[i]!.lat, dots[i]!.lon, yaw, pitch);
      if (p.z <= 0.12) continue;
      const rect = labelRects[i]!;
      if (x < rect.left || x > rect.left + rect.width || y < rect.top || y > rect.top + rect.height) {
        continue;
      }
      const distance = Math.hypot(x - rect.left - rect.width / 2, y - rect.top - rect.height / 2);
      if (distance < nearestDistance) {
        nearest = i;
        nearestDistance = distance;
      }
    }
    return nearest;
  }

  function focusedDot(): number {
    if (!globe) return -1;
    const gl = globe;
    const angles: number[] = [];
    let nearest = -1;
    let nearestAngle = Infinity;
    for (let i = 0; i < dots.length; i++) {
      const z = clamp(gl.project(dots[i]!.lat, dots[i]!.lon, yaw, pitch).z, -1, 1);
      const angle = Math.acos(z);
      angles[i] = angle;
      if (angle < nearestAngle) {
        nearest = i;
        nearestAngle = angle;
      }
    }
    if (active >= 0) {
      const currentAngle = angles[active]!;
      const clearlyNearer = nearest !== active && currentAngle - nearestAngle > 0.05;
      if (currentAngle <= 0.36 && !clearlyNearer) return active;
    }
    return nearestAngle < 0.27 ? nearest : -1;
  }

  // ---- Pointer, keyboard and toggle detection ----

  function onPointerDown(e: PointerEvent) {
    // The engine must not open its press hole below the grab surface.
    e.stopPropagation();
    if (e.button !== 0 || !e.isPrimary || phase !== "on" || presence <= 0.6) return;
    markInteraction();
    pinned = -1;
    flight = null;
    velocityYaw = 0;
    velocityPitch = 0;
    held = true;
    pointerId = e.pointerId;
    lastPointerX = e.clientX;
    lastPointerY = e.clientY;
    lastPointerTime = performance.now();
    lastMoveAt = lastPointerTime;
    totalMovement = 0;
    grab.classList.add("is-dragging");
  }

  function onPointerMove(e: PointerEvent) {
    if (!held || e.pointerId !== pointerId) return;
    if (e.pointerType !== "touch") e.preventDefault();
    const now = performance.now();
    const dx = e.clientX - lastPointerX;
    const dy = e.clientY - lastPointerY;
    const radius = geometry().D / 2;
    const dyaw = dx / radius;
    const nextPitch = clamp(pitch + dy / radius, -1.25, 1.25);
    const dpitch = nextPitch - pitch;
    yaw += dyaw;
    pitch = nextPitch;
    const dt = Math.max(0.001, (now - lastPointerTime) / 1000);
    const smoothing = 1 - Math.exp(-dt * 20);
    velocityYaw += (dyaw / dt - velocityYaw) * smoothing;
    velocityPitch += (dpitch / dt - velocityPitch) * smoothing;
    totalMovement += Math.hypot(dx, dy);
    lastPointerX = e.clientX;
    lastPointerY = e.clientY;
    lastPointerTime = now;
    lastMoveAt = now;
    lastInteraction = now;
  }

  function endDrag(e: PointerEvent, cancelled: boolean) {
    held = false;
    pointerId = null;
    grab.classList.remove("is-dragging");
    const now = performance.now();
    const tapLimit = e.pointerType === "touch" ? 24 : 6;
    const isTap = !cancelled && totalMovement < tapLimit;
    const tap = isTap ? nearestTap(e.clientX, e.clientY) : -1;
    if (cancelled || engine.reducedMotion || totalMovement < 6 || now - lastMoveAt > 80) {
      velocityYaw = 0;
      velocityPitch = 0;
    }
    const speed = Math.hypot(velocityYaw, velocityPitch);
    if (speed > 8) {
      velocityYaw = (velocityYaw / speed) * 8;
      velocityPitch = (velocityPitch / speed) * 8;
    }
    if (tap >= 0) {
      velocityYaw = 0;
      velocityPitch = 0;
      flyTo(tap);
    }
    markInteraction();
  }

  function onPointerUp(e: PointerEvent) {
    if (!held || e.pointerId !== pointerId) return;
    endDrag(e, false);
  }

  function onPointerCancel(e: PointerEvent) {
    if (!held || e.pointerId !== pointerId) return;
    endDrag(e, true);
  }

  function onKeyDown(e: KeyboardEvent) {
    if (phase !== "on" || presence <= 0.6) return;
    let dyaw = 0;
    let dpitch = 0;
    if (e.key === "ArrowLeft") dyaw = -0.12;
    else if (e.key === "ArrowRight") dyaw = 0.12;
    else if (e.key === "ArrowUp") dpitch = 0.12;
    else if (e.key === "ArrowDown") dpitch = -0.12;
    else return;
    e.preventDefault();
    e.stopPropagation();
    markInteraction();
    pinned = -1;
    flight = null;
    velocityYaw = 0;
    velocityPitch = 0;
    yaw += dyaw;
    pitch = clamp(pitch + dpitch, -1.25, 1.25);
  }

  function onGlobalKey(e: KeyboardEvent) {
    if (e.key !== "Escape" || phase === "off" || presence <= 0.6) return;
    e.preventDefault();
    close();
  }

  // This listener is installed on open, after the engine has installed its
  // own window pointermove listener. It only clears the lens; it does not stop
  // the event, so the header and other pointer users still receive it.
  function onLensPointerMove(e: PointerEvent) {
    lensPoint = { x: e.clientX, y: e.clientY };
    clearLens();
  }

  /** Also runs per frame: the globe can arrive under a pointer that rests. */
  function clearLens() {
    if (!lensPoint || phase === "off" || presence <= 0.3) return;
    const g = geometry();
    if (Math.hypot(lensPoint.x - g.cx, lensPoint.y - g.cy) > g.D / 2 + 150) return;
    lensPoint = null;
    root.dispatchEvent(new PointerEvent("pointerleave"));
  }

  let trackId = -1;
  let trackX = 0;
  let trackY = 0;
  let trackMoved = 0;
  let tracking = false;
  let lastTapX = 0;
  let lastTapY = 0;
  let lastTapT = 0;
  let hasLastTap = false;

  function onTrackDown(e: PointerEvent) {
    if (!e.isPrimary || e.button !== 0) return;
    // Prevent the engine from opening a press hole or spawning a ripple in the
    // toggle zone while the globe is visible (the grab surface handles its own
    // clicks and drags).
    if (phase !== "off" && presence > 0.3 && e.target !== grab && hooks.zone(e)) {
      e.stopPropagation();
    }
    tracking = true;
    trackId = e.pointerId;
    trackX = e.clientX;
    trackY = e.clientY;
    trackMoved = 0;
    if (phase === "off") lensPoint = { x: trackX, y: trackY };
  }

  function onTrackMove(e: PointerEvent) {
    if (!tracking || e.pointerId !== trackId) return;
    trackMoved += Math.hypot(e.clientX - trackX, e.clientY - trackY);
    trackX = e.clientX;
    trackY = e.clientY;
  }

  function onTrackUp(e: PointerEvent) {
    if (!tracking || e.pointerId !== trackId) return;
    tracking = false;
    trackMoved += Math.hypot(e.clientX - trackX, e.clientY - trackY);
    const zone = hooks.zone(e);
    const limit = e.pointerType === "touch" ? 24 : 6;
    if (!zone || trackMoved >= limit) {
      hasLastTap = false;
      return;
    }
    // A dot or a label keeps its normal flight behaviour. Either tap hitting
    // one of them cancels the double-tap toggle.
    if (phase !== "off" && nearestTap(zone.x, zone.y) >= 0) {
      hasLastTap = false;
      return;
    }
    const now = performance.now();
    if (hasLastTap && now - lastTapT < DOUBLE_TAP_MS && Math.hypot(zone.x - lastTapX, zone.y - lastTapY) < DOUBLE_TAP_DIST) {
      hasLastTap = false;
      toggle();
      return;
    }
    lastTapX = zone.x;
    lastTapY = zone.y;
    lastTapT = now;
    hasLastTap = true;
  }

  function onTrackCancel() {
    tracking = false;
    hasLastTap = false;
  }

  function onSecondDown(e: MouseEvent) {
    if (e.detail > 1 && hooks.zone(e)) e.preventDefault();
  }

  const linkHandlers = siteLinks.map((link) => {
    const i = Number(link.dataset.siteLink);
    const onFocus = () => {
      if (phase === "off" || phase === "closing" || presence <= 0.6) return;
      markInteraction();
      pinned = i;
      flyTo(i);
      angularSpeed = 0;
      setActive(i, 0);
    };
    const onBlur = () => {
      if (pinned === i) pinned = -1;
    };
    return { link, onFocus, onBlur };
  });

  // ---- Visibility and listener lifecycle ----

  function positionGrab() {
    const g = geometry();
    grab.style.left = `${(g.cx - g.D / 2).toFixed(2)}px`;
    grab.style.top = `${(g.cy - g.D / 2).toFixed(2)}px`;
    grab.style.width = `${g.D.toFixed(2)}px`;
    grab.style.height = `${g.D.toFixed(2)}px`;
  }

  function syncVisibility() {
    const visible = phase !== "off" && presence > 0;
    const linksEnabled = visible && phase !== "closing" && presence > 0.6;
    layer.hidden = !visible;
    labelsLayer.hidden = !visible;
    srList.hidden = !visible;
    const canGrab = visible && phase === "on" && presence > 0.6;
    grab.hidden = !canGrab;
    grab.style.pointerEvents = canGrab ? "auto" : "none";
    positionGrab();
    for (const link of siteLinks) link.tabIndex = linksEnabled ? 0 : -1;
    for (const link of labelLinks) {
      const label = link.closest(".home-globe-label");
      link.style.pointerEvents = linksEnabled && label?.classList.contains("is-active") ? "auto" : "none";
    }
    if (phase === "off") {
      for (let i = 0; i < labels.length; i++) {
        labels[i]!.style.opacity = "0";
        lastLabelOpacity[i] = 0;
      }
    }
  }

  function installActive() {
    if (activeInstalled) return;
    activeInstalled = true;
    addEventListener("pointermove", onPointerMove, { capture: true });
    addEventListener("pointerup", onPointerUp, { capture: true });
    addEventListener("pointercancel", onPointerCancel, { capture: true });
    addEventListener("pointermove", onLensPointerMove);
    grab.addEventListener("pointerdown", onPointerDown);
    grab.addEventListener("keydown", onKeyDown);
    addEventListener("keydown", onGlobalKey);
    addEventListener("resize", onResize);
    for (const { link, onFocus, onBlur } of linkHandlers) {
      link.addEventListener("focus", onFocus);
      link.addEventListener("blur", onBlur);
    }
    resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const i = labelBoxes.findIndex((box) => box === entry.target);
        if (i < 0) continue;
        const size = entry.borderBoxSize[0];
        if (size) labelMetrics[i] = { width: size.inlineSize, height: size.blockSize };
        else {
          const rect = entry.target.getBoundingClientRect();
          labelMetrics[i] = { width: rect.width, height: rect.height };
        }
      }
    });
    labelBoxes.forEach((box) => resizeObserver!.observe(box));
  }

  function teardownActive() {
    if (!activeInstalled) return;
    activeInstalled = false;
    removeEventListener("pointermove", onPointerMove, { capture: true });
    removeEventListener("pointerup", onPointerUp, { capture: true });
    removeEventListener("pointercancel", onPointerCancel, { capture: true });
    removeEventListener("pointermove", onLensPointerMove);
    grab.removeEventListener("pointerdown", onPointerDown);
    grab.removeEventListener("keydown", onKeyDown);
    removeEventListener("keydown", onGlobalKey);
    removeEventListener("resize", onResize);
    for (const { link, onFocus, onBlur } of linkHandlers) {
      link.removeEventListener("focus", onFocus);
      link.removeEventListener("blur", onBlur);
    }
    resizeObserver?.disconnect();
    resizeObserver = null;
    held = false;
    pointerId = null;
    grab.classList.remove("is-dragging");
  }

  function onResize() {
    positionGrab();
    if (phase === "opening" || phase === "closing") finishTransition(true);
  }

  // ---- Transition completion ----

  function completeOpen(immediate: boolean) {
    if (phase !== "opening") return;
    if (immediate) engine.hold();
    phase = "on";
    k = 1;
    inkWeight = 1;
    if (labelsShownAt === null) labelsShownAt = performance.now();
    hooks.setHeroState(globeState);
    // hold() clears the shape registry. Restore the live buffer before the
    // home states use it, including when an opening finishes immediately.
    engine.setShape(GLOBE_SHAPE, globe!.buffer);
    hooks.registerHome();
    engine.target = hooks.scrollTarget();
    engine.settle();
    syncButton();
    hooks.applyInks();
  }

  function completeClose(immediate: boolean) {
    if (phase !== "closing") return;
    if (immediate) engine.hold();
    phase = "off";
    k = 0;
    inkWeight = 0;
    presence = 0;
    labelsShownAt = null;
    hooks.setHeroState(hooks.waveHero());
    hooks.registerHome();
    engine.target = hooks.scrollTarget();
    engine.settle();
    teardownActive();
    syncButton();
    syncVisibility();
    hooks.applyInks();
  }

  function finishTransition(immediate: boolean) {
    if (phase === "opening") completeOpen(immediate);
    else if (phase === "closing") completeClose(immediate);
  }

  function transitionProgress(now = performance.now()): number {
    if (phase !== "opening" && phase !== "closing") return 1;
    return clamp01((now - transitionT0) / transitionDuration);
  }

  function transitionK(now: number): number {
    return clamp01(transitionFrom + (now - transitionT0) * transitionRate);
  }

  function setTransition(now: number, from: number, to: number, rate: number) {
    transitionT0 = now;
    transitionFrom = from;
    transitionRate = rate;
    transitionDuration = Math.abs((to - from) / rate);
    k = from;
    inkWeight = smoothstep(0, 1, k);
  }

  /** Use the visible wave and the full-size globe as the only two states. */
  function startTemporaryStates(startK: number) {
    engine.setShape(GLOBE_SHAPE, globe!.buffer);
    if (engine.carrying || Math.abs(engine.progress - hooks.heroIndex) > 0.01) {
      engine.hold();
      // hold() clears the shape registry.
      engine.setShape(GLOBE_SHAPE, globe!.buffer);
    }
    engine.setStates([hooks.waveHero(), globeState]);
    engine.target = startK;
    engine.settle();
  }

  // ---- Opening and closing ----

  function prepareCloseMotion() {
    // Auto-rotation keeps the Earth turning until the wave has replaced it.
    interacted = false;
    flight = null;
    held = false;
    pointerId = null;
    velocityYaw = 0;
    velocityPitch = 0;
    spinBoost = 0;
    grab.hidden = true;
    grab.classList.remove("is-dragging");
  }

  function open() {
    if (destroyed || phase !== "off") return;
    ensureBuilt();
    resetView();
    const now = performance.now();
    openedAt = now;
    phase = "opening";
    setTransition(now, 0, 1, 1 / OPEN_MS);
    lastFrame = now;
    hasLastTap = false;
    layer.hidden = false;
    labelsLayer.hidden = false;
    srList.hidden = false;
    grab.hidden = true;
    installActive();
    syncButton();
    globe!.update(yaw, pitch, active, 0, found, 0);

    if (engine.reducedMotion) {
      // No timeline and no spin: register the final hero state at once.
      completeOpen(false);
      labelsShownAt = now - 10000;
      syncVisibility();
      return;
    }

    startTemporaryStates(0);
    hooks.applyInks();
  }

  function close() {
    if (destroyed || phase === "off" || phase === "closing") return;
    const now = performance.now();
    if (phase === "opening") {
      reverseTransition(now);
      return;
    }
    if (phase !== "on") return;
    ensureBuilt();
    phase = "closing";
    setTransition(now, 1, 0, -1 / CLOSE_MS);
    lastFrame = now;
    hasLastTap = false;
    prepareCloseMotion();

    if (engine.reducedMotion) {
      completeClose(false);
      return;
    }
    startTemporaryStates(1);
    hooks.applyInks();
  }

  /** Reverse at the current k and speed, without replacing the visible states. */
  function reverseTransition(now: number) {
    if (phase !== "opening" && phase !== "closing") return;
    if (transitionProgress(now) < TOGGLE_MIN_PROGRESS) return;
    const currentK = transitionK(now);
    const rate = -transitionRate;
    const opening = phase === "closing";
    phase = opening ? "opening" : "closing";
    setTransition(now, currentK, opening ? 1 : 0, rate);
    hasLastTap = false;
    if (opening) {
      // Labels return with the settled globe. An existing open keeps its spin.
      labelsShownAt = null;
      spinStarted = true;
    } else {
      prepareCloseMotion();
    }
    engine.target = k;
    engine.settle();
    hooks.applyInks();
  }

  function toggle() {
    if (destroyed) return;
    if (phase === "opening" || phase === "closing") {
      reverseTransition(performance.now());
      return;
    }
    if (phase === "on") close();
    else if (phase === "off") open();
  }

  function centre(): Point {
    const g = geometry();
    return { x: g.cx, y: g.cy };
  }

  // ---- Frame update ----

  function updateTransition(now: number): boolean {
    k = transitionK(now);
    inkWeight = smoothstep(0, 1, k);
    if (transitionProgress(now) >= 1) {
      finishTransition(false);
      return false;
    }
    engine.target = k;
    engine.settle();
    return true;
  }

  function updateOpening(now: number): boolean {
    const elapsed = now - transitionT0;
    if (elapsed >= OPEN_SPIN_MS && !spinStarted) {
      spinStarted = true;
      spinBoost = SPIN_SPEED;
    }
    if (elapsed >= LABEL_START_MS && labelsShownAt === null) labelsShownAt = now;
    return updateTransition(now);
  }

  function updateClosing(now: number): boolean {
    return updateTransition(now);
  }

  function updatePresence() {
    if (phase === "off") {
      presence = 0;
      return;
    }
    const start = hooks.heroIndex + 0.02;
    const end = hooks.heroIndex + 0.3;
    presence = 1 - smoothstep(start, end, engine.progress);
  }

  function updateGlobe(now: number, dt: number) {
    const gl = globe;
    if (!gl) return;
    const reduced = engine.reducedMotion;
    const oldYaw = yaw;
    const oldPitch = pitch;
    const idle = now - lastInteraction > 10000;
    autoRotating =
      !reduced &&
      !held &&
      flight === null &&
      (phase === "closing" ||
        (!interacted && now - openedAt > EUROPE_REST_MS) ||
        (interacted && idle && active < 0));
    autoRamp = autoRotating ? autoRamp + (1 - autoRamp) * (1 - Math.exp(-dt * 0.8)) : 0;

    if (autoRotating) {
      yaw += dt * AUTO_SPEED * (phase === "closing" ? 1 : autoRamp);
      pitch += (IDLE_PITCH - pitch) * (1 - Math.exp(-dt * 0.5 * autoRamp));
      velocityYaw = 0;
      velocityPitch = 0;
    } else if (!held) {
      if (flight !== null) {
        if (easeToDot(flight, dt, 4)) flight = null;
      } else if (!reduced) {
        yaw += velocityYaw * dt;
        const desiredPitch = pitch + velocityPitch * dt;
        pitch = clamp(desiredPitch, -1.25, 1.25);
        if (pitch !== desiredPitch) velocityPitch = 0;
        const decay = Math.exp(-dt * 2);
        velocityYaw *= decay;
        velocityPitch *= decay;
        if (Math.hypot(velocityYaw, velocityPitch) < 0.0001) {
          velocityYaw = 0;
          velocityPitch = 0;
        }
      }
    }

    if (spinBoost > 0.001) {
      yaw += spinBoost * dt;
      spinBoost *= Math.exp(-dt * SPIN_DECAY);
      if (spinBoost < 0.001) spinBoost = 0;
    }

    angularSpeed = dt > 0 ? Math.hypot(yaw - oldYaw, pitch - oldPitch) / dt : 0;
    if (spinBoost > 0.5) setActive(-1);
    else if (autoRotating) setActive(-1);
    else if (pinned >= 0) setActive(pinned, 0);
    else if (!interacted || angularSpeed >= 2.5) setActive(-1);
    else setActive(focusedDot());

    if (!held && flight === null && !autoRotating && angularSpeed < 0.5 && active >= 0) {
      velocityYaw = 0;
      velocityPitch = 0;
      easeToDot(active, dt, 2.5);
    }

    const time = reduced ? 0 : now / 1000;
    const pulse = reduced ? 0 : (time * 0.6) % 1;
    gl.update(yaw, pitch, active, pulse, found, time);
    // The engine drew before this callback, so labels use the previous view.
    const shownYaw = drawnYaw;
    const shownPitch = drawnPitch;
    drawnYaw = yaw;
    drawnPitch = pitch;

    const g = geometry();
    const dimBlend = reduced ? 1 : 1 - Math.exp(-dt * LABEL_DIM_RATE);
    const closeFade = phase === "closing" ? 1 - clamp01((now - transitionT0) / CLOSE_LABEL_FADE_MS) : 1;
    for (let i = 0; i < dots.length; i++) {
      const p = gl.project(dots[i]!.lat, dots[i]!.lon, shownYaw, shownPitch);
      const target = labelTarget(i, p, g);
      const el = labels[i]!;
      const isActive = i === active;
      const wasActive = labelWasActive[i]!;
      el.classList.toggle("is-active", isActive);
      if (isActive !== wasActive) {
        const name = labelNames[i]!;
        name.classList.toggle("display", isActive);
        name.classList.toggle("text-xl", isActive);
        name.classList.toggle("whitespace-normal", isActive);
        name.classList.toggle("font-mono", !isActive);
        name.classList.toggle("text-[10px]", !isActive);
        name.classList.toggle("uppercase", !isActive);
        name.classList.toggle("tracking-[0.15em]", !isActive);
        name.classList.toggle("whitespace-nowrap", !isActive);
      }
      const dimTarget = active >= 0 && !isActive ? 0.45 : 1;
      const dim = labelDim[i]! + (dimTarget - labelDim[i]!) * dimBlend;
      labelDim[i] = dim;
      let opacity = smoothstep(0.12, 0.42, p.z) * (isActive ? 1 : 0.75 * dim);
      if (labelsShownAt === null) opacity = 0;
      else {
        const reveal = clamp01((now - labelsShownAt - i * LABEL_STEP_MS) / LABEL_FADE_MS);
        opacity *= reveal;
      }
      opacity *= presence * closeFade;
      const spring = moveLabel(i, target.x, target.y, dt, opacity, isActive, reduced);
      const metrics = labelMetrics[i]!;
      if (metrics.width === 0 || metrics.height === 0) {
        el.style.opacity = "0";
        lastLabelOpacity[i] = 0;
        continue;
      }
      const rect = labelRectangle(i, p, spring);
      labelRects[i] = rect;
      el.style.opacity = opacity.toFixed(3);
      lastLabelOpacity[i] = opacity;

      const tilt = reduced ? 0 : clamp(spring.vx * LABEL_TILT_FACTOR, -LABEL_MAX_TILT, LABEL_MAX_TILT);
      const box = labelBoxes[i]!;
      box.style.transformOrigin = `${(rect.anchorX - rect.left).toFixed(2)}px ${rect.height.toFixed(2)}px`;
      box.style.transform = `translate(${rect.left.toFixed(2)}px, ${rect.top.toFixed(2)}px) rotate(${tilt.toFixed(3)}deg)`;

      const dx = rect.anchorX - target.px;
      const dy = rect.anchorY - target.edgeY;
      const length = Math.hypot(dx, dy);
      const angle = Math.atan2(dy, dx);
      labelLines[i]!.style.transform = `translate(${target.px.toFixed(2)}px, ${target.edgeY.toFixed(2)}px) rotate(${angle.toFixed(5)}rad) scaleX(${length.toFixed(2)})`;
      labelPins[i]!.style.transform = `translate(${rect.anchorX.toFixed(2)}px, ${rect.anchorY.toFixed(2)}px) translate(-50%, -50%)`;
    }
  }

  function update(now: number, scrollTarget: number): boolean {
    if (destroyed) return false;
    const elapsed = Math.max(0, (now - lastFrame) / 1000);
    const dt = Math.min(0.05, elapsed);
    lastFrame = now;

    if (phase === "off") {
      presence = 0;
      inkWeight = 0;
      syncVisibility();
      return false;
    }

    // A scroll during a transition finishes it through hold() and the normal
    // home states. The engine's carry-over supplies the smooth movement.
    if ((phase === "opening" || phase === "closing") && Math.abs(scrollTarget - hooks.heroIndex) > 0.02) {
      finishTransition(true);
    }

    let ownsEngine = false;
    if (phase === "opening") ownsEngine = updateOpening(now);
    else if (phase === "closing") ownsEngine = updateClosing(now);

    updatePresence();
    clearLens();
    if (
      engine.progress <= hooks.heroIndex + 0.98 &&
      (presence > 0 || phase === "opening" || phase === "closing")
    ) {
      updateGlobe(now, dt);
    }
    syncVisibility();
    return ownsEngine || phase === "opening" || phase === "closing";
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    cancelPreparation();
    teardownActive();
    removeEventListener("pointerdown", onTrackDown, { capture: true });
    removeEventListener("pointermove", onTrackMove, { capture: true });
    removeEventListener("pointerup", onTrackUp);
    removeEventListener("pointercancel", onTrackCancel, { capture: true });
    removeEventListener("mousedown", onSecondDown);
    phase = "off";
    presence = 0;
    inkWeight = 0;
    layer.hidden = true;
    labelsLayer.hidden = true;
    grab.hidden = true;
    srList.hidden = true;
  }

  // Toggle tracking exists for the whole page life, including the first open.
  addEventListener("pointerdown", onTrackDown, { capture: true });
  addEventListener("pointermove", onTrackMove, { capture: true });
  addEventListener("pointerup", onTrackUp);
  addEventListener("pointercancel", onTrackCancel, { capture: true });
  addEventListener("mousedown", onSecondDown);
  syncButton();
  syncVisibility();

  return {
    get active() {
      return phase !== "off";
    },
    get transitioning() {
      return phase === "opening" || phase === "closing";
    },
    get presence() {
      return presence;
    },
    get inkWeight() {
      return inkWeight;
    },
    prepare,
    toggle,
    centre,
    update,
    destroy,
  };
}

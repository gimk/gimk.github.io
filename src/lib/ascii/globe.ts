/**
 * One big rotating ASCII Earth. Every site is a dot at a fixed seeded place.
 * The sphere stays under the engine's 0.28 ink threshold (muted ink), the dots
 * sit above it (accent ink), so the split needs no extra wiring.
 */
import type { ShapeBuffer } from "./types";
import type { Site } from "../sites";
import { landAt } from "./earth";

export interface GlobeDot {
  lat: number;
  lon: number;
} // radians
export interface Projected {
  x: number;
  y: number;
  z: number;
} // x right, y DOWN, in sphere radii; z > 0 faces the viewer

/** Sphere radius in buffer units (the buffer's half-size is 1). */
export const GLOBE_RADIUS = 0.92;

/** Buffer resolution. */
const N = 224;
const DEG = Math.PI / 180;

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Hermite ramp from 0 at `a` to 1 at `b`. */
function smooth(a: number, b: number, x: number): number {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
}

// Earth tones. Everything except the site dots stays at or below MAX_TONE.
const OCEAN_TONE = 0.012;
const LAND_TONE = 0.17;
const LAND_RELIEF_TONE = 0.1;
const ICE_TONE = 0.27;
const MAX_TONE = 0.27;
const LAND_EDGE_INNER = 0.3;
const LAND_EDGE_OUTER = 0.7;
const RIM_TONE = 0.1;
const RIM_INNER = 0.05;
const RIM_OUTER = 0.2;
const NORTH_ICE_LAT = 72 * DEG;
const SOUTH_ICE_LAT = -66 * DEG;
const GREENLAND_MIN_LAT = 62 * DEG;
const GREENLAND_MIN_LON = -57 * DEG;
const GREENLAND_MAX_LON = -20 * DEG;

// One fixed light from the upper left in screen space (y up).
const LIGHT_DIRECTION = { x: -0.45, y: 0.5, z: 0.74 };
const LIGHT_LENGTH = Math.hypot(LIGHT_DIRECTION.x, LIGHT_DIRECTION.y, LIGHT_DIRECTION.z);
const LIGHT = {
  x: LIGHT_DIRECTION.x / LIGHT_LENGTH,
  y: LIGHT_DIRECTION.y / LIGHT_LENGTH,
  z: LIGHT_DIRECTION.z / LIGHT_LENGTH,
};
const SHADE_BASE = 0.5;
const SHADE_RANGE = 0.5;

// Three fixed sine terms give the land a small, stable relief.
const RELIEF_X = { frequency: 7.1, phase: 1.3, amplitude: 0.2 };
const RELIEF_Y = { frequency: 6.3, phase: 2.1, amplitude: 0.15 };
const RELIEF_Z = { frequency: 5.7, phase: 0.6, amplitude: 0.15 };

const DOT_SALT = "atlas-v1";
const MIN_SITE_LAT = -50 * DEG;
const MAX_SITE_LAT = 60 * DEG;
const INITIAL_DOT_DISTANCE = 0.62;
const DOT_LAND_RADIUS = 2.5 * DEG;
const DOT_LAND_SAMPLES = 8;
const SOLID_LAND = 0.99;
const MAX_DOT_ATTEMPTS = 20000;
const DOT_RELAX_INTERVAL = 60;
const DOT_RELAX_FACTOR = 0.9;
// Used only if a random stream finds no solid land before the attempt cap.
const FALLBACK_DOT: GlobeDot = { lat: 52 * DEG, lon: 20 * DEG };

/** FNV-1a gives each name a stable seed. The salt tunes the whole fixed set. */
function nameHash(name: string): number {
  const input = `${DOT_SALT}:${name}`;
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** Small deterministic PRNG; each site uses its own stream. */
function mulberry32(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function angularDistance(a: GlobeDot, b: GlobeDot): number {
  const cosine =
    Math.sin(a.lat) * Math.sin(b.lat) +
    Math.cos(a.lat) * Math.cos(b.lat) * Math.cos(a.lon - b.lon);
  return Math.acos(Math.max(-1, Math.min(1, cosine)));
}

/** Move from a point by an angular distance and a compass bearing. */
function offsetDot(point: GlobeDot, bearing: number, distance: number): GlobeDot {
  const sinLat = Math.sin(point.lat);
  const cosLat = Math.cos(point.lat);
  const sinDistance = Math.sin(distance);
  const cosDistance = Math.cos(distance);
  const sinLat2 = Math.max(
    -1,
    Math.min(1, sinLat * cosDistance + cosLat * sinDistance * Math.cos(bearing)),
  );
  const lat = Math.asin(sinLat2);
  const lon =
    point.lon +
    Math.atan2(Math.sin(bearing) * sinDistance * cosLat, cosDistance - sinLat * sinLat2);
  return { lat, lon };
}

/** Solid land at the centre and at eight points 2.5 degrees around it. */
function isSolidLand(point: GlobeDot): boolean {
  if (landAt(point.lat, point.lon) < SOLID_LAND) return false;
  for (let i = 0; i < DOT_LAND_SAMPLES; i++) {
    const around = offsetDot(point, (i * 2 * Math.PI) / DOT_LAND_SAMPLES, DOT_LAND_RADIUS);
    if (landAt(around.lat, around.lon) < SOLID_LAND) return false;
  }
  return true;
}

/**
 * One fixed random place per site, in list order. A site seeded by its name
 * only avoids the dots before it, so appending a site moves none of them.
 * The attempt cap and best-candidate fallback make relaxation finite.
 */
export function siteDots(sites: Site[]): GlobeDot[] {
  const dots: GlobeDot[] = [];
  const minSinLat = Math.sin(MIN_SITE_LAT);
  const maxSinLat = Math.sin(MAX_SITE_LAT);
  for (const site of sites) {
    const random = mulberry32(nameHash(site.name));
    let minimumDistance = INITIAL_DOT_DISTANCE;
    let rejected = 0;
    let best: GlobeDot | undefined;
    let bestDistance = -Infinity;
    let placed = false;
    for (let attempt = 0; attempt < MAX_DOT_ATTEMPTS; attempt++) {
      const candidate = {
        lon: -Math.PI + random() * 2 * Math.PI,
        lat: Math.asin(minSinLat + random() * (maxSinLat - minSinLat)),
      };
      if (!isSolidLand(candidate)) continue;
      const clearance = dots.length
        ? Math.min(...dots.map((dot) => angularDistance(candidate, dot)))
        : Infinity;
      if (clearance > bestDistance) {
        best = candidate;
        bestDistance = clearance;
      }
      if (clearance >= minimumDistance) {
        dots.push(candidate);
        placed = true;
        break;
      }
      rejected++;
      if (rejected % DOT_RELAX_INTERVAL === 0) minimumDistance *= DOT_RELAX_FACTOR;
    }
    if (!placed) dots.push(best ?? FALLBACK_DOT);
  }
  return dots;
}

/** Fixed sum of three sines of the Earth-fixed 3D point, in the 0..1 range. */
function reliefAt(x: number, y: number, z: number): number {
  return clamp01(
    0.5 +
      RELIEF_X.amplitude * Math.sin(RELIEF_X.frequency * x + RELIEF_X.phase) +
      RELIEF_Y.amplitude * Math.sin(RELIEF_Y.frequency * y + RELIEF_Y.phase) +
      RELIEF_Z.amplitude * Math.sin(RELIEF_Z.frequency * z + RELIEF_Z.phase),
  );
}

/** Muted base tone of the Earth at a surface point (all inputs y up). */
function baseTone(
  x: number,
  y: number,
  z: number,
  lat: number,
  lon: number,
  nz: number,
  shade: number,
): number {
  const land = landAt(lat, lon);
  const ice =
    lat > NORTH_ICE_LAT ||
    lat < SOUTH_ICE_LAT ||
    (lat > GREENLAND_MIN_LAT && lon > GREENLAND_MIN_LON && lon < GREENLAND_MAX_LON);
  const landTone =
    (ice ? ICE_TONE : LAND_TONE + LAND_RELIEF_TONE * reliefAt(x, y, z)) * shade;
  let tone = OCEAN_TONE + (landTone - OCEAN_TONE) * smooth(LAND_EDGE_INNER, LAND_EDGE_OUTER, land);
  tone += RIM_TONE * (1 - smooth(RIM_INNER, RIM_OUTER, nz));
  return Math.min(MAX_TONE, tone);
}

export class Globe {
  readonly buffer: ShapeBuffer;
  private dots: GlobeDot[];
  // Screen normals (y up) and fixed screen-space shade per buffer pixel.
  private nx: Float32Array;
  private ny: Float32Array;
  private nz: Float32Array;
  private shade: Float32Array;
  private inside: Uint8Array;

  constructor(dots: GlobeDot[]) {
    this.dots = dots;
    this.buffer = { size: N, tone: new Float32Array(N * N) };
    this.nx = new Float32Array(N * N);
    this.ny = new Float32Array(N * N);
    this.nz = new Float32Array(N * N);
    this.shade = new Float32Array(N * N);
    this.inside = new Uint8Array(N * N);
    for (let j = 0; j < N; j++) {
      const v = ((j + 0.5) / N) * 2 - 1; // buffer y is DOWN
      for (let i = 0; i < N; i++) {
        const u = ((i + 0.5) / N) * 2 - 1;
        const k = j * N + i;
        if (u * u + v * v > GLOBE_RADIUS * GLOBE_RADIUS) continue;
        const nx = u / GLOBE_RADIUS;
        const ny = -v / GLOBE_RADIUS; // normal y UP
        const nz = Math.sqrt(1 - nx * nx - ny * ny);
        this.nx[k] = nx;
        this.ny[k] = ny;
        this.nz[k] = nz;
        this.inside[k] = 1;
        const diff = clamp01(nx * LIGHT.x + ny * LIGHT.y + nz * LIGHT.z);
        this.shade[k] = SHADE_BASE + SHADE_RANGE * diff;
      }
    }
  }

  /** Where the point (lat, lon) lands on screen for this view. */
  project(lat: number, lon: number, yaw: number, pitch: number): Projected {
    const cl = Math.cos(lat);
    const x = cl * Math.sin(lon);
    const y = Math.sin(lat);
    const z = cl * Math.cos(lon);
    const cy = Math.cos(yaw);
    const sy = Math.sin(yaw);
    const x1 = x * cy + z * sy;
    const z1 = -x * sy + z * cy;
    const cp = Math.cos(pitch);
    const sp = Math.sin(pitch);
    const y2 = y * cp - z1 * sp;
    const z2 = y * sp + z1 * cp;
    return { x: x1, y: -y2, z: z2 };
  }

  /** Rewrite the tone buffer in place for this view. `active` is a dot index or -1. */
  update(yaw: number, pitch: number, active: number, pulse: number, found: boolean[], time: number): void {
    const tone = this.buffer.tone;
    const cy = Math.cos(yaw);
    const sy = Math.sin(yaw);
    const cp = Math.cos(pitch);
    const sp = Math.sin(pitch);

    // Base Earth: inverse-transform each screen normal back to (lat, lon).
    for (let k = 0; k < N * N; k++) {
      if (!this.inside[k]) continue;
      const sx = this.nx[k];
      const syUp = this.ny[k];
      const sz = this.nz[k];
      // Untilt, then unyaw (the exact inverse of `project`).
      const y1 = syUp * cp + sz * sp;
      const z1 = -syUp * sp + sz * cp;
      const x = sx * cy - z1 * sy;
      const z = sx * sy + z1 * cy;
      const lat = Math.asin(y1 < -1 ? -1 : y1 > 1 ? 1 : y1);
      const lon = Math.atan2(x, z);
      tone[k] = baseTone(x, y1, z, lat, lon, sz, this.shade[k]);
    }

    // Dots, each inside its own bounding box, never over the whole buffer.
    for (let d = 0; d < this.dots.length; d++) {
      const p = this.project(this.dots[d].lat, this.dots[d].lon, yaw, pitch);
      if (p.z <= 0) continue;
      const isActive = d === active;
      const r = isActive ? 0.075 : found[d] ? 0.05 : 0.042;
      const dotTone =
        isActive || found[d] || time === 0
          ? 1
          : 0.65 + 0.35 * (0.5 + 0.5 * Math.sin(time * 3 + d * 1.7));
      const ringR = 0.09 + 0.22 * pulse;
      const reach = isActive ? ringR + 0.019 : r + 0.012;
      // Bounding box in buffer pixels.
      const bx = (p.x * GLOBE_RADIUS + 1) * 0.5 * N;
      const by = (p.y * GLOBE_RADIUS + 1) * 0.5 * N;
      const rp = Math.sin(reach > Math.PI / 2 ? Math.PI / 2 : reach) * GLOBE_RADIUS * 0.5 * N + 1.5;
      const i0 = Math.max(0, Math.floor(bx - rp));
      const i1 = Math.min(N - 1, Math.ceil(bx + rp));
      const j0 = Math.max(0, Math.floor(by - rp));
      const j1 = Math.min(N - 1, Math.ceil(by + rp));
      // Rotated dot position, y up (`project` returns y down).
      const dx = p.x;
      const dy = -p.y;
      const dz = p.z;
      for (let j = j0; j <= j1; j++) {
        for (let i = i0; i <= i1; i++) {
          const k = j * N + i;
          if (!this.inside[k]) continue;
          const dot = this.nx[k] * dx + this.ny[k] * dy + this.nz[k] * dz;
          if (dot <= 0) continue;
          const ang = Math.acos(dot > 1 ? 1 : dot);
          let t = 0;
          if (ang < r + 0.012) t = dotTone * (1 - smooth(r - 0.012, r + 0.012, ang));
          if (isActive) {
            // Expanding ring around the active dot.
            const dr = Math.abs(ang - ringR);
            if (dr < 0.019) t = Math.max(t, (1 - pulse) * (1 - smooth(0.011, 0.019, dr)));
          }
          if (t > tone[k]) tone[k] = t;
        }
      }
    }
  }
}

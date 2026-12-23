import React, { useCallback, useEffect, useId, useRef, useState } from "react";
import * as Haptics from "expo-haptics";
import Svg, { Path, Defs, LinearGradient as SvgGradient, Stop } from "react-native-svg";
import Animated, {
  Easing,
  useAnimatedProps,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";
import { useSeason } from "@/components/SeasonalFx";

/**
 * Snow that settles on things during the snow season (22 Dec – 2 Jan).
 *
 *  useSnowPile()  one pile's state: builds up slowly, `knock()` drops it and it builds again
 *  <CardSnow>     snow that hugs a rounded card's top edge, down into both corners,
 *                 overlapping the edge (no gap) with a few small drips over the face
 *  <IconSnow>     snow resting on an icon's real top outline (see snowContours.ts):
 *                 thick on flat tops, none on steep sides
 *  <SnowChunks>   the bits that tumble off when knocked
 *
 * All shapes are SVG paths rebuilt on the UI thread as the pile grows.
 */

const AnimatedPath = Animated.createAnimatedComponent(Path);

// Snow should gather the way real snow does: nothing for a while after it
// starts falling, then a thin dusting that thickens steadily over ~2 minutes.
const BUILD_MS = 110000; // empty → full
const FIRST_SETTLE = 6000; // after the app opens, let it fall before anything sticks
const REBUILD_AFTER = 5000; // after brushing it off
const DROP_MS = 1100;

/* ── state ────────────────────────────────────────────────────────────── */

export type SnowPile = {
  on: boolean;
  fill: SharedValue<number>;
  drop: SharedValue<number>;
  dropAmt: SharedValue<number>;
  knock: () => void;
};

/* Performance: the pile grows in tiny steps once a second instead of a
   per-frame animation, so the SVG paths are rebuilt ~1×/s, not 60×/s. Each
   step adds well under a pixel, so it still reads as a smooth, slow build. */
const STEP_MS = 1000;
const STEP = STEP_MS / BUILD_MS;

export function useSnowPile(startDelay = 0): SnowPile {
  const { snow } = useSeason();
  const reduced = useReducedMotion();
  const on = snow && !reduced;
  const fill = useSharedValue(0);
  const drop = useSharedValue(0);
  const dropAmt = useSharedValue(0);
  const last = useRef(0);
  const resumeAt = useRef(0);

  useEffect(() => {
    if (!on) return;
    fill.set(0);
    resumeAt.current = Date.now() + FIRST_SETTLE + startDelay;
    const id = setInterval(() => {
      if (Date.now() < resumeAt.current) return;
      const v = fill.get();
      if (v < 1) fill.set(Math.min(1, v + STEP));
    }, STEP_MS);
    return () => clearInterval(id);
  }, [on, startDelay, fill]);

  const knock = useCallback(() => {
    const now = Date.now();
    if (!on || now - last.current < 450 || fill.get() < 0.12) return;
    last.current = now;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    dropAmt.set(fill.get());
    // clear it, rest, then gather again from empty over the full build time
    resumeAt.current = now + REBUILD_AFTER;
    fill.set(withTiming(0, { duration: 140 }));
    drop.set(0);
    drop.set(withTiming(1, { duration: DROP_MS, easing: Easing.linear }));
  }, [on, fill, drop, dropAmt]);

  return { on, fill, drop, dropAmt, knock };
}

/* ── path helpers (UI thread) ─────────────────────────────────────────── */

/** Smooth closed shape: `upper` left→right, then `lower` right→left. */
function shape(ux: number[], uy: number[], lx: number[], ly: number[]): string {
  "worklet";
  const n = ux.length;
  if (n < 2) return "";
  let d = `M${ux[0].toFixed(2)} ${uy[0].toFixed(2)}`;
  for (let i = 1; i < n - 1; i++) {
    d += `Q${ux[i].toFixed(2)} ${uy[i].toFixed(2)} ${((ux[i] + ux[i + 1]) / 2).toFixed(2)} ${((uy[i] + uy[i + 1]) / 2).toFixed(2)}`;
  }
  d += `L${ux[n - 1].toFixed(2)} ${uy[n - 1].toFixed(2)}L${lx[n - 1].toFixed(2)} ${ly[n - 1].toFixed(2)}`;
  for (let i = n - 2; i > 0; i--) {
    d += `Q${lx[i].toFixed(2)} ${ly[i].toFixed(2)} ${((lx[i] + lx[i - 1]) / 2).toFixed(2)} ${((ly[i] + ly[i - 1]) / 2).toFixed(2)}`;
  }
  return d + `L${lx[0].toFixed(2)} ${ly[0].toFixed(2)}Z`;
}

/** Smooth open line through points. */
function line(x: number[], y: number[]): string {
  "worklet";
  const n = x.length;
  if (n < 2) return "";
  let d = `M${x[0].toFixed(2)} ${y[0].toFixed(2)}`;
  for (let i = 1; i < n - 1; i++) {
    d += `Q${x[i].toFixed(2)} ${y[i].toFixed(2)} ${((x[i] + x[i + 1]) / 2).toFixed(2)} ${((y[i] + y[i + 1]) / 2).toFixed(2)}`;
  }
  return d + `L${x[n - 1].toFixed(2)} ${y[n - 1].toFixed(2)}`;
}

const gauss = (x: number, c: number, w: number) => Math.exp(-((x - c) * (x - c)) / (2 * w * w));

function SnowGradient({ id }: { id: string }) {
  return (
    <Defs>
      <SvgGradient id={id} x1="0" y1="0" x2="0" y2="1">
        <Stop offset="0" stopColor="#FFFFFF" />
        <Stop offset="0.55" stopColor="#F4F8FE" />
        <Stop offset="1" stopColor="#CBDAEE" />
      </SvgGradient>
    </Defs>
  );
}

const useSvgId = (p: string) => p + useId().replace(/[^a-zA-Z0-9]/g, "");

/* ── snow on a rounded card ───────────────────────────────────────────── */

const CARD_PILE = 9; // deepest point, px
const HEAD = CARD_PILE + 6; // room above the card's top edge inside the svg

type CardGeo = { x: number[]; y: number[]; nx: number[]; ny: number[]; t: number[]; drip: number[] };

/** Samples along the card's top outline: left corner arc → top edge → right corner arc. */
function cardGeometry(w: number, r: number): CardGeo {
  const g: CardGeo = { x: [], y: [], nx: [], ny: [], t: [], drip: [] };
  const push = (x: number, y: number, nx: number, ny: number) => {
    g.x.push(x);
    g.y.push(y);
    g.nx.push(nx);
    g.ny.push(ny);
  };
  const arc = (cx: number, from: number, to: number, steps: number) => {
    for (let i = 0; i <= steps; i++) {
      const a = ((from + ((to - from) * i) / steps) * Math.PI) / 180;
      push(cx + r * Math.cos(a), HEAD + r + r * Math.sin(a), Math.cos(a), Math.sin(a));
    }
  };
  arc(r, 196, 268, 9);
  const flat = Math.max(6, Math.round((w - 2 * r) / 5));
  for (let i = 1; i < flat; i++) push(r + ((w - 2 * r) * i) / flat, HEAD, 0, -1);
  arc(w - r, 272, 344, 9);

  // depth: snow stays on what faces up, so it thins as the corner turns down;
  // a slow wave + a couple of lumps keep it from looking machine-made
  const ph1 = Math.random() * 6;
  const ph2 = Math.random() * 6;
  const lumps = [0.25 + Math.random() * 0.15, 0.55 + Math.random() * 0.2].map((c) => ({ c: c * w, a: 1.5 + Math.random() * 2 }));
  const drips = Array.from({ length: 2 + Math.round(Math.random() * 2) }, () => ({
    c: r + Math.random() * (w - 2 * r),
    a: 2 + Math.random() * 3,
    s: 1.6 + Math.random() * 1.4,
  }));
  for (let i = 0; i < g.x.length; i++) {
    const up = Math.max(0, -g.ny[i]);
    const wave = 0.5 + 0.5 * (Math.sin(g.x[i] * 0.19 + ph1) * 0.6 + Math.sin(g.x[i] * 0.065 + ph2) * 0.4);
    const lump = lumps.reduce((s, l) => s + l.a * gauss(g.x[i], l.c, 6), 0);
    g.t.push((CARD_PILE * (0.7 + 0.3 * wave) + lump) * Math.pow(up, 2.4));
    g.drip.push(g.ny[i] === -1 ? drips.reduce((s, d) => s + d.a * gauss(g.x[i], d.c, d.s), 0) : 0);
  }
  return g;
}

/**
 * Render inside the card's pressable, AFTER the card body and BEFORE the icon,
 * so the snow sits over the card's edge but behind the icon. `width` is the card's.
 */
export function CardSnow({ pile, width, radius = 20 }: { pile: SnowPile; width: number; radius?: number }) {
  const gid = useSvgId("cs");
  const [geo, setGeo] = useState<{ w: number; g: CardGeo } | null>(null);
  useEffect(() => {
    if (!pile.on || !width || geo?.w === width) return;
    // random shape per card, made once per width (outside render)
    const id = setTimeout(() => setGeo({ w: width, g: cardGeometry(width, radius) }), 0);
    return () => clearTimeout(id);
  }, [pile.on, width, radius, geo?.w]);

  const g = geo?.g;
  const { fill } = pile;
  const body = useAnimatedProps(() => {
    if (!g) return { d: "" };
    const f = fill.get();
    const ux: number[] = [], uy: number[] = [], lx: number[] = [], ly: number[] = [];
    for (let i = 0; i < g.x.length; i++) {
      const t = g.t[i] * f;
      ux.push(g.x[i] + g.nx[i] * t);
      uy.push(g.y[i] + g.ny[i] * t);
      // the underside tucks 1.5px over the edge (no gap) and hangs drips on the face
      const tuck = Math.min(1.5, t) + g.drip[i] * f;
      lx.push(g.x[i] - g.nx[i] * tuck);
      ly.push(g.y[i] - g.ny[i] * tuck);
    }
    return { d: shape(ux, uy, lx, ly) };
  });
  const rim = useAnimatedProps(() => {
    if (!g) return { d: "", strokeOpacity: 0 };
    const f = fill.get();
    const x: number[] = [], y: number[] = [];
    for (let i = 0; i < g.x.length; i++) {
      const t = g.t[i] * f;
      x.push(g.x[i] + g.nx[i] * t);
      y.push(g.y[i] + g.ny[i] * t + 0.6);
    }
    return { d: line(x, y), strokeOpacity: Math.min(0.95, f * 2) };
  });
  const contact = useAnimatedProps(() => {
    if (!g) return { d: "", strokeOpacity: 0 };
    const f = fill.get();
    const x: number[] = [], y: number[] = [];
    for (let i = 0; i < g.x.length; i++) {
      const tuck = Math.min(1.5, g.t[i] * f) + g.drip[i] * f + 0.9;
      x.push(g.x[i] - g.nx[i] * tuck);
      y.push(g.y[i] - g.ny[i] * tuck);
    }
    return { d: line(x, y), strokeOpacity: Math.min(0.4, f) };
  });
  const fade = useAnimatedStyle(() => ({ opacity: Math.min(1, fill.get() * 3.5) }));

  if (!pile.on || !g) return null;
  return (
    <Animated.View pointerEvents="none" style={[{ position: "absolute", left: 0, top: -HEAD, width, height: HEAD + radius + 8 }, fade]}>
      <Svg width={width} height={HEAD + radius + 8}>
        <SnowGradient id={gid} />
        {/* soft blue shadow where the snow presses on the card */}
        <AnimatedPath animatedProps={contact} fill="none" stroke="#5B7FB8" strokeWidth={1.6} strokeLinecap="round" />
        <AnimatedPath animatedProps={body} fill={`url(#${gid})`} />
        {/* bright crust catching the light */}
        <AnimatedPath animatedProps={rim} fill="none" stroke="#FFFFFF" strokeWidth={1.1} strokeLinecap="round" />
      </Svg>
    </Animated.View>
  );
}

/* ── snow on an icon ──────────────────────────────────────────────────── */

const ICON_PILE = 6;

type IconGeo = { x: number[]; y: number[]; t: number[] }[];

function iconGeometry(tops: (number | null)[], size: number): IconGeo {
  const n = tops.length;
  const dx = size / (n - 1);
  // median of 3 to iron out single-column spikes
  const y = tops.map((v, i) => {
    if (v == null) return null;
    const near = [tops[i - 1], v, tops[i + 1]].filter((k): k is number => k != null).sort((a, b) => a - b);
    return near[Math.floor(near.length / 2)] * size;
  });
  const runs: IconGeo = [];
  let cur: { x: number[]; y: number[]; t: number[] } | null = null;
  for (let i = 0; i < n; i++) {
    const yi = y[i];
    const a = y[i - 1] ?? yi;
    const b = y[i + 1] ?? yi;
    if (yi == null || a == null || b == null) {
      if (cur && cur.x.length > 2) runs.push(cur);
      cur = null;
      continue;
    }
    // look a little wider too, so a sharp peak (cap corner, ticket tip) only
    // holds a small rounded blob instead of a white spike
    const a2 = y[i - 2] ?? a;
    const b2 = y[i + 2] ?? b;
    const slope = Math.max(Math.abs(b - a) / (2 * dx), (Math.abs(yi - a2) + Math.abs(b2 - yi)) / (4 * dx));
    const flat = Math.pow(Math.max(0, 1 - slope / 0.7), 1.4);
    if (!cur) cur = { x: [], y: [], t: [] };
    cur.x.push(i * dx);
    cur.y.push(yi);
    cur.t.push(ICON_PILE * flat * (0.75 + Math.random() * 0.25));
  }
  if (cur && cur.x.length > 2) runs.push(cur);
  // taper both ends of each run so caps round off instead of ending square
  runs.forEach((r) => {
    const m = r.t.length;
    r.t = r.t.map((t, i) => t * Math.min(1, (i + 0.5) / 2.5, (m - i - 0.5) / 2.5));
  });
  return runs;
}

/** Render inside the icon's box (same size as the icon), after the icon image. */
export function IconSnow({ pile, tops, size }: { pile: SnowPile; tops?: (number | null)[]; size: number }) {
  const gid = useSvgId("is");
  const [geo, setGeo] = useState<IconGeo | null>(null);
  useEffect(() => {
    if (!pile.on || !tops || geo) return;
    const id = setTimeout(() => setGeo(iconGeometry(tops, size)), 0);
    return () => clearTimeout(id);
  }, [pile.on, tops, size, geo]);

  const { fill } = pile;
  const body = useAnimatedProps(() => {
    if (!geo) return { d: "" };
    const f = fill.get();
    let d = "";
    for (let k = 0; k < geo.length; k++) {
      const r = geo[k];
      const ux: number[] = [], uy: number[] = [], lx: number[] = [], ly: number[] = [];
      for (let i = 0; i < r.x.length; i++) {
        const t = r.t[i] * f;
        ux.push(r.x[i]);
        uy.push(r.y[i] - t);
        lx.push(r.x[i]);
        ly.push(r.y[i] + Math.min(1.3, t));
      }
      d += shape(ux, uy, lx, ly);
    }
    return { d };
  });
  const fade = useAnimatedStyle(() => ({ opacity: Math.min(1, fill.get() * 3.5) }));

  if (!pile.on || !geo) return null;
  return (
    <Animated.View pointerEvents="none" style={[{ position: "absolute", left: 0, top: 0, width: size, height: size }, fade]}>
      <Svg width={size} height={size}>
        <SnowGradient id={gid} />
        <AnimatedPath animatedProps={body} fill={`url(#${gid})`} />
      </Svg>
    </Animated.View>
  );
}

/* ── the bits that fall ───────────────────────────────────────────────── */

type Chunk = { x: number; y: number; size: number; drift: number; fall: number; ms: number; spin: number };

const makeChunks = (origins: { x: number; y: number; spread: number; count: number }[]): Chunk[] =>
  origins.flatMap((o) =>
    Array.from({ length: o.count }, () => ({
      x: o.x + (Math.random() - 0.5) * o.spread,
      y: o.y,
      size: 2.5 + Math.random() * 4.5,
      drift: (Math.random() - 0.5) * 36,
      fall: 60 + Math.random() * 80,
      ms: 600 + Math.random() * 480,
      spin: (Math.random() - 0.5) * 260,
    })),
  );

/** Render last inside the card's pressable; origins are relative to the card's top-left. */
export function SnowChunks({ pile, origins }: { pile: SnowPile; origins: { x: number; y: number; spread: number; count: number }[] }) {
  const [chunks, setChunks] = useState<Chunk[] | null>(null);
  const key = origins.map((o) => `${o.x}:${o.y}:${o.spread}`).join("|");
  const [madeFor, setMadeFor] = useState("");
  useEffect(() => {
    if (!pile.on || madeFor === key) return;
    const id = setTimeout(() => {
      setChunks(makeChunks(origins));
      setMadeFor(key);
    }, 0);
    return () => clearTimeout(id);
  }, [pile.on, key, madeFor, origins]);
  if (!pile.on || !chunks) return null;
  return (
    <>
      {chunks.map((c, i) => (
        <FallingChunk key={i} c={c} drop={pile.drop} amt={pile.dropAmt} />
      ))}
    </>
  );
}

function FallingChunk({ c, drop, amt }: { c: Chunk; drop: SharedValue<number>; amt: SharedValue<number> }) {
  const style = useAnimatedStyle(() => {
    const d = drop.get();
    const t = Math.min(1, (d * DROP_MS) / c.ms);
    const live = d > 0 && t < 1;
    return {
      opacity: live ? Math.min(1, amt.get() * 1.6) * (1 - t * t) : 0,
      transform: [
        { translateX: c.drift * t },
        { translateY: t * t * c.fall },
        { rotate: `${c.spin * t}deg` },
        { scale: (0.6 + amt.get() * 0.6) * (1 - t * 0.35) },
      ],
    };
  });
  return (
    <Animated.View
      pointerEvents="none"
      style={[
        {
          position: "absolute",
          left: c.x - c.size / 2,
          top: c.y - c.size / 2,
          width: c.size,
          height: c.size * 0.85,
          borderRadius: c.size,
          backgroundColor: "#F7FAFF",
        },
        style,
      ]}
    />
  );
}

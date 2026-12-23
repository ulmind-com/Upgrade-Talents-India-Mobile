import React, { useEffect, useState } from "react";
import { View, useWindowDimensions } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import Animated, {
  Easing,
  cancelAnimation,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";
import { Txt } from "@/components/ui";

/**
 * New Year fireworks for the home screen's festive slot (between search and
 * Explore), shown 31 Dec – 2 Jan every year. Rockets climb on a glowing trail,
 * burst into two rings of sparks that droop and fade, then glitter.
 * Drawn with Reanimated on the UI thread, no assets. Kept light: 5 rockets,
 * ~20 sparks each, no shadows, and a rocket's sparks only update while that
 * rocket is in the air (its clock rests between launches).
 * The year is worked out from the phone's date, so it rolls over by itself.
 */

/** 31 Dec through 2 Jan on the phone's clock, every year. */
export function isNewYearDay(now: Date = new Date()) {
  const m = now.getMonth() + 1;
  const d = now.getDate();
  return (m === 12 && d === 31) || (m === 1 && d <= 2);
}

/** The year being welcomed: next year on 31 Dec, this year on 1 Jan. */
const newYear = (now: Date = new Date()) => (now.getMonth() === 11 ? now.getFullYear() + 1 : now.getFullYear());

const HEIGHT = 104;
const PALETTE = ["#FFD166", "#FF5C8A", "#5CE1E6", "#B794F6", "#7CFFB2", "#FF9F43", "#FFFFFF"];
const RISE = 0.3; // share of each cycle spent climbing

type Rocket = { x: number; apex: number; r: number; c1: string; c2: string; delay: number; cycle: number; gap: number; sparks: number };

const makeRockets = (): Rocket[] =>
  [0.1, 0.28, 0.5, 0.72, 0.9].map((x, i) => {
    const c1 = PALETTE[Math.floor(Math.random() * (PALETTE.length - 1))];
    return {
      x: x + (Math.random() - 0.5) * 0.05,
      apex: 14 + Math.random() * 22,
      r: 24 + Math.random() * 12,
      c1,
      c2: PALETTE[(PALETTE.indexOf(c1) + 3) % PALETTE.length],
      delay: i * 600 + Math.random() * 300,
      cycle: 2300 + Math.random() * 500,
      gap: 500 + Math.random() * 1400,
      sparks: 12 + Math.round(Math.random() * 2),
    };
  });

export function NewYearFireworks() {
  const { width } = useWindowDimensions();
  const reduced = useReducedMotion();
  const w = Math.min(width - 32, 520);
  const [rockets] = useState(makeRockets);
  const year = newYear();

  return (
    <View pointerEvents="none" style={{ height: HEIGHT, alignItems: "center", marginTop: -4, marginBottom: -14 }}>
      <View style={{ width: w, height: HEIGHT }}>
        {!reduced && rockets.map((r, i) => <RocketBurst key={i} r={r} w={w} />)}
        <View style={{ position: "absolute", left: 0, right: 0, bottom: 2, alignItems: "center" }}>
          <Txt size={11} font="sansBold" tracking={3} uppercase style={{ color: "rgba(255,255,255,0.75)" }}>
            Happy New Year
          </Txt>
          <Txt
            size={30}
            font="display"
            tracking={1}
            style={{ color: "#FFD166", textShadowColor: "rgba(255,180,60,0.65)", textShadowRadius: 14, textShadowOffset: { width: 0, height: 0 }, marginTop: -2 }}
          >
            {year}
          </Txt>
        </View>
      </View>
    </View>
  );
}

function RocketBurst({ r, w }: { r: Rocket; w: number }) {
  const p = useSharedValue(0);
  useEffect(() => {
    p.set(
      withDelay(
        r.delay,
        withRepeat(
          withSequence(
            withTiming(1, { duration: r.cycle, easing: Easing.linear }),
            withTiming(0, { duration: 0 }),
            withDelay(r.gap, withTiming(0, { duration: 0 })),
          ),
          -1,
          false,
        ),
      ),
    );
    return () => cancelAnimation(p);
  }, [r, p]);

  const x = r.x * w;
  const ground = HEIGHT - 6;

  const head = useAnimatedStyle(() => {
    const v = p.get();
    if (v <= 0 || v >= RISE) return { opacity: 0 };
    const k = v / RISE;
    const eased = 1 - (1 - k) * (1 - k); // slows near the top
    return { opacity: 1, transform: [{ translateY: ground - (ground - r.apex) * eased }] };
  });

  const flash = useAnimatedStyle(() => {
    const q = (p.get() - RISE) / (1 - RISE);
    const on = q > 0 && q < 0.22;
    return { opacity: on ? (0.22 - q) * 3.2 : 0, transform: [{ scale: 0.3 + Math.max(0, q) * 5 }] };
  });

  return (
    <View style={{ position: "absolute", left: x, top: 0 }}>
      {/* the climbing rocket: a bright head on a fading trail */}
      <Animated.View style={[{ position: "absolute", left: -1.5, top: 0, alignItems: "center" }, head]}>
        <View style={{ width: 3, height: 3, borderRadius: 2, backgroundColor: "#FFF6D6" }} />
        <LinearGradient colors={[r.c1 + "CC", r.c1 + "00"]} style={{ width: 2, height: 20, borderRadius: 1 }} />
      </Animated.View>

      <View style={{ position: "absolute", left: 0, top: r.apex }}>
        <Animated.View style={[{ position: "absolute", left: -14, top: -14, width: 28, height: 28, borderRadius: 14, backgroundColor: r.c1 }, flash]} />
        {Array.from({ length: r.sparks }, (_, i) => {
          const a = (i / r.sparks) * Math.PI * 2 + (i % 2 ? 0.12 : 0);
          return <Spark key={`o${i}`} p={p} angle={a} dist={r.r} color={i % 4 === 0 ? r.c2 : r.c1} size={1} />;
        })}
        {Array.from({ length: Math.round(r.sparks * 0.5) }, (_, i) => {
          const a = (i / Math.round(r.sparks * 0.5)) * Math.PI * 2 + 0.3;
          return <Spark key={`i${i}`} p={p} angle={a} dist={r.r * 0.5} color={r.c2} size={0.8} glitter />;
        })}
      </View>
    </View>
  );
}

function Spark({ p, angle, dist, color, size, glitter }: { p: SharedValue<number>; angle: number; dist: number; color: string; size: number; glitter?: boolean }) {
  const dx = Math.cos(angle) * dist;
  const dy = Math.sin(angle) * dist;
  const style = useAnimatedStyle(() => {
    const q = (p.get() - RISE) / (1 - RISE);
    if (q <= 0 || q >= 1) return { opacity: 0 };
    const out = 1 - (1 - q) * (1 - q) * (1 - q); // fast burst, slow drift
    let o = q < 0.55 ? 1 : (1 - q) / 0.45;
    if (glitter && q > 0.45) o *= 0.5 + 0.5 * Math.sin(q * 60); // twinkle as it fades
    return {
      opacity: o,
      transform: [
        { translateX: dx * out },
        { translateY: dy * out + q * q * 16 }, // gravity
        { rotate: `${angle}rad` },
        { scaleX: 1 + (1 - q) * 2.2 }, // streaks early, dots late
      ],
    };
  });
  const s = 3.4 * size;
  return (
    <Animated.View
      style={[
        { position: "absolute", left: -s, top: -s / 3, width: s * 2, height: (s * 2) / 3, borderRadius: s, backgroundColor: color },
        style,
      ]}
    />
  );
}

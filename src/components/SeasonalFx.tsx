import React, { useEffect, useState } from "react";
import { View, StyleSheet, useWindowDimensions, AppState } from "react-native";
import { useSegments } from "expo-router";
import Animated, {
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withTiming,
  cancelAnimation,
  type SharedValue,
} from "react-native-reanimated";

/**
 * Seasonal layer drawn over the whole app, never catching a touch:
 * snowfall every year from 22 Dec through 2 Jan. (New Year fireworks live in
 * the home festive strip — see NewYearFireworks.)
 * Runs on the UI thread (Reanimated), stays off in staff/admin mode and when
 * the system asks for reduced motion. The date is re-checked when the app
 * comes back to the foreground, so it switches on/off across midnight.
 */

type Season = { snow: boolean; fireworks: boolean };

// Dev only: `EXPO_PUBLIC_FORCE_FX=1 npx expo start` shows snow + fireworks any day.
const FORCE_FX = __DEV__ && process.env.EXPO_PUBLIC_FORCE_FX === "1";

function seasonFor(d: Date): Season {
  if (FORCE_FX) return { snow: true, fireworks: true };
  const m = d.getMonth() + 1;
  const day = d.getDate();
  return {
    snow: (m === 12 && day >= 22) || (m === 1 && day <= 2),
    fireworks: (m === 12 && day === 31) || (m === 1 && day <= 2),
  };
}

export function useSeason() {
  const [season, setSeason] = useState<Season>(() => seasonFor(new Date()));
  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) => {
      if (s === "active") setSeason(seasonFor(new Date()));
    });
    return () => sub.remove();
  }, []);
  return season;
}

export function SeasonalFx() {
  const season = useSeason();
  const reduced = useReducedMotion();
  const segments = useSegments();
  if (reduced || segments[0] === "(admin)" || (!season.snow && !season.fireworks)) return null;
  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, { zIndex: 50, elevation: 50 }]}>
      {season.snow ? <Snow /> : null}
    </View>
  );
}

/* ── Snow ─────────────────────────────────────────────────────────────── */
/* Performance: ONE looping clock drives every flake (each flake derives its
   own fall + sway from it), no shadows, transforms only. */

const FLAKES = 22;
const LOOP_MS = 60000; // the shared clock's period

type Flake = { x: number; size: number; opacity: number; laps: number; offset: number; sway: number; swayLaps: number; phase: number };

const makeFlakes = (): Flake[] =>
  Array.from({ length: FLAKES }, () => {
    const size = 2.5 + Math.random() * 4;
    const fallMs = 9000 + Math.random() * 7000 - size * 400; // bigger = closer = faster
    return {
      x: Math.random(),
      size,
      opacity: 0.35 + (size / 6.5) * 0.5,
      laps: Math.max(1, Math.round(LOOP_MS / fallMs)), // whole laps per clock loop → seamless wrap
      offset: Math.random(),
      sway: 8 + Math.random() * 14,
      swayLaps: Math.round(LOOP_MS / (2400 + Math.random() * 2000)),
      phase: Math.random() * Math.PI * 2,
    };
  });

function Snow() {
  const { width, height } = useWindowDimensions();
  const [flakes] = useState(makeFlakes);
  const clock = useSharedValue(0);
  useEffect(() => {
    clock.set(withRepeat(withTiming(1, { duration: LOOP_MS, easing: Easing.linear }), -1, false));
    return () => cancelAnimation(clock);
  }, [clock]);
  return (
    <>
      {flakes.map((f, i) => (
        <SnowFlake key={i} f={f} width={width} height={height} clock={clock} />
      ))}
    </>
  );
}

function SnowFlake({ f, width, height, clock }: { f: Flake; width: number; height: number; clock: SharedValue<number> }) {
  const style = useAnimatedStyle(() => {
    const c = clock.get();
    const y = (c * f.laps + f.offset) % 1;
    return {
      transform: [
        { translateX: Math.sin(c * f.swayLaps * Math.PI * 2 + f.phase) * f.sway },
        { translateY: -20 + y * (height + 40) },
      ],
    };
  });
  return (
    <Animated.View
      style={[
        { position: "absolute", top: 0, left: f.x * width, width: f.size, height: f.size, borderRadius: f.size, backgroundColor: "#fff", opacity: f.opacity },
        style,
      ]}
    />
  );
}

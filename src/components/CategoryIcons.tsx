import React, { useCallback, useEffect, useRef, useState } from "react";
import { View, Pressable, StyleSheet } from "react-native";
import { Image } from "expo-image";
import { LinearGradient } from "expo-linear-gradient";
import * as Haptics from "expo-haptics";
import { Txt } from "@/components/ui";
import { useSnowPile, CardSnow, IconSnow, SnowChunks } from "@/components/SnowLedge";
import { ICON_TOPS } from "@/components/snowContours";

/* ──────────────────────────────────────────────────────────────────────────
   District / Zomato-style glossy 3D category icons
   Rendered with high-resolution 3D claymorphic/studio-rendered assets
   with ambient tone-glow and tactile haptic feedback.
   ────────────────────────────────────────────────────────────────────────── */

const EVENT_ICON_SRC = require("../../assets/icons/3d_events.png");
const CONTEST_ICON_SRC = require("../../assets/icons/3d_contest.png");
const ACADEMY_ICON_SRC = require("../../assets/icons/3d_academy.png");
const SHOP_ICON_SRC = require("../../assets/icons/3d_shop.png");

/* Events — 3D stage speaker + golden mic + music sparkles */
export function EventsIcon({ size = 56 }: { size?: number }) {
  return (
    <Image
      source={EVENT_ICON_SRC}
      style={{ width: size, height: size }}
      contentFit="contain"
      transition={150}
    />
  );
}

/* Contests — 3D championship golden trophy cup + royal purple ribbon */
export function ContestIcon({ size = 56 }: { size?: number }) {
  return (
    <Image
      source={CONTEST_ICON_SRC}
      style={{ width: size, height: size }}
      contentFit="contain"
      transition={150}
    />
  );
}

/* Academy — 3D electric blue graduation cap + diploma scroll + sparkles */
export function AcademyIcon({ size = 56 }: { size?: number }) {
  return (
    <Image
      source={ACADEMY_ICON_SRC}
      style={{ width: size, height: size }}
      contentFit="contain"
      transition={150}
    />
  );
}

/* Shop — 3D emerald green concert merch shopping bag + VIP ticket */
export function ShopIcon({ size = 56 }: { size?: number }) {
  return (
    <Image
      source={SHOP_ICON_SRC}
      style={{ width: size, height: size }}
      contentFit="contain"
      transition={150}
    />
  );
}

export type ExploreItem = {
  key: string;
  label: string;
  Icon: (p: { size?: number }) => React.ReactElement;
  glow: string;
  onPress: () => void;
};

/* District "Explore" row — compact dark cards washed with each icon's own
   colour, the 3D icon standing up out of the card's top edge, label below. */
const ICON = 66;
const LIFT = 26; // how far the icon rises above the card

const GAP = 10;

export function ExploreGrid({ items }: { items: ExploreItem[] }) {
  const tap = (fn: () => void) => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    fn();
  };

  /* Winter: a finger touching or swiping across the band above the cards
     (where the icons stand) brushes the snow off whatever it passes. */
  const knocks = useRef<((() => void) | null)[]>([]);
  const rowRef = useRef<React.ComponentRef<typeof View>>(null);
  const box = useRef<{ x: number; y: number; w: number } | null>(null);
  const register = useCallback((i: number, fn: (() => void) | null) => {
    knocks.current[i] = fn;
  }, []);
  const brush = (px: number, py: number) => {
    const b = box.current;
    if (!b) return;
    const lx = px - b.x;
    const ly = py - b.y;
    if (ly < -6 || ly > LIFT + 14) return;
    const cw = (b.w - GAP * (items.length - 1)) / items.length;
    const i = Math.floor(lx / (cw + GAP));
    if (i >= 0 && i < items.length && lx - i * (cw + GAP) <= cw) knocks.current[i]?.();
  };

  return (
    <View style={styles.container}>
      <Txt size={20} font="sansBold" style={styles.title}>
        Explore
      </Txt>
      <View
        ref={rowRef}
        style={styles.gridRow}
        onTouchStart={(e) => {
          const { pageX, pageY } = e.nativeEvent;
          rowRef.current?.measure((_x, _y, w, _h, x, y) => {
            box.current = { x, y, w };
            brush(pageX, pageY);
          });
        }}
        onTouchMove={(e) => brush(e.nativeEvent.pageX, e.nativeEvent.pageY)}
      >
        {items.map((item, i) => (
          <ExploreCell key={item.key} item={item} index={i} register={register} onTap={() => tap(item.onPress)} />
        ))}
      </View>
    </View>
  );
}

function ExploreCell({
  item: { key, label, Icon, glow },
  index,
  register,
  onTap,
}: {
  item: ExploreItem;
  index: number;
  register: (i: number, fn: (() => void) | null) => void;
  onTap: () => void;
}) {
  const pile = useSnowPile(index * 1800);
  const [w, setW] = useState(0);
  useEffect(() => {
    register(index, pile.knock);
    return () => register(index, null);
  }, [register, index, pile.knock]);

  const origins = w
    ? [
        { x: w / 2, y: 0, spread: w - 24, count: 9 },
        { x: w / 2, y: -LIFT + ICON * 0.14, spread: ICON * 0.6, count: 5 },
      ]
    : [];

  return (
    <View style={styles.cell}>
      <Pressable
        onPressIn={pile.knock}
        onPress={onTap}
        onLayout={(e) => setW(Math.round(e.nativeEvent.layout.width))}
        accessibilityRole="button"
        accessibilityLabel={label}
        style={({ pressed }) => [{ flex: 1 }, { transform: [{ scale: pressed ? 0.95 : 1 }] }]}
      >
        {/* the card: a soft wash of the icon's colour fading into the dark */}
        <View style={[styles.card, { borderColor: glow + "33" }]}>
          <LinearGradient
            colors={[glow + "47", glow + "14", "rgba(16,18,24,0)"]}
            locations={[0, 0.55, 1]}
            start={{ x: 0.5, y: 0 }}
            end={{ x: 0.5, y: 1 }}
            style={StyleSheet.absoluteFill}
          />
          <View pointerEvents="none" style={styles.sheenLine} />
          <Txt size={13} font="sansBold" style={styles.label} numberOfLines={1}>
            {label}
          </Txt>
        </View>

        {/* winter: snow over the card's top edge, behind the icon */}
        {w ? <CardSnow pile={pile} width={w} radius={20} /> : null}

        {/* the 3D icon, standing out of the card — with its own bit of snow */}
        <View pointerEvents="none" style={[styles.icon, { shadowColor: glow }]}>
          <Icon size={ICON} />
          <IconSnow pile={pile} tops={ICON_TOPS[key]} size={ICON} />
        </View>

        {w ? <SnowChunks pile={pile} origins={origins} /> : null}
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    paddingHorizontal: 16,
    marginTop: 20,
  },
  title: {
    color: "#ffffff",
    letterSpacing: -0.4,
    marginBottom: 12,
  },
  gridRow: {
    flexDirection: "row",
    gap: GAP,
    paddingTop: LIFT, // room for the icons that rise above the cards
  },
  cell: {
    flex: 1,
    height: 82,
  },
  card: {
    flex: 1,
    borderRadius: 20,
    overflow: "hidden",
    backgroundColor: "#101218",
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "flex-end",
    paddingBottom: 12,
  },
  sheenLine: {
    position: "absolute",
    top: 0,
    left: 16,
    right: 16,
    height: 1,
    backgroundColor: "rgba(255, 255, 255, 0.16)",
  },
  icon: {
    position: "absolute",
    top: -LIFT,
    alignSelf: "center",
    width: ICON,
    height: ICON,
    alignItems: "center",
    justifyContent: "center",
    shadowOpacity: 0.55,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 6 },
  },
  label: {
    color: "#ffffff",
    letterSpacing: -0.2,
  },
});

import React, { useState } from "react";
import { View, Pressable, Linking } from "react-native";
import * as Haptics from "expo-haptics";
import { Info, FileText, ChevronDown, Facebook, Instagram, Twitter, Linkedin } from "lucide-react-native";
import { useTheme } from "@/theme/ThemeProvider";
import { Txt } from "@/components/ui";
import { FadeInUp } from "@/components/FadeInUp";
import { FormattedDescription } from "@/components/FormattedDescription";

/* Organiser-set extras on an event (all optional, admin CMS):
   you_should_know · terms_and_conditions · connect_with_us {facebook, instagram, twitter, linkedin}.
   Renders nothing for a field the event doesn't have. */

const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);

const url = (v: unknown) => {
  const s = text(v);
  if (!s || /^(javascript|data|vbscript):/i.test(s)) return null;
  return /^https?:\/\//i.test(s) ? s : `https://${s}`;
};

const SOCIALS = [
  { key: "instagram", alias: ["instagram_url", "ig"], label: "Instagram", Icon: Instagram, tint: "#E1306C" },
  { key: "facebook", alias: ["facebook_url", "fb"], label: "Facebook", Icon: Facebook, tint: "#1877F2" },
  { key: "twitter", alias: ["twitter_url", "x", "x_url"], label: "X", Icon: Twitter, tint: "#9AA4B2" },
  { key: "linkedin", alias: ["linkedin_url", "linked_in"], label: "LinkedIn", Icon: Linkedin, tint: "#0A66C2" },
] as const;

function socialLinks(raw: any) {
  if (!raw || typeof raw !== "object") return [];
  return SOCIALS.map((s) => {
    const v = [s.key, ...s.alias].map((k) => url(raw[k])).find(Boolean);
    return v ? { ...s, href: v } : null;
  }).filter(Boolean) as ((typeof SOCIALS)[number] & { href: string })[];
}

function Heading({ icon, children }: { icon: React.ReactNode; children: string }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
      {icon}
      <Txt size={20} font="display" tracking={-0.5} uppercase>{children}</Txt>
    </View>
  );
}

export function EventExtras({ event }: { event: any }) {
  const { c } = useTheme();
  const [termsOpen, setTermsOpen] = useState(false);
  const know = text(event?.you_should_know ?? event?.good_to_know);
  // admin text may carry **bold** / __bold__ markers — show it clean
  const terms = text(event?.terms_and_conditions ?? event?.terms ?? event?.tnc)?.replace(/(\*\*|__)(.+?)\1/g, "$2") ?? null;
  const socials = socialLinks(event?.connect_with_us);
  const longTerms = !!terms && (terms.length > 260 || terms.split("\n").length > 5);

  if (!know && !terms && !socials.length) return null;

  return (
    <>
      {know ? (
        <FadeInUp>
          <View style={{ gap: 12 }}>
            <Heading icon={<Info size={20} color={c.accent} />}>You should know</Heading>
            <View style={{ borderRadius: 18, padding: 16, backgroundColor: c.surface2, borderWidth: 1, borderColor: c.border }}>
              <FormattedDescription content={know} />
            </View>
          </View>
        </FadeInUp>
      ) : null}

      {terms ? (
        <FadeInUp>
          <View style={{ gap: 12 }}>
            <Heading icon={<FileText size={20} color={c.accent} />}>Terms & conditions</Heading>
            <Pressable
              disabled={!longTerms}
              onPress={() => {
                Haptics.selectionAsync().catch(() => {});
                setTermsOpen((o) => !o);
              }}
              style={{ borderRadius: 18, padding: 16, backgroundColor: c.surface2, borderWidth: 1, borderColor: c.border, gap: 10 }}
            >
              <Txt size={14} tone="muted" lh={22} numberOfLines={longTerms && !termsOpen ? 5 : undefined}>{terms}</Txt>
              {longTerms ? (
                <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                  <Txt size={13} font="sansBold" style={{ color: c.accent }}>{termsOpen ? "Show less" : "Read all terms"}</Txt>
                  <ChevronDown size={16} color={c.accent} style={{ transform: [{ rotate: termsOpen ? "180deg" : "0deg" }] }} />
                </View>
              ) : null}
            </Pressable>
          </View>
        </FadeInUp>
      ) : null}

      {socials.length ? (
        <FadeInUp>
          <View style={{ gap: 12 }}>
            <Txt size={20} font="display" tracking={-0.5} uppercase>Connect with us</Txt>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
              {socials.map(({ key, label, Icon, tint, href }) => (
                <Pressable
                  key={key}
                  accessibilityRole="link"
                  accessibilityLabel={`Open ${label}`}
                  onPress={() => {
                    Haptics.selectionAsync().catch(() => {});
                    Linking.openURL(href).catch(() => {});
                  }}
                  style={({ pressed }) => ({
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 8,
                    paddingVertical: 10,
                    paddingHorizontal: 14,
                    borderRadius: 999,
                    backgroundColor: c.surface2,
                    borderWidth: 1,
                    borderColor: c.border,
                    opacity: pressed ? 0.7 : 1,
                  })}
                >
                  <Icon size={17} color={tint} />
                  <Txt size={14} font="sansBold">{label}</Txt>
                </Pressable>
              ))}
            </View>
          </View>
        </FadeInUp>
      ) : null}
    </>
  );
}

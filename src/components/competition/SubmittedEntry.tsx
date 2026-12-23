import React, { useEffect, useState } from "react";
import { View, Pressable } from "react-native";
import { useAudioPlayer, useAudioPlayerStatus } from "expo-audio";
import * as WebBrowser from "expo-web-browser";
import { Music2, Film, Image as ImageIcon, FileText, Play, Pause, RefreshCw, ExternalLink } from "lucide-react-native";
import { useTheme } from "@/theme/ThemeProvider";
import { Txt } from "@/components/ui";
import { AppImage } from "@/components/AppImage";
import { titleCase } from "@/lib/format";

/** What the server has on file for this member's entry (from /my-registration). */
export type SubmittedInfo = {
  submission_files?: Record<string, string> | null;
  submission_url?: string | null;
  audio_url?: string | null;
  submitted_at?: string | null;
  updated_at?: string | null;
};

type Kind = "audio" | "video" | "image" | "file";
const AUDIO_EXT = /\.(mp3|m4a|aac|wav|ogg|oga|opus|flac|amr|m4b|m4r|wma|weba)(\?|$)/i;
const VIDEO_EXT = /\.(mp4|mov|m4v|webm|mkv|3gp|avi|mpeg|mpg)(\?|$)/i;
const IMAGE_EXT = /\.(jpe?g|png|webp|gif|heic|heif|avif|bmp|tiff?)(\?|$)/i;

function kindOf(field: string, url: string): Kind {
  if (/\/video\/upload\/.*\.mp3|\/raw\/.*\.mp3/i.test(url) || AUDIO_EXT.test(url) || /audio|music|song|track/i.test(field)) return "audio";
  if (VIDEO_EXT.test(url) || /video/i.test(field)) return "video";
  if (IMAGE_EXT.test(url) || /\/image\/upload\//i.test(url) || /photo|image|picture|drawing|art|painting/i.test(field)) return "image";
  return "file";
}

/** "song_final.mp3" out of a Cloudinary-style URL. */
function fileName(url: string) {
  try {
    const last = decodeURIComponent(url.split("?")[0].split("/").pop() || "");
    return last.length > 42 ? `${last.slice(0, 20)}…${last.slice(-16)}` : last || "Uploaded file";
  } catch {
    return "Uploaded file";
  }
}

function ago(iso?: string | null) {
  if (!iso) return null;
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return null;
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

const mmss = (sec: number) => {
  const s = Math.max(0, Math.floor(sec || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/**
 * The entry a member already sent in — every file with an inline preview for
 * music, plus "Replace" (the website's Replace / Edit Music). Submitting again
 * overwrites the old track; admin, stage and judges pick the new one up.
 */
export function SubmittedEntry({
  info,
  accent,
  canReplace,
  onReplace,
  badge,
}: {
  info: SubmittedInfo;
  accent: string;
  canReplace: boolean;
  onReplace: () => void;
  /** A short status shown by the heading, e.g. "Live in gallery". */
  badge?: string | null;
}) {
  const { c } = useTheme();
  const items: { field: string; url: string; kind: Kind }[] = Object.entries(info.submission_files || {})
    .filter(([, u]) => typeof u === "string" && /^https?:\/\//.test(u))
    .map(([field, url]) => ({ field, url, kind: kindOf(field, url) }));
  if (!items.length && info.audio_url) items.push({ field: "music", url: info.audio_url, kind: "audio" });
  if (!items.length && info.submission_url) items.push({ field: "entry", url: info.submission_url, kind: kindOf("entry", info.submission_url) });

  const player = useAudioPlayer(null);
  const status = useAudioPlayerStatus(player);
  const [active, setActive] = useState<string | null>(null);

  // stop the preview when the card goes away
  useEffect(() => () => { try { player.pause(); } catch {} }, [player]);
  // finished → rewind, so the next tap plays it from the top
  useEffect(() => {
    if (status.didJustFinish) { try { player.seekTo(0); } catch {} }
  }, [status.didJustFinish, player]);

  const toggle = (url: string) => {
    if (active === url) {
      if (status.playing) player.pause();
      else player.play();
      return;
    }
    player.replace({ uri: url });
    player.play();
    setActive(url);
  };

  const when = ago(info.updated_at || info.submitted_at);

  return (
    <View style={{ gap: 10 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Txt size={11} font="monoMed" tone="subtle" tracking={1.6} uppercase style={{ flex: 1 }}>
          Submitted entry
        </Txt>
        {badge ? (
          <View style={{ paddingHorizontal: 8, height: 20, borderRadius: 999, backgroundColor: "#22C55E22", justifyContent: "center" }}>
            <Txt size={10.5} font="sansBold" style={{ color: "#22C55E" }}>{badge}</Txt>
          </View>
        ) : null}
        {when ? <Txt size={11.5} tone="subtle">{info.updated_at && info.updated_at !== info.submitted_at ? `Updated ${when}` : when}</Txt> : null}
      </View>

      {items.map((it) => {
        const on = active === it.url;
        const playing = on && status.playing;
        const pct = on && status.duration > 0 ? Math.min(1, status.currentTime / status.duration) : 0;
        const Icon = it.kind === "audio" ? Music2 : it.kind === "video" ? Film : it.kind === "image" ? ImageIcon : FileText;
        return (
          <View key={it.field + it.url} style={{ borderRadius: 14, backgroundColor: c.surface2, borderWidth: 1, borderColor: on ? accent + "66" : c.border, overflow: "hidden" }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 12, padding: 12 }}>
              {it.kind === "image" ? (
                <View style={{ width: 52, height: 52, borderRadius: 12, overflow: "hidden", backgroundColor: c.surface }}>
                  <AppImage uri={it.url} seed={it.url} style={{ width: "100%", height: "100%" }} />
                </View>
              ) : (
                <View style={{ width: 38, height: 38, borderRadius: 11, alignItems: "center", justifyContent: "center", backgroundColor: accent + "1f" }}>
                  <Icon size={17} color={accent} />
                </View>
              )}
              <View style={{ flex: 1, gap: 2 }}>
                <Txt size={13.5} font="sansSemi" numberOfLines={1}>{titleCase(it.field.replace(/_/g, " "))}</Txt>
                <Txt size={11.5} tone="subtle" numberOfLines={1}>
                  {on && status.duration > 0 ? `${mmss(status.currentTime)} / ${mmss(status.duration)}` : fileName(it.url)}
                </Txt>
              </View>
              {it.kind === "audio" ? (
                <Pressable
                  onPress={() => toggle(it.url)}
                  hitSlop={8}
                  accessibilityRole="button"
                  accessibilityLabel={playing ? "Pause preview" : "Play preview"}
                  style={({ pressed }) => ({
                    width: 38, height: 38, borderRadius: 999, alignItems: "center", justifyContent: "center",
                    backgroundColor: c.fg, opacity: pressed ? 0.8 : 1,
                  })}
                >
                  {playing ? <Pause size={15} color={c.bg} fill={c.bg} /> : <Play size={15} color={c.bg} fill={c.bg} style={{ marginLeft: 2 }} />}
                </Pressable>
              ) : (
                <Pressable
                  onPress={() => WebBrowser.openBrowserAsync(it.url).catch(() => {})}
                  hitSlop={8}
                  accessibilityRole="link"
                  accessibilityLabel="Open file"
                  style={({ pressed }) => ({ width: 38, height: 38, borderRadius: 999, alignItems: "center", justifyContent: "center", backgroundColor: c.surface, borderWidth: 1, borderColor: c.border, opacity: pressed ? 0.7 : 1 })}
                >
                  <ExternalLink size={15} color={c.fg} />
                </Pressable>
              )}
            </View>
            {/* hairline progress for the track that's playing */}
            {it.kind === "audio" ? (
              <View style={{ height: 2, backgroundColor: on ? c.border : "transparent" }}>
                <View style={{ width: `${pct * 100}%`, height: "100%", backgroundColor: accent }} />
              </View>
            ) : null}
          </View>
        );
      })}

      {canReplace ? (
        <Pressable
          onPress={() => { try { player.pause(); } catch {} setActive(null); onReplace(); }}
          accessibilityRole="button"
          style={({ pressed }) => ({
            flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, height: 44, borderRadius: 999,
            borderWidth: 1, borderColor: c.borderStrong, backgroundColor: pressed ? c.surface2 : "transparent",
          })}
        >
          <RefreshCw size={15} color={c.fg} />
          <Txt size={13.5} font="sansSemi">{items.some((i) => i.kind === "audio") ? "Replace music" : "Replace entry"}</Txt>
        </Pressable>
      ) : null}
    </View>
  );
}

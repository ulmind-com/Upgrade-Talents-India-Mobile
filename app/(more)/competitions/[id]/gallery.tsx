import React, { useEffect, useMemo, useState } from "react";
import { View, Pressable, TextInput, ScrollView, Dimensions, Modal, Linking, StyleSheet } from "react-native";
import { useLocalSearchParams } from "expo-router";
import { LinearGradient } from "expo-linear-gradient";
import { useVideoPlayer, VideoView } from "expo-video";
import * as Haptics from "expo-haptics";
import { Heart, Search, Play, X, Images, Hourglass, Lock, Youtube, ChevronLeft, ChevronRight } from "lucide-react-native";
import { SubScreen } from "@/components/SubScreen";
import { useTheme } from "@/theme/ThemeProvider";
import { useSession } from "@/context/Session";
import { usePopup } from "@/components/Popup";
import { competeApi, publicCompetitionsApi, safe, ApiError, assetUrl, type GalleryEntry } from "@/lib/api";
import { useAsync } from "@/lib/useAsync";
import { Txt, Skeleton, EmptyState } from "@/components/ui";
import { AppImage } from "@/components/AppImage";
import { Avatar } from "@/components/Avatar";
import { VerifiedName } from "@/components/VerifiedBadge";
import { formatDateTime } from "@/lib/format";

/* The public art / video gallery: every entry the organiser has published,
   ranked live by audience votes. One vote per entry, members only, and never
   for an entry in a competition you are part of (the backend decides). */
const PINK = "#FF385C";
const GOLD = "#F5C542";
const { width: W, height: H } = Dimensions.get("window");
const GAP = 12;
const CELL = (W - 40 - GAP) / 2;
const SORTS = [
  { k: "votes", label: "Top voted" },
  { k: "recent", label: "Newest" },
  { k: "name", label: "A–Z" },
] as const;

const fmt = (n: number) => n.toLocaleString("en-IN");
const thumbOf = (e: GalleryEntry) =>
  e.primary_image_url || e.image_urls?.[0] || e.media_files?.find((m) => m.media_type === "image")?.url || e.profile_photo || "";
const videoOf = (e: GalleryEntry) => e.video_url || e.media_files?.find((m) => m.media_type === "video")?.url || null;
const youtubeOf = (e: GalleryEntry) => e.youtube_url || e.media_files?.find((m) => m.media_type === "youtube")?.url || null;

/** "2d 4h left" / "3h 12m left" / "12m left" from an end time. */
function useCountdown(endsAt?: string | null) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!endsAt) return;
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, [endsAt]);
  if (!endsAt) return null;
  const ms = new Date(endsAt).getTime() - now;
  if (!Number.isFinite(ms) || ms <= 0) return null;
  const m = Math.floor(ms / 60000), d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60);
  return d ? `${d}d ${h}h left` : h ? `${h}h ${m % 60}m left` : `${Math.max(1, m)}m left`;
}

export default function CompetitionGallery() {
  const { c } = useTheme();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { user } = useSession();
  const popup = usePopup();

  const [sort, setSort] = useState<"votes" | "recent" | "name">("votes");
  const [cat, setCat] = useState("ALL");
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<number | null>(null);
  // optimistic votes until the next server read lands
  const [mine, setMine] = useState<Record<string, number>>({});

  const comp = useAsync(() => safe(publicCompetitionsApi.detail(String(id)), null), [id]);
  const g = useAsync(
    () => publicCompetitionsApi.gallery(String(id), { sort_by: sort, category: cat === "ALL" ? undefined : cat }),
    [id, sort, cat, user?.email],
    { refetchOnFocus: true }
  );

  const data = g.data;
  const cats: string[] = useMemo(
    () => (Array.isArray((comp.data as any)?.categories) ? (comp.data as any).categories : [])
      .map((x: any) => (typeof x === "string" ? x : x?.name))
      .filter(Boolean),
    [comp.data]
  );
  const entries = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = (data?.submissions || []).map((e) => ({
      ...e,
      audience_votes: (e.audience_votes || 0) + (mine[e.submission_id] || 0),
      has_voted: e.has_voted || !!mine[e.submission_id],
    }));
    return q ? list.filter((e) => `${e.name} ${e.title || ""} ${e.category || ""}`.toLowerCase().includes(q)) : list;
  }, [data, mine, query]);

  const left = useCountdown(data?.voting_ends_at);
  const votingOpen = !!data?.can_vote;
  const status = String(data?.voting_status || "").toUpperCase();

  const vote = async (e: GalleryEntry) => {
    if (!user) { popup.show("error", "Sign in to vote", "Votes are tied to your account — one per entry."); return; }
    if (e.has_voted) return;
    if (!votingOpen) { popup.show("error", "Voting is closed", status === "UPCOMING" ? "Voting hasn't opened yet." : "This gallery is no longer taking votes."); return; }
    if (!data?.can_user_vote) { popup.show("error", "Can't vote here", "Contestants of this competition can't vote — it's for the audience."); return; }
    setMine((m) => ({ ...m, [e.submission_id]: 1 }));
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    try {
      const round = Number((comp.data as any)?.current_round) || undefined;
      await competeApi.vote(String(id), e.submission_id, round ? { round_number: round } : {});
      await g.refresh();
      // the fresh read now carries this vote — drop the optimistic one
      setMine((s) => { const n = { ...s }; delete n[e.submission_id]; return n; });
    } catch (err) {
      const m = err instanceof ApiError ? err.message : "Vote failed.";
      if (/already voted/i.test(m)) {
        await g.refresh();
        setMine((s) => { const n = { ...s }; delete n[e.submission_id]; return n; });
        return;
      }
      setMine((s) => { const n = { ...s }; delete n[e.submission_id]; return n; });
      popup.show("error", "Vote failed", m);
    }
  };

  const title = data?.competition_title || (comp.data as any)?.title || "Gallery";
  const published = !!(data?.can_view_gallery || data?.submissions_published);

  return (
    <SubScreen eyebrow="GALLERY · VOTE" title={title} refreshing={g.refreshing} onRefresh={g.refresh}>
      {/* voting status */}
      {data && published ? (
        <View style={[styles.strip, { borderColor: c.border, backgroundColor: c.surface }]}>
          <View style={[styles.dot, { backgroundColor: votingOpen ? "#22C55E" : c.fgSubtle }]} />
          <View style={{ flex: 1 }}>
            <Txt size={13.5} font="sansBold">
              {votingOpen ? "Voting is open" : status === "UPCOMING" ? "Voting opens soon" : "Voting closed"}
            </Txt>
            <Txt size={11.5} tone="muted" style={{ marginTop: 1 }}>
              {fmt(data.total_submissions)} entries · {fmt(data.total_votes)} votes
              {votingOpen && left ? ` · ${left}` : !votingOpen && data.voting_ends_at ? ` · ended ${formatDateTime(data.voting_ends_at)}` : ""}
            </Txt>
          </View>
          {votingOpen && left ? (
            <View style={[styles.pill, { backgroundColor: PINK + "22" }]}>
              <Hourglass size={12} color={PINK} />
              <Txt size={11} font="sansBold" style={{ color: PINK }}>{left.replace(" left", "")}</Txt>
            </View>
          ) : null}
        </View>
      ) : null}

      {/* search + filters */}
      {published && (data?.total_submissions || 0) > 0 ? (
        <>
          <View style={[styles.search, { backgroundColor: c.surface, borderColor: c.border }]}>
            <Search size={16} color={c.fgSubtle} />
            <TextInput
              value={query}
              onChangeText={setQuery}
              placeholder="Search artist or title"
              placeholderTextColor={c.fgSubtle}
              style={{ flex: 1, color: c.fg, fontSize: 14, paddingVertical: 0 }}
              returnKeyType="search"
            />
            {query ? <Pressable onPress={() => setQuery("")} hitSlop={10}><X size={15} color={c.fgSubtle} /></Pressable> : null}
          </View>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, paddingBottom: 14 }}>
            {SORTS.map((s) => (
              <FilterChip key={s.k} label={s.label} active={sort === s.k} onPress={() => setSort(s.k)} />
            ))}
            {cats.length > 1 ? <View style={{ width: 1, backgroundColor: c.border, marginHorizontal: 4 }} /> : null}
            {cats.length > 1 ? ["ALL", ...cats].map((x) => (
              <FilterChip key={x} label={x === "ALL" ? "All ages" : x} active={cat === x} onPress={() => setCat(x)} />
            )) : null}
          </ScrollView>
        </>
      ) : null}

      {/* body */}
      {g.loading && !data ? (
        <View style={styles.grid}>
          {[0, 1, 2, 3].map((i) => <Skeleton key={i} w={CELL} h={CELL * 1.25 + 52} radius={18} />)}
        </View>
      ) : g.error && !data ? (
        <EmptyState icon={<Images size={28} color={c.fgSubtle} />} title="Couldn't load the gallery" subtitle="Pull down to try again." />
      ) : !published ? (
        <EmptyState
          icon={<Lock size={28} color={c.fgSubtle} />}
          title="Gallery opens soon"
          subtitle={
            (comp.data as any)?.submission_deadline
              ? `Entries go live for voting once submissions close on ${formatDateTime((comp.data as any).submission_deadline)} and the organiser publishes them.`
              : "Entries go live for voting once the organiser publishes them."
          }
        />
      ) : !entries.length ? (
        <EmptyState icon={<Images size={28} color={c.fgSubtle} />} title={query ? "No matches" : "No entries yet"} subtitle={query ? "Try another name." : data?.message} />
      ) : (
        <View style={styles.grid}>
          {entries.map((e, i) => (
            <EntryCard key={e.submission_id} e={e} rankBadge={sort === "votes" && !query ? i + 1 : null} onOpen={() => setOpen(i)} onVote={() => vote(e)} />
          ))}
        </View>
      )}

      <Viewer
        entries={entries}
        index={open}
        onIndex={setOpen}
        onVote={vote}
        votingOpen={votingOpen}
      />
    </SubScreen>
  );
}

function FilterChip({ label, active, onPress }: { label: string; active: boolean; onPress: () => void }) {
  const { c } = useTheme();
  return (
    <Pressable
      onPress={() => { Haptics.selectionAsync().catch(() => {}); onPress(); }}
      style={{ height: 34, paddingHorizontal: 14, borderRadius: 999, justifyContent: "center", borderWidth: 1, borderColor: active ? c.fg : c.border, backgroundColor: active ? c.fg : "transparent" }}
    >
      <Txt size={12.5} font="sansSemi" style={{ color: active ? c.bg : c.fgMuted }}>{label}</Txt>
    </Pressable>
  );
}

function EntryCard({ e, rankBadge, onOpen, onVote }: { e: GalleryEntry; rankBadge: number | null; onOpen: () => void; onVote: () => void }) {
  const { c } = useTheme();
  const isVideo = e.media_type === "video" || e.media_type === "youtube";
  const thumb = thumbOf(e);
  return (
    <Pressable onPress={onOpen} style={({ pressed }) => ({ width: CELL, transform: [{ scale: pressed ? 0.98 : 1 }] })}>
      <View style={{ width: CELL, height: CELL * 1.25, borderRadius: 18, overflow: "hidden", backgroundColor: c.surface2 }}>
        {thumb ? (
          <AppImage uri={thumb} seed={e.submission_id} style={StyleSheet.absoluteFill as any} />
        ) : (
          <View style={[StyleSheet.absoluteFill, { alignItems: "center", justifyContent: "center" }]}>
            <Play size={28} color={c.fgSubtle} />
          </View>
        )}
        <LinearGradient colors={["transparent", "rgba(0,0,0,0.65)"]} style={{ position: "absolute", left: 0, right: 0, bottom: 0, height: 70 }} />
        {rankBadge && rankBadge <= 3 && e.audience_votes > 0 ? (
          <View style={[styles.rank, { backgroundColor: rankBadge === 1 ? GOLD : "rgba(0,0,0,0.55)" }]}>
            <Txt size={11} font="sansExt" style={{ color: rankBadge === 1 ? "#1a1300" : "#fff" }}>#{rankBadge}</Txt>
          </View>
        ) : null}
        {isVideo ? (
          <View style={styles.playBadge}><Play size={12} color="#fff" fill="#fff" /></View>
        ) : null}
        <Pressable onPress={onVote} hitSlop={8} style={[styles.heart, { backgroundColor: e.has_voted ? PINK : "rgba(0,0,0,0.5)" }]}>
          <Heart size={14} color="#fff" fill={e.has_voted ? "#fff" : "transparent"} />
          <Txt size={11.5} font="sansBold" style={{ color: "#fff" }}>{fmt(e.audience_votes || 0)}</Txt>
        </Pressable>
      </View>
      <View style={{ paddingTop: 8, paddingHorizontal: 2 }}>
        <VerifiedName name={e.name} row={e} size={13.5} font="sansBold" numberOfLines={1} />
        <Txt size={11.5} tone="muted" numberOfLines={1} style={{ marginTop: 1 }}>{e.title || e.category || "Entry"}</Txt>
      </View>
    </Pressable>
  );
}

function Viewer({ entries, index, onIndex, onVote, votingOpen }: {
  entries: GalleryEntry[];
  index: number | null;
  onIndex: (i: number | null) => void;
  onVote: (e: GalleryEntry) => void;
  votingOpen: boolean;
}) {
  const e = index != null ? entries[index] : null;
  const video = e ? videoOf(e) : null;
  const yt = e ? youtubeOf(e) : null;
  const images = e ? (e.image_urls?.length ? e.image_urls : [thumbOf(e)].filter(Boolean)) : [];
  // which photo of a multi-image entry is showing (resets when the entry changes)
  const [pos, setPos] = useState<{ at: number | null; n: number }>({ at: index, n: 0 });
  const img = pos.at === index ? pos.n : 0;
  const setImg = (n: number) => setPos({ at: index, n });
  const go = (d: number) => {
    if (index == null) return;
    const n = index + d;
    if (n >= 0 && n < entries.length) onIndex(n);
  };

  return (
    <Modal visible={!!e} transparent animationType="fade" onRequestClose={() => onIndex(null)} statusBarTranslucent>
      <View style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.96)" }}>
        {e ? (
          <>
            <View style={{ flex: 1, justifyContent: "center" }}>
              {video ? (
                <EntryVideo key={video} uri={assetUrl(video) || video} />
              ) : (
                <ScrollView
                  horizontal
                  pagingEnabled
                  showsHorizontalScrollIndicator={false}
                  onMomentumScrollEnd={(ev) => setImg(Math.round(ev.nativeEvent.contentOffset.x / W))}
                >
                  {images.map((u) => (
                    <AppImage key={u} uri={u} seed={e.submission_id} contentFit="contain" style={{ width: W, height: H * 0.68 }} />
                  ))}
                </ScrollView>
              )}
              {images.length > 1 && !video ? (
                <View style={{ flexDirection: "row", justifyContent: "center", gap: 6, marginTop: 10 }}>
                  {images.map((u, i) => <View key={u} style={{ width: i === img ? 16 : 6, height: 6, borderRadius: 3, backgroundColor: i === img ? "#fff" : "rgba(255,255,255,0.35)" }} />)}
                </View>
              ) : null}
            </View>

            {/* close + prev/next */}
            <Pressable onPress={() => onIndex(null)} hitSlop={12} style={[styles.round, { top: 54, right: 18 }]}><X size={20} color="#fff" /></Pressable>
            {index! > 0 ? <Pressable onPress={() => go(-1)} hitSlop={12} style={[styles.round, { top: H * 0.42, left: 12 }]}><ChevronLeft size={22} color="#fff" /></Pressable> : null}
            {index! < entries.length - 1 ? <Pressable onPress={() => go(1)} hitSlop={12} style={[styles.round, { top: H * 0.42, right: 12 }]}><ChevronRight size={22} color="#fff" /></Pressable> : null}

            {/* caption + vote */}
            <View style={{ paddingHorizontal: 20, paddingBottom: 40, gap: 12 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                <Avatar photo={e.profile_photo} name={e.name} size={38} />
                <View style={{ flex: 1 }}>
                  <VerifiedName name={e.name} row={e} size={15} font="sansBold" numberOfLines={1} style={{ color: "#fff" }} />
                  <Txt size={12} style={{ color: "rgba(255,255,255,0.6)" }} numberOfLines={1}>{[e.category, e.rank ? `#${e.rank} by votes` : null].filter(Boolean).join(" · ")}</Txt>
                </View>
              </View>
              {e.title ? <Txt size={15} font="sansSemi" style={{ color: "#fff" }}>{e.title}</Txt> : null}
              {e.description ? <Txt size={13} lh={19} style={{ color: "rgba(255,255,255,0.75)" }} numberOfLines={4}>{e.description}</Txt> : null}
              {yt && !video ? (
                <Pressable onPress={() => Linking.openURL(yt)} style={[styles.ghostBtn]}>
                  <Youtube size={16} color="#fff" />
                  <Txt size={13.5} font="sansSemi" style={{ color: "#fff" }}>Watch on YouTube</Txt>
                </Pressable>
              ) : null}
              <Pressable
                onPress={() => onVote(e)}
                disabled={e.has_voted}
                style={({ pressed }) => [styles.voteBtn, { backgroundColor: e.has_voted ? "rgba(255,255,255,0.12)" : votingOpen ? PINK : "rgba(255,255,255,0.12)", transform: [{ scale: pressed ? 0.98 : 1 }] }]}
              >
                <Heart size={18} color="#fff" fill={e.has_voted ? "#fff" : "transparent"} />
                <Txt size={15} font="sansBold" style={{ color: "#fff" }}>
                  {e.has_voted ? `Voted · ${fmt(e.audience_votes || 0)}` : votingOpen ? `Vote · ${fmt(e.audience_votes || 0)}` : `${fmt(e.audience_votes || 0)} votes`}
                </Txt>
              </Pressable>
            </View>
          </>
        ) : null}
      </View>
    </Modal>
  );
}

function EntryVideo({ uri }: { uri: string }) {
  const player = useVideoPlayer(uri, (p) => { p.loop = false; p.play(); });
  return <VideoView player={player} nativeControls contentFit="contain" style={{ width: W, height: H * 0.62 }} />;
}

const styles = StyleSheet.create({
  strip: { flexDirection: "row", alignItems: "center", gap: 12, borderWidth: 1, borderRadius: 16, padding: 14, marginBottom: 12 },
  dot: { width: 9, height: 9, borderRadius: 999 },
  pill: { flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 10, height: 26, borderRadius: 999 },
  search: { flexDirection: "row", alignItems: "center", gap: 10, height: 46, borderRadius: 14, borderWidth: 1, paddingHorizontal: 14, marginBottom: 12 },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: GAP, paddingBottom: 30 },
  rank: { position: "absolute", top: 10, left: 10, paddingHorizontal: 8, height: 24, borderRadius: 999, alignItems: "center", justifyContent: "center" },
  playBadge: { position: "absolute", top: 10, right: 10, width: 26, height: 26, borderRadius: 999, backgroundColor: "rgba(0,0,0,0.55)", alignItems: "center", justifyContent: "center" },
  heart: { position: "absolute", bottom: 10, right: 10, flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 10, height: 30, borderRadius: 999 },
  round: { position: "absolute", width: 42, height: 42, borderRadius: 999, backgroundColor: "rgba(255,255,255,0.12)", alignItems: "center", justifyContent: "center" },
  voteBtn: { height: 54, borderRadius: 999, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 10 },
  ghostBtn: { height: 44, borderRadius: 999, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, borderWidth: 1, borderColor: "rgba(255,255,255,0.25)" },
});

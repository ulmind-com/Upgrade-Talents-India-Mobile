/**
 * Eventora API client — React Native port.
 * Mirrors the FastAPI backend exactly; the backend contract is never modified.
 * Combines the user (frontend) and admin clients into one module since the app
 * runs both modes. Tokens live in memory for synchronous access and are
 * persisted to SecureStore by the auth providers.
 */
import * as SecureStore from "expo-secure-store";
import { DEFAULT_API_BASE, WEBAUTHN_ORIGIN } from "./config";

/* ─────────────── base url (live-overridable) ─────────────── */
let API_BASE = DEFAULT_API_BASE;
/** Backend hosts that no longer exist (moved to a new Render service). */
const RETIRED_HOSTS = ["event-management-backend-nijj.onrender.com"];
export const getApiBase = () => API_BASE;
export const setApiBase = (url: string) => {
  API_BASE = url.replace(/\/$/, "");
  SecureStore.setItemAsync("uti_api_base", API_BASE).catch(() => {});
};
export async function loadApiBase() {
  try {
    const v = await SecureStore.getItemAsync("uti_api_base");
    // a saved Render host that has since been retired → back to the live default
    if (v && RETIRED_HOSTS.some((h) => v.includes(h))) {
      SecureStore.deleteItemAsync("uti_api_base").catch(() => {});
      return;
    }
    if (v) API_BASE = v.replace(/\/$/, "");
  } catch {}
}

/* ─────────────── token stores (SecureStore keys) ─────────────── */
const KEYS = {
  user: "uti_access_token",
  reg: "uti_registration_token",
  admin: "uti_admin_token",
  staff: "uti_staff_token",
};

const mem: { user: string | null; reg: string | null; admin: string | null; staff: string | null } = {
  user: null,
  reg: null,
  admin: null,
  staff: null,
};

export const tokenStore = {
  getUser: () => mem.user,
  getReg: () => mem.reg,
  getAdmin: () => mem.admin,
  getStaff: () => mem.staff,
  async setUser(t: string | null) {
    mem.user = t;
    t ? await SecureStore.setItemAsync(KEYS.user, t) : await SecureStore.deleteItemAsync(KEYS.user);
  },
  async setReg(t: string | null) {
    mem.reg = t;
    t ? await SecureStore.setItemAsync(KEYS.reg, t) : await SecureStore.deleteItemAsync(KEYS.reg);
  },
  async setAdmin(t: string | null) {
    mem.admin = t;
    t ? await SecureStore.setItemAsync(KEYS.admin, t) : await SecureStore.deleteItemAsync(KEYS.admin);
  },
  async setStaff(t: string | null) {
    mem.staff = t;
    t ? await SecureStore.setItemAsync(KEYS.staff, t) : await SecureStore.deleteItemAsync(KEYS.staff);
  },
  async hydrate() {
    try {
      mem.user = await SecureStore.getItemAsync(KEYS.user);
      mem.reg = await SecureStore.getItemAsync(KEYS.reg);
      mem.admin = await SecureStore.getItemAsync(KEYS.admin);
      mem.staff = await SecureStore.getItemAsync(KEYS.staff);
    } catch {}
  },
};

/* ─────────────── error type ─────────────── */
/** Lets the session layer react when a user token is rejected. */
let onUnauthorized: (() => void) | null = null;
export const setUnauthorizedHandler = (fn: (() => void) | null) => { onUnauthorized = fn; };

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

function extractDetail(data: any, fallback: string) {
  const d = data?.detail;
  if (typeof d === "string") return d;
  if (Array.isArray(d) && d.length) {
    const first = d[0];
    const loc = Array.isArray(first?.loc) ? first.loc.filter((p: any) => p !== "body").join(".") : "";
    return loc ? `${loc}: ${first?.msg}` : first?.msg || fallback;
  }
  return data?.message || fallback;
}

/* ─────────────── core fetch ─────────────── */
type Auth = "user" | "reg" | "admin" | "staff" | false;
type Opts = {
  method?: string;
  body?: any;
  form?: FormData;
  query?: Record<string, string | number | boolean | undefined | null>;
  auth?: Auth;
  raw?: boolean;
  headers?: Record<string, string>;
};

export async function apiFetch<T = any>(path: string, opts: Opts = {}): Promise<T> {
  const { method = "GET", body, form, query, auth = false, raw } = opts;

  let url = `${API_BASE}${path}`;
  if (query) {
    const qs = new URLSearchParams();
    Object.entries(query).forEach(([k, v]) => {
      if (v !== undefined && v !== null && v !== "") qs.append(k, String(v));
    });
    const s = qs.toString();
    if (s) url += `?${s}`;
  }

  const headers: Record<string, string> = {};
  if (!form && body !== undefined) headers["Content-Type"] = "application/json";
  if (auth) {
    const t = auth === "user" ? mem.user : auth === "reg" ? mem.reg : auth === "staff" ? mem.staff : mem.admin;
    if (t) headers["Authorization"] = `Bearer ${t}`;
  }
  // Explicit per-call headers (e.g. the WebAuthn Origin the backend derives its
  // rp_id from). Native apps may set Origin, which browsers forbid.
  if (opts.headers) Object.assign(headers, opts.headers);

  let status: number;
  let text: string;

  if (form) {
    // Multipart/file uploads: React Native's fetch + FormData is unreliable on
    // the new architecture ("Network request failed"). XMLHttpRequest streams
    // the body correctly and lets the engine set the multipart boundary, so we
    // use it for every file upload. No AbortController — it breaks the stream.
    try {
      const result = await new Promise<{ status: number; text: string }>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open(method, url);
        Object.entries(headers).forEach(([k, v]) => {
          // Never set Content-Type for FormData — the engine adds the boundary.
          if (v != null && k.toLowerCase() !== "content-type") xhr.setRequestHeader(k, v);
        });
        xhr.timeout = 120000;
        xhr.onload = () => resolve({ status: xhr.status, text: xhr.responseText || "" });
        xhr.onerror = () => reject(new Error("network"));
        xhr.ontimeout = () => reject(new Error("timeout"));
        xhr.send(form as any);
      });
      status = result.status;
      text = result.text;
    } catch {
      throw new ApiError("Upload failed. Check your connection and try again.", 0);
    }
  } else {
    let res: Response;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 60000); // onRender free tier can cold-start slowly
    try {
      res = await fetch(url, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
    } catch {
      throw new ApiError("Couldn't reach the server. It may be waking up — wait a few seconds and try again.", 0);
    } finally {
      clearTimeout(timer);
    }
    if (raw) {
      if (!res.ok) throw new ApiError(`Request failed (${res.status})`, res.status);
      return (await res.blob()) as T;
    }
    status = res.status;
    text = await res.text();
  }

  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }

  if (status === 401 && auth === "user") {
    // Token is stale — drop it so the UI can prompt a fresh sign-in instead of
    // silently showing empty lists.
    tokenStore.setUser(null).catch(() => {});
    onUnauthorized?.();
  }
  if (status < 200 || status >= 300) throw new ApiError(extractDetail(data, `Request failed (${status})`), status);
  return data as T;
}

/** Pings the backend health endpoint. Used by the Settings connection test. */
export async function pingBackend(): Promise<{ ok: boolean; status: number; message: string }> {
  try {
    const res = await fetch(`${API_BASE}/api/v1/homepage`, { method: "GET" });
    // Any HTTP response (even a 4xx) means the server is reachable.
    if (res.status < 500) return { ok: true, status: res.status, message: "Connected — backend is reachable." };
    return { ok: false, status: res.status, message: `Server error (${res.status}). The backend is up but failing.` };
  } catch {
    return { ok: false, status: 0, message: "No response. Check the API address and your connection." };
  }
}

/** Returns a fallback instead of throwing — for optional sections. */
export async function safe<T>(p: Promise<T>, fallback: T): Promise<T> {
  try {
    return await p;
  } catch {
    return fallback;
  }
}

/** Absolute URL for a backend-relative asset path. */
export function assetUrl(p?: string | null): string | undefined {
  if (!p) return undefined;
  // Already-complete URIs pass through untouched — remote URLs, inline data,
  // and local device files (a freshly picked photo). Only a bare server path
  // gets the API base prepended.
  if (/^(https?|data|file|content|blob|ph):/i.test(p)) return p;
  return `${API_BASE}${p.startsWith("/") ? "" : "/"}${p}`;
}

/* ═══════════════════════════════════════════════════════════
   TYPES (from backend schemas)
   ═══════════════════════════════════════════════════════════ */
export type EventItem = {
  _id: string;
  title: string;
  description: string;
  image_url?: string;
  date: string;
  time?: string;
  venue: string;
  capacity?: number;
  price?: number;
  registration_deadline?: string;
  event_status?: "upcoming" | "live" | "completed" | "cancelled";
  registration_enabled?: boolean;
  ticket_enabled?: boolean;
  is_published?: boolean;
  is_visible?: boolean;
  display_order?: number;
};

export type LiveEventItem = {
  _id: string;
  title: string;
  description?: string;
  /** Where the stream actually is — the card must open this, not a list. */
  public_url?: string;
  start_time: string;
  end_time?: string;
  image_url?: string;
  is_published?: boolean;
  is_visible?: boolean;
  display_order?: number;
};

export type BannerItem = {
  _id: string;
  title: string;
  image_url: string;
  description?: string;
  sponsor_name?: string;
  target_url?: string;
  /* Every homepage list carries these; the app honours all three. */
  is_published?: boolean;
  is_visible?: boolean;
  display_order?: number;
  created_at?: string;
};

export type TestimonialItem = {
  _id: string;
  person_name: string;
  role?: string;
  profile_image?: string;
  message: string;
  rating?: number;
  /* Every homepage list carries these; the app honours all three. */
  is_published?: boolean;
  is_visible?: boolean;
  display_order?: number;
  created_at?: string;
};

export type CourseItem = {
  _id: string;
  title: string;
  description: string;
  thumbnail?: string;
  instructor_name: string;
  instructor_info?: string;
  start_date?: string;
  end_date?: string;
  price: number;
  available_seats?: number;
  registered_count?: number;
  enrolled_count?: number;
  registration_start_at?: string;
  registration_end_at?: string;
  course_type?: "course" | "workshop";
  registration_status?: "OPEN" | "CLOSED" | "UPCOMING";
  can_register?: boolean;
  /* Every homepage list carries these; the app honours all three. */
  is_published?: boolean;
  is_visible?: boolean;
  display_order?: number;
  created_at?: string;
};

/** Seats still open — available_seats is the total capacity, not the remainder. */
export function seatsLeft(item: { available_seats?: number; registered_count?: number; enrolled_count?: number }): number | null {
  if (typeof item.available_seats !== "number") return null;
  const taken = Number(item.registered_count ?? item.enrolled_count ?? 0);
  return Math.max(0, item.available_seats - taken);
}

export type TicketTier = {
  _id: string;
  event_id: string;
  type: string;
  category?: string;
  price: number;
  total_quantity: number;
  available: number;
  sale_start?: string;
  sale_end?: string;
  is_visible?: boolean;
  display_order?: number;
};

export type ContestPromotion = {
  _id: string;
  title: string;
  description?: string;
  image_url?: string;
  target_url?: string;
  /** Set when the banner points at a real competition — deep-link to it. */
  competition_id?: string | null;
  /** The banner carries its own poll window, separate from the competition's. */
  voting_start?: string | null;
  voting_end?: string | null;
  /** The admin writes the button label; the app must not invent one. */
  cta_text?: string | null;
  is_published?: boolean;
  is_visible?: boolean;
  display_order?: number;
};

export type HomepagePayload = {
  brand: {
    name?: string;
    logo?: string;
    favicon?: string;
    tagline?: string;
    title?: string;
    description?: string;
  };
  upcoming_events: EventItem[];
  live_events: LiveEventItem[];
  sponsored_banners: BannerItem[];
  testimonials: TestimonialItem[];
  courses: CourseItem[];
  workshops: CourseItem[];
  contest_promotions: ContestPromotion[];
  app_promotion: Record<string, any> | null;
  contact: {
    contact_email?: string;
    contact_phone?: string;
    office_address?: string;
    social_media?: {
      facebook?: string;
      instagram?: string;
      twitter?: string;
      youtube?: string;
      linkedin?: string;
    };
  } | null;
  important_links: { _id: string; title?: string; label?: string; url?: string }[];
};

export type MyTicket = {
  ticket_ref: string;
  booking_id: string;
  booking_ref?: string;
  booking_reference?: string;
  event_id: string;
  ticket_type: string;
  holder_name: string;
  holder_email: string;
  is_checked_in: boolean;
  status?: string;
  admitted_count?: number;
  is_fully_used?: boolean;
  status_display?: string;
  can_download?: boolean;
  issued_at: string;
  /* The API denormalises the event onto each ticket — the website's type
     carries these too, and they are what a ticket shows without a second
     round trip for the event. */
  event_title?: string;
  event_date?: string;
  event_time?: string;
  event_venue?: string;
  event_cover?: string;
  /** What was paid for this pass: the whole booking when it admits several people. */
  price?: number;
  base_price?: number;
  total_amount?: number;
  unit_price?: number;
  quantity?: number;
  /** Every person this one QR admits, in seat order. */
  holder_names?: string[];
  seats?: string[];
  qr_token?: string;
};

/* ═══════════════════════════════════════════════════════════
   USER / PUBLIC API  (frontend)
   ═══════════════════════════════════════════════════════════ */
/** Body extras for `POST /competitions/{id}/vote` (VoteReq). */
export type VoteOpts = {
  source?: "MOBILE_APP" | "WEBSITE";
  round_number?: number;
  is_paid_pack?: boolean;
  payment_reference?: string;
};

/** One configured round, as `/rounds` normalises it. */
export type RoundInfo = {
  round_number: number;
  name?: string;
  description?: string | null;
  status?: "ACTIVE" | "COMPLETED" | "UPCOMING" | string;
  advancing_count?: number | null;
  is_final_round?: boolean;
  start_date?: string | null;
  end_date?: string | null;
  qualified_contestant_count?: number;
};

export type RoundsData = {
  competition_id?: string;
  competition_title?: string;
  current_round?: number;
  total_rounds?: number;
  rounds?: RoundInfo[];
};

export type RoundContestantsData = {
  competition_id?: string;
  competition_title?: string;
  round_number?: number;
  round_name?: string;
  total_contestants?: number;
  contestants?: any[];
};

export type LeaderboardData = {
  ranking_mode?: string;
  is_published?: boolean;
  score_visible_for_public?: boolean;
  category?: string | null;
  categories?: string[];
  leaderboard?: any[];
  category_leaderboards?: Record<string, any[]>;
  // present when the competition runs multiple rounds
  round_number?: number;
  round_name?: string;
  round_status?: string;
  advancing_count?: number | null;
  is_final_round?: boolean;
  rounds?: RoundInfo[];
};

/** A contestant in a live-stage lineup / final lineup row. */
export type StagePerformer = {
  order?: number;
  stage_order?: number;
  venue_entry_number?: number | null;
  registration_id?: string;
  registration_reference?: string;
  participant_name?: string;
  user_name?: string;
  user_email?: string;
  user_photo?: string;
  avatar?: string;
  category?: string;
  division?: string;
  entry_title?: string;
  stage_status?: "NOT_STARTED" | "ON_STAGE" | "COMPLETED" | string;
  is_current_performer?: boolean;
  is_present?: boolean;
  attendance_status?: "PRESENT" | "WAITING_CHECKIN" | string;
  attended_at?: string;
  started_at?: string;
  completed_at?: string;
  is_verified?: boolean;
};

/** `GET /competitions/{id}/live-stage` (alias `/current-performer`). */
export type LiveStageData = {
  competition_id?: string;
  competition_title?: string;
  is_offline?: boolean;
  venue?: string;
  stage_status?: string;
  has_active_performer?: boolean;
  current_performer?: StagePerformer | null;
  previous_performer?: StagePerformer | null;
  total_participants?: number;
  all_registered_count?: number;
  present_count?: number;
  completed_count?: number;
  final_present_lineup?: StagePerformer[];
  categories?: string[];
  lineup?: StagePerformer[];
  updated_at?: string;
};

/** `GET /competitions/{id}/final-participants` (alias `/attendance-list`). */
export type FinalLineup = {
  competition_id?: string;
  competition_title?: string;
  is_offline?: boolean;
  venue?: string;
  total_registered?: number;
  present_count?: number;
  category?: string | null;
  final_participants?: StagePerformer[];
};

/** `GET /share/{event|competition}/{id}?json=true` — ShareLinkResponse. */
export type ShareLinkData = {
  id?: string;
  type?: string;
  item_type?: string;
  title?: string;
  venue?: string;
  date?: string;
  time?: string;
  category?: string;
  categories?: string[];
  image_url?: string;
  page_url?: string;
  share_url?: string;
  direct_action_url?: string;
  ticket_booking_url?: string;
  direct_booking_url?: string;
  registration_url?: string;
  direct_registration_url?: string;
  share_redirect_url?: string;
  action_type?: string;
  share_text?: string;
  social_share_links?: ShareSocialLinks;
};
export type ShareSocialLinks = {
  whatsapp?: string;
  facebook?: string;
  twitter?: string;
  x?: string;
  linkedin?: string;
  telegram?: string;
};

export const publicApi = {
  /* Each v1 call falls back to its /api/public mirror if v1 is unavailable. */
  homepage: () => apiFetch<HomepagePayload>("/api/v1/homepage").catch(() => apiFetch<HomepagePayload>("/api/public/homepage")),
  settings: () => apiFetch<Record<string, any>>("/api/v1/website-settings").catch(() => apiFetch<Record<string, any>>("/api/public/website-settings")),
  upcomingEvents: (p: { skip?: number; limit?: number; search?: string } = {}) =>
    apiFetch<EventItem[]>("/api/v1/events/upcoming", { query: p }).catch(() => apiFetch<EventItem[]>("/api/public/events/upcoming", { query: p })),
  liveEvents: () => apiFetch<LiveEventItem[]>("/api/v1/events/live").catch(() => apiFetch<LiveEventItem[]>("/api/public/events/live")),
  banners: () => apiFetch<BannerItem[]>("/api/v1/banners").catch(() => apiFetch<BannerItem[]>("/api/public/banners")),
  testimonials: () => apiFetch<TestimonialItem[]>("/api/v1/testimonials").catch(() => apiFetch<TestimonialItem[]>("/api/public/testimonials")),
  /* Individual homepage sections (the bundled /homepage already carries these,
     but each is also fetchable on its own; v1 → public fallback). */
  homepageSections: () => apiFetch<any[]>("/api/v1/homepage-sections").catch(() => apiFetch<any[]>("/api/public/homepage-sections")),
  sponsorPopup: () => apiFetch<any>("/api/v1/sponsor-popup").catch(() => apiFetch<any>("/api/public/sponsor-popup")),
  stageMoments: () => apiFetch<any[]>("/api/v1/stage-moments").catch(() => apiFetch<any[]>("/api/public/stage-moments")),
  spotlightSection: () => apiFetch<any>("/api/v1/spotlight-section").catch(() => apiFetch<any>("/api/public/spotlight-section")),
  partnersSection: () => apiFetch<any>("/api/v1/partners-section").catch(() => apiFetch<any>("/api/public/partners-section")),
  upcomingCompetitions: (p: { skip?: number; limit?: number; search?: string } = {}) =>
    apiFetch<any[]>("/api/v1/competitions/upcoming", { query: p }).catch(() => apiFetch<any[]>("/api/public/competitions/upcoming", { query: p })),
  /** Universal share resolver → structured share links + social metadata (json=true). */
  shareEvent: (eventId: string) =>
    apiFetch<ShareLinkData>(`/api/v1/share/event/${encodeURIComponent(eventId)}`, { query: { json: true } })
      .catch(() => apiFetch<ShareLinkData>(`/api/public/share/event/${encodeURIComponent(eventId)}`, { query: { json: true } })),
  shareCompetition: (compId: string) =>
    apiFetch<ShareLinkData>(`/api/v1/share/competition/${encodeURIComponent(compId)}`, { query: { json: true } })
      .catch(() => apiFetch<ShareLinkData>(`/api/public/share/competition/${encodeURIComponent(compId)}`, { query: { json: true } })),
  courses: (p: { skip?: number; limit?: number } = {}) =>
    apiFetch<CourseItem[]>("/api/v1/courses", { query: p }).catch(() => apiFetch<CourseItem[]>("/api/public/courses", { query: p })),
  workshops: (p: { skip?: number; limit?: number } = {}) =>
    apiFetch<CourseItem[]>("/api/v1/workshops", { query: p }).catch(() => apiFetch<CourseItem[]>("/api/public/workshops", { query: p })),
  contestPromotions: () => apiFetch<ContestPromotion[]>("/api/v1/contest-promotions").catch(() => apiFetch<ContestPromotion[]>("/api/public/contest-promotions")),
  appPromotion: () => apiFetch<Record<string, any>>("/api/v1/app-promotion").catch(() => apiFetch<Record<string, any>>("/api/public/app-promotion")),
  contactInfo: () => apiFetch<Record<string, any>>("/api/v1/contact-info").catch(() => apiFetch<Record<string, any>>("/api/public/contact-info")),
  importantLinks: () => apiFetch<any[]>("/api/v1/important-links").catch(() => apiFetch<any[]>("/api/public/important-links")),
  competitions: (p: { skip?: number; limit?: number; search?: string; category?: string } = {}) =>
    apiFetch<any[]>("/api/activities/competitions", { query: { limit: 50, ...p } }),
  /** Real-time provisional standings; optionally one division and/or one round. */
  leaderboard: (id: string, opts: { category?: string; round_number?: number } = {}) =>
    apiFetch<LeaderboardData>(`/api/v1/competitions/${id}/leaderboard`, { query: opts }).catch(() =>
      apiFetch<LeaderboardData>(`/api/public/competitions/${id}/leaderboard`, { query: opts })
    ),
  /** Round progression (Prelims → Semis → Finals) with status + qualified counts. */
  rounds: (id: string) =>
    apiFetch<RoundsData>(`/api/v1/competitions/${id}/rounds`).catch(() =>
      apiFetch<RoundsData>(`/api/public/competitions/${id}/rounds`)
    ),
  /** Contestants qualified into a round (round 1 = everyone registered). */
  roundContestants: (id: string, roundNumber: number, category?: string) =>
    apiFetch<RoundContestantsData>(`/api/v1/competitions/${id}/rounds/${roundNumber}/contestants`, { query: { category } }).catch(() =>
      apiFetch<RoundContestantsData>(`/api/public/competitions/${id}/rounds/${roundNumber}/contestants`, { query: { category } })
    ),
  roundLeaderboard: (id: string, roundNumber: number, category?: string) =>
    apiFetch<{
      competition_id?: string;
      round_number?: number;
      round_name?: string;
      round_status?: string;
      is_final_round?: boolean;
      advancing_count?: number;
      current_active_round?: number;
      total_rounds?: number;
      total_participants?: number;
      is_published?: boolean;
      rounds?: RoundInfo[];
      category?: string;
      categories?: string[];
      leaderboard?: any[];
      category_leaderboards?: Record<string, any[]>;
    }>(`/api/v1/competitions/${id}/rounds/${roundNumber}/leaderboard`, {
      query: category ? { category } : undefined,
    }).catch(() =>
      apiFetch<any>(`/api/public/competitions/${id}/rounds/${roundNumber}/leaderboard`, {
        query: category ? { category } : undefined,
      })
    ),
  verifyCertificate: (token: string) =>
    apiFetch<CertificateVerification>(`/api/public/certificates/verify/${encodeURIComponent(token)}`),
};

/* ─────────────── COMPETE (register / submit / vote) ─────────────── */
export const competeApi = {
  eligibility: (id: string) =>
    apiFetch<{ eligible: boolean; status: string; reason: string }>(`/api/v1/competitions/${id}/eligibility`, { auth: "user" }),
  register: (id: string, rules_accepted = true, payment_method: "ONLINE" | "CASH" = "ONLINE") =>
    apiFetch<any>(`/api/v1/competitions/${id}/register`, { method: "POST", auth: "user", query: { rules_accepted, payment_method } }),
  submit: (
    id: string,
    files: { uri: string; name: string; type: string }[],
    fieldNames: string[],
    meta: { title?: string; description?: string } = {}
  ) => {
    const fd = new FormData();
    files.forEach((f) => fd.append("files", { uri: f.uri, name: f.name, type: f.type } as any));
    // JSON keeps field names that contain commas intact (the backend reads both)
    fd.append("field_names", JSON.stringify(fieldNames));
    if (meta.title?.trim()) fd.append("title", meta.title.trim());
    if (meta.description?.trim()) fd.append("description", meta.description.trim());
    return apiFetch<any>(`/api/v1/competitions/${id}/submissions`, { method: "POST", auth: "user", form: fd });
  },
  /**
   * Audience vote. `source: "MOBILE_APP"` is what the backend weights as an app
   * vote (anything else counts as a website vote). `round_number` defaults to
   * the active round server-side.
   */
  vote: (id: string, participant_id: string, opts: VoteOpts = {}) =>
    apiFetch<{ message?: string; round_number?: number }>(`/api/v1/competitions/${id}/vote`, {
      method: "POST",
      auth: "user",
      body: { participant_id, source: "MOBILE_APP", is_paid_pack: false, ...opts },
    }),

  /** Single competition, including whether this member is already entered. */
  detail: (id: string) => apiFetch<any>(`/api/v1/competitions/${id}`, { auth: "user" }),

  /** This member's registration + submission status for one competition. */
  myRegistration: (id: string) => apiFetch<any>(`/api/v1/competitions/${id}/my-registration`, { auth: "user" }),

  /** The live on-stage state (current performer, standings) for a running competition. */
  liveStage: (id: string) => apiFetch<LiveStageData>(`/api/v1/competitions/${id}/live-stage`, { auth: "user" }),

  /** Official, published results — the authoritative v1 view, public fallback. */
  results: (id: string, category?: string) =>
    apiFetch<any>(`/api/v1/competitions/${id}/results`, { auth: "user", query: { category } }).catch(() =>
      apiFetch<any>(`/api/public/competitions/${id}/results`, { query: { category } })
    ),
  /** Standings — v1 when signed in, public otherwise. */
  leaderboard: (id: string, opts: { category?: string; round_number?: number } = {}) =>
    apiFetch<LeaderboardData>(`/api/v1/competitions/${id}/leaderboard`, { auth: "user", query: opts }).catch(() =>
      apiFetch<LeaderboardData>(`/api/public/competitions/${id}/leaderboard`, { query: opts })
    ),

  /** Paid entries settle through Razorpay like everything else. */
  verifyPayment: (id: string, body: {
    order_reference?: string;
    registration_reference?: string;
    razorpay_order_id: string;
    razorpay_payment_id: string;
    razorpay_signature: string;
  }) => apiFetch<any>(`/api/v1/competitions/${id}/verify-payment`, { method: "POST", auth: "user", body }),

  /** All published competitions grouped by category. */
  byCategory: () => apiFetch<any>("/api/v1/competitions/by-category", { query: { limit: 200 } }),

  /** Shareable deep-link + pre-composed text + social share links. */
  share: (id: string) => apiFetch<{
    share_url?: string; page_url?: string; registration_url?: string; share_text?: string;
    image_url?: string; title?: string;
    social_share_links?: { whatsapp?: string; facebook?: string; twitter?: string; linkedin?: string; telegram?: string };
    [k: string]: any;
  }>(`/api/v1/competitions/${id}/share`),

  /** Authoritative real-time registration window + capacity + is-open-now. */
  registrationStatus: (id: string) => apiFetch<any>(`/api/v1/competitions/${id}/registration-status`),

  /** Eligibility for a specific category (age/DOB aware). */
  categoryEligibility: (id: string, category: string, date_of_birth?: string) =>
    apiFetch<{ eligible: boolean; status?: string; reason?: string }>(
      `/api/v1/competitions/${id}/categories/${encodeURIComponent(category)}/eligibility`,
      { auth: "user", query: { category, ...(date_of_birth ? { date_of_birth } : {}) } }
    ),

  /** Register in a specific category — idempotent, with age/fee/cash safety. */
  registerInCategory: (id: string, category: string, opts: { rules_accepted?: boolean; payment_method?: "ONLINE" | "CASH"; date_of_birth?: string; idempotencyKey?: string } = {}) =>
    apiFetch<any>(`/api/v1/competitions/${id}/categories/${encodeURIComponent(category)}/register`, {
      method: "POST", auth: "user",
      query: {
        rules_accepted: opts.rules_accepted ?? true,
        payment_method: opts.payment_method ?? "ONLINE",
        category,
        ...(opts.date_of_birth ? { date_of_birth: opts.date_of_birth } : {}),
      },
      headers: { "Idempotency-Key": opts.idempotencyKey || `reg:${id}:${category}` },
    }),
};

/** Public competition feeds — readable without signing in. */
/** One published entry in a competition's public gallery. */
export type GalleryEntry = {
  submission_id: string;
  participant_id: string;
  name: string;
  profile_photo?: string;
  is_verified?: boolean;
  category?: string;
  title?: string | null;
  description?: string | null;
  media_type?: "image" | "video" | "youtube" | "audio" | "file" | "none" | string;
  media_files?: { label: string; url: string; media_type: string }[];
  image_urls?: string[];
  primary_image_url?: string;
  video_url?: string | null;
  youtube_url?: string | null;
  audio_url?: string | null;
  audience_votes: number;
  vote_count?: number;
  has_voted?: boolean;
  rank?: number;
  submitted_at?: string;
};

export type GalleryData = {
  competition_id: string;
  competition_title?: string;
  submissions_published: boolean;
  can_view_gallery: boolean;
  audience_voting_enabled: boolean;
  judge_scoring_enabled?: boolean;
  voting_status?: string;
  voting_starts_at?: string | null;
  voting_ends_at?: string | null;
  voting_remaining_seconds?: number | null;
  can_vote: boolean;
  can_user_vote: boolean;
  total_submissions: number;
  total_votes: number;
  submissions: GalleryEntry[];
  message?: string;
};

export const publicCompetitionsApi = {
  detail: (id: string) => apiFetch<any>(`/api/activities/competitions/${id}`),
  leaderboard: (id: string, opts: { category?: string; round_number?: number } = {}) =>
    apiFetch<LeaderboardData>(`/api/public/competitions/${id}/leaderboard`, { query: opts }),
  rounds: (id: string) => apiFetch<RoundsData>(`/api/public/competitions/${id}/rounds`),
  roundLeaderboard: (id: string, roundNumber: number, category?: string) =>
    apiFetch<any>(`/api/public/competitions/${id}/rounds/${roundNumber}/leaderboard`, { query: { category } }),
  roundContestants: (id: string, roundNumber: number, category?: string) =>
    apiFetch<RoundContestantsData>(`/api/public/competitions/${id}/rounds/${roundNumber}/contestants`, { query: { category } }),
  currentPerformer: (id: string) => apiFetch<LiveStageData>(`/api/public/competitions/${id}/current-performer`),
  results: (id: string, category?: string) => apiFetch<any>(`/api/public/competitions/${id}/results`, { query: { category } }),
  /**
   * Official final lineup — only contestants checked in PRESENT at the venue,
   * in arrival order (`/final-participants`, alias `/attendance-list`).
   */
  finalParticipants: (id: string, category?: string) =>
    apiFetch<FinalLineup>(`/api/v1/competitions/${id}/final-participants`, { query: { category } }).catch(() =>
      apiFetch<FinalLineup>(`/api/public/competitions/${id}/attendance-list`, { query: { category } })
    ),
  /**
   * Published entries (artworks / videos) with live vote counts. Sent with the
   * member's token when signed in so `has_voted` / `can_user_vote` are theirs.
   */
  gallery: (id: string, q: { category?: string; search?: string; sort_by?: "votes" | "recent" | "name"; limit?: number } = {}) =>
    apiFetch<GalleryData>(`/api/v1/competitions/${id}/gallery`, { auth: "user", query: { limit: 300, ...q } }).catch(() =>
      apiFetch<GalleryData>(`/api/public/competitions/${id}/gallery`, { auth: "user", query: { limit: 300, ...q } })
    ),
  feedbacks: (id: string, submissionId: string) =>
    apiFetch<any>(`/api/v1/competitions/${id}/contestants/${submissionId}/feedbacks`, { auth: "user" }).catch(() =>
      apiFetch<any>(`/api/public/competitions/${id}/contestants/${submissionId}/feedbacks`)
    ),
  vote: (id: string, body: { participant_id: string } & VoteOpts) =>
    apiFetch<{ message?: string; round_number?: number }>(`/api/public/competitions/${id}/vote`, {
      method: "POST",
      auth: "user",
      body: { source: "MOBILE_APP", is_paid_pack: false, ...body },
    }),
  liveVoting: () =>
    apiFetch<any>("/api/v1/users/me/home/live-voting", { auth: "user" }).catch(() =>
      apiFetch<any>("/api/public/users/me/home/live-voting", { auth: "user" })
    ),
  /** Public live-stage snapshot — readable without signing in. */
  liveStage: (id: string) => apiFetch<LiveStageData>(`/api/public/competitions/${id}/live-stage`),
};

/** Homepage featured tiles — the admin-curated promo grid. */
/* ─────────────── LIVE (public, no auth) ───────────────
   `/api/v1/live/*`, mirrored at `/api/public/live/*`. Live events never carry
   the private `stream_url` — only `public_url`. */

export type LivePhase = "LIVE" | "VOTING" | "JUDGING" | "UPCOMING" | "ENDED" | "UNKNOWN" | string;

/** A broadcast row from `/live/events` (the CMS LiveEvent, private fields stripped). */
export type LiveBroadcast = LiveEventItem & {
  scheduled_start?: string;
  scheduled_end?: string;
};

/** A running competition from `/live/competitions`, with the server's live flags. */
export type LiveCompetition = {
  _id: string;
  title?: string;
  name?: string;
  description?: string;
  category?: string;
  image_url?: string;
  banner_url?: string;
  prize?: string;
  venue?: string;
  start_date?: string;
  end_date?: string;
  submission_deadline?: string;
  voting_status?: string;
  judging_status?: string;
  audience_voting_enabled?: boolean;
  judge_scoring_enabled?: boolean;
  is_offline?: boolean;
  event_mode?: string;
  current_round?: number;
  live_phase?: LivePhase;
  registration_open?: boolean;
  can_register?: boolean;
  registration_status?: string;
  registration_reason?: string;
  submissions_open?: boolean;
  [k: string]: any;
};

export type LiveCompetitionDetail = LiveCompetition & {
  live_stats?: { total_registrations?: number; total_submissions?: number; total_audience_votes?: number };
  live_stage?: { stage_status?: string; current_performer?: StagePerformer | null; [k: string]: any };
};

export type LiveFeed = {
  timestamp?: string;
  live_events: LiveBroadcast[];
  live_events_count: number;
  live_competitions: LiveCompetition[];
  live_competitions_count: number;
  total_live: number;
};

export type LiveSummary = {
  timestamp?: string;
  live_events_count: number;
  live_competitions_count: number;
  voting_open_count: number;
  total_live: number;
};

export type Paged<T> = { items: T[]; count: number; total: number; skip: number; limit: number };

export type LiveCompetitionFilters = {
  category?: string;
  voting_open?: boolean;
  judging_open?: boolean;
  skip?: number;
  limit?: number;
};

/** v1 first, the public mirror if v1 isn't reachable. */
const live = <T,>(path: string, query?: Record<string, any>) =>
  apiFetch<T>(`/api/v1/live${path}`, { query }).catch(() => apiFetch<T>(`/api/public/live${path}`, { query }));

export const liveApi = {
  /** Everything on air right now — broadcasts + running competitions. */
  feed: () => live<LiveFeed>("/feed"),
  /** Light counts for badges ("3 live now"). */
  summary: () => live<LiveSummary>("/summary"),
  events: (p: { skip?: number; limit?: number } = {}) => live<Paged<LiveBroadcast>>("/events", p),
  event: (id: string) => live<LiveBroadcast>(`/events/${encodeURIComponent(id)}`),
  competitions: (f: LiveCompetitionFilters = {}) => live<Paged<LiveCompetition>>("/competitions", f),
  /** 404s when the competition hasn't started, or ended with results out. */
  competition: (id: string) => live<LiveCompetitionDetail>(`/competitions/${encodeURIComponent(id)}`),
  stage: (id: string) =>
    live<LiveStageData>(`/competitions/${encodeURIComponent(id)}/live-stage`).catch(() =>
      live<LiveStageData>(`/competitions/${encodeURIComponent(id)}/current-performer`)
    ),
};

/** `GET /api/public/certificates/verify/{token}` */
export type CertificateVerification = {
  verification_status: "VALID" | "REVOKED" | "NOT_FOUND";
  status?: string;
  message?: string;
  certificate_id?: string;
  certificate_type?: string;
  participant_name?: string;
  activity_title?: string;
  activity_type?: string;
  rank?: number | string;
  award_title?: string;
  issue_date?: string;
  revocation_reason?: string;
};

export const featuredApi = {
  tiles: () => apiFetch<any[]>("/api/v1/featured-tiles").catch(() => apiFetch<any[]>("/api/public/featured-tiles")),
};

/* ─────────────── SHOP (merchandise) ─────────────── */
export const shopApi = {
  products: (p: { skip?: number; limit?: number; search?: string; category?: string } = {}) =>
    apiFetch<any[]>("/api/merchandise/products", { query: { limit: 60, ...p } }),
  product: (id: string) => apiFetch<any>(`/api/merchandise/products/${id}`),
  categories: () => apiFetch<any[]>("/api/merchandise/categories"),
  createOrder: (payload: { items: { product_id: string; variant_id?: string; quantity: number }[]; shipping_address: Record<string, string> }) =>
    apiFetch<any>("/api/merchandise/orders", { method: "POST", auth: "user", body: payload }),
  verifyPayment: (body: {
    order_number: string;
    razorpay_order_id: string;
    razorpay_payment_id: string;
    razorpay_signature: string;
  }) => apiFetch<any>("/api/merchandise/orders/verify-payment", { method: "POST", auth: "user", body }),

  /* Order history and fulfilment tracking */
  myOrders: (p: { limit?: number; skip?: number } = {}) =>
    apiFetch<any>("/api/merchandise/orders", { auth: "user", query: { limit: 50, ...p } }),
  order: (orderId: string) => apiFetch<any>(`/api/merchandise/orders/${orderId}`, { auth: "user" }),
  orderTracking: (orderId: string) => apiFetch<any>(`/api/merchandise/orders/${orderId}/tracking`, { auth: "user" }),
  /** Absolute URL of the authoritative Tax Invoice PDF — fetch with the user's
   * Bearer token in the Authorization header (never put the token in the URL). */
  invoiceUrl: (orderId: string, download = true) =>
    `${getApiBase()}/api/merchandise/orders/${encodeURIComponent(orderId)}/invoice.pdf${download ? "?download=true" : ""}`,
  cancelOrder: (orderId: string, reason?: string) =>
    apiFetch<any>(`/api/merchandise/orders/${orderId}/cancel`, { method: "POST", auth: "user", body: { reason } }),
};

/* ─────────────── VIP PASSES (user) ───────────────
   Every VIP pass is PAID. Booking reserves capacity and opens a gateway order
   (`payment_details.checkout_data`); the pass is only issued once the payment
   is verified (`/vip/verify-payment`) or the gateway webhook lands. */

export type VipCapacity = {
  total_capacity: number;
  booked_count: number;
  confirmed_count: number;
  pending_payment_count: number;
  available_count: number;
  sold_out: boolean;
  booking_open: boolean;
};

export type VipConfig = {
  _id?: string;
  id?: string;
  event_id: string;
  event_title?: string;
  name: string;
  category?: string;
  description?: string;
  price: number;
  currency?: string;
  capacity?: VipCapacity;
  booking_start?: string;
  booking_end?: string;
  validity_start?: string;
  validity_end?: string;
  max_passes_per_user?: number;
  access_areas?: string[];
  entry_policy?: "SINGLE_ENTRY" | "ALLOW_REENTRY" | string;
  reentry_cooldown_minutes?: number;
  max_entries?: number | null;
  reservation_expiry_minutes?: number;
  is_enabled?: boolean;
  cancellation_policy?: string;
};

export type VipBookingStatus =
  | "PENDING_PAYMENT" | "CONFIRMED" | "CANCELLED" | "EXPIRED" | "PAYMENT_FAILED" | "REFUND_PENDING" | "REFUNDED";

export type VipPaymentDetails = {
  provider?: string;
  provider_order_id?: string;
  amount?: number;
  currency?: string;
  /** CREATED, or PENDING_CONFIGURATION when the server has no gateway keys. */
  status?: string;
  payment_url?: string | null;
  checkout_data?: {
    key?: string;
    amount?: number; // paise
    currency?: string;
    order_id?: string;
    name?: string;
    description?: string;
    prefill?: { email?: string };
    booking_reference?: string;
  };
  message?: string;
};

export type VipBooking = {
  _id?: string;
  booking_id: string;
  booking_reference: string;
  event_id: string;
  event_title?: string;
  configuration_id: string;
  pass_name: string;
  category?: string;
  quantity: number;
  unit_price: number;
  total_amount: number;
  currency: string;
  holder_names?: string[];
  booking_status: VipBookingStatus | string;
  payment_status: string;
  payment_reference?: string | null;
  user_email: string;
  idempotency_key?: string | null;
  expires_at?: string | null;
  booked_at: string;
  payment_details?: VipPaymentDetails | null;
  issued_pass_ids: string[];
  capacity?: VipCapacity;
};

export type VipPass = {
  _id?: string;
  pass_id: string;
  pass_reference: string;
  booking_id?: string;
  booking_reference?: string;
  event_id: string;
  event_title?: string;
  configuration_id: string;
  category?: string;
  pass_name: string;
  user_email: string;
  holder_name: string;
  status: "VALID" | "REVOKED" | "EXPIRED" | "CANCELLED" | string;
  issued_at: string;
  validity_start?: string;
  validity_end?: string;
  access_areas?: string[];
  entry_policy?: string;
  entries_count?: number;
  max_entries?: number | null;
  last_entry_at?: string | null;
  qr_token?: string | null;
  qr_image_base64?: string | null;
  revocation_reason?: string | null;
  revoked_at?: string | null;
};

export type VipPassQr = Pick<
  VipPass,
  "pass_id" | "pass_reference" | "holder_name" | "event_title" | "pass_name" | "status" | "qr_token" | "qr_image_base64" | "access_areas" | "validity_start" | "validity_end"
>;

export const userVipApi = {
  /** Enabled VIP configurations for an event, with live capacity. */
  forEvent: (eventId: string) => apiFetch<VipConfig[]>(`/api/events/${encodeURIComponent(eventId)}/vip-passes`),
  config: (eventId: string, configId: string) =>
    apiFetch<VipConfig>(`/api/events/${encodeURIComponent(eventId)}/vip-passes/${encodeURIComponent(configId)}`),
  /**
   * Reserve + open a payment order. Re-sending the same `idempotency_key`
   * returns the still-pending booking with a fresh order instead of a duplicate.
   */
  book: (eventId: string, configId: string, body: { quantity: number; holder_names?: string[]; idempotency_key?: string }) =>
    apiFetch<VipBooking>(`/api/events/${encodeURIComponent(eventId)}/vip-passes/${encodeURIComponent(configId)}/book`, {
      method: "POST",
      auth: "user",
      body,
    }),

  /* What the signed-in member owns. */
  myBookings: (q?: { limit?: number; skip?: number }) =>
    apiFetch<{ total: number; skip: number; limit: number; bookings: VipBooking[] }>("/api/users/me/vip-bookings", {
      auth: "user",
      query: { limit: 50, ...q },
    }),
  myBooking: (bookingId: string) => apiFetch<VipBooking>(`/api/users/me/vip-bookings/${encodeURIComponent(bookingId)}`, { auth: "user" }),
  myPasses: (q?: { limit?: number; skip?: number }) =>
    apiFetch<{ total: number; skip: number; limit: number; passes: VipPass[] }>("/api/users/me/vip-passes", {
      auth: "user",
      query: { limit: 50, ...q },
    }),
  myPass: (passId: string) => apiFetch<VipPass>(`/api/users/me/vip-passes/${encodeURIComponent(passId)}`, { auth: "user" }),
  /** The gate QR — image (base64) and/or token — for the pass owner only. */
  passQr: (passId: string) => apiFetch<VipPassQr>(`/api/users/me/vip-passes/${encodeURIComponent(passId)}/qr`, { auth: "user" }),

  /** VIP checkout has its own verifier, separate from ticket bookings. */
  verifyPayment: (body: {
    booking_reference: string;
    razorpay_order_id: string;
    razorpay_payment_id: string;
    razorpay_signature: string;
  }) =>
    apiFetch<{ status: string; booking_reference: string; passes_issued_count: number; issued_pass_ids: string[] }>(
      "/api/vip/verify-payment",
      { method: "POST", auth: "user", body }
    ),
};

export const activitiesApi = {
  events: (p: { skip?: number; limit?: number; search?: string } = {}) =>
    apiFetch<EventItem[]>("/api/activities/events", { query: p }),
  tickets: (event_id: string, p: { skip?: number; limit?: number } = {}) =>
    apiFetch<TicketTier[]>("/api/activities/tickets", {
      query: { event_id, limit: p.limit ?? 20, skip: p.skip ?? 0 },
    }),
  /** One event, fresh (categories with price / capacity drive the seat map). */
  eventById: (id: string) => apiFetch<any>(`/api/activities/events/${encodeURIComponent(id)}`),
  /** Seats that are booked, pending or held by someone else (`hold_token` excludes your own holds). */
  bookedSeats: (id: string, hold_token?: string) =>
    apiFetch<{ event_id: string; booked_seats: string[]; count: number }>(`/api/activities/events/${encodeURIComponent(id)}/booked-seats`, {
      query: hold_token ? { hold_token } : undefined,
    }),
  /** Reserve seats for 5 minutes while the buyer checks out (replaces this token's previous hold). */
  holdSeats: (id: string, body: { seats: string[]; hold_token: string; user_email?: string }) =>
    apiFetch<{ success: boolean; hold_token: string; held_seats: string[]; expires_in: number; expires_at: string }>(
      `/api/activities/events/${encodeURIComponent(id)}/hold-seats`,
      { method: "POST", body }
    ),
  releaseSeats: (id: string, body: { hold_token: string; seats?: string[] }) =>
    apiFetch<{ success: boolean; released_count: number }>(`/api/activities/events/${encodeURIComponent(id)}/release-seats`, { method: "POST", body }),
  /** Social proof: confirmed bookers count + the latest few (first name + photo only). */
  bookedBy: (id: string, limit = 3) =>
    apiFetch<{ event_id: string; count: number; people: { first_name: string; avatar_url?: string | null }[] }>(
      `/api/activities/events/${encodeURIComponent(id)}/booked-by`,
      { query: { limit } }
    ),
  competitions: (p: { skip?: number; limit?: number; search?: string; category?: string } = {}) =>
    apiFetch<any[]>("/api/activities/competitions", { query: p }),
  merchandise: (p: { skip?: number; limit?: number; search?: string } = {}) =>
    apiFetch<any[]>("/api/activities/merchandise", { query: p }),
  /** Activities courses feed (paginated + search), per the activities API. */
  courses: (p: { skip?: number; limit?: number; search?: string } = {}) =>
    apiFetch<any[]>("/api/activities/courses", { query: p }),
};

export const authApi = {
  registerStep1: (email: string, referral_code?: string) =>
    apiFetch<any>("/api/auth/register/step1", { method: "POST", body: { email, referral_code } }),
  registerStep2: (email: string, otp: string) =>
    apiFetch<any>("/api/auth/register/step2", { method: "POST", body: { email, otp } }),
  registerStep3: (form: FormData) =>
    apiFetch<any>("/api/auth/register/step3", { method: "POST", form, auth: "reg" }),
  login: (email: string, password: string) =>
    apiFetch<{ access_token: string; token_type: string }>("/api/auth/login", {
      method: "POST",
      body: { email, password },
    }),
  googleLogin: (id_token: string, referral_code?: string) =>
    apiFetch<{
      access_token: string;
      token_type: string;
      is_new_user?: boolean;
      requires_profile_completion?: boolean;
      prompt_profile_form?: boolean;
    }>("/api/auth/google-login", {
      method: "POST",
      body: { id_token, referral_code },
    }),
  me: () => apiFetch<any>("/api/auth/me", { auth: "user" }),

  /** Whether the signed-in member still owes mandatory profile details. */
  status: () => apiFetch<{ profile_complete?: boolean; needs_profile?: boolean; missing_fields?: string[]; [k: string]: any }>("/api/auth/status", { auth: "user" }),

  /** Finish the mandatory onboarding. JSON variant; `form` when a photo is attached. */
  completeProfile: (body: {
    name?: string; phone_number?: string; date_of_birth?: string; address?: string;
    parent_phone_number?: string; profile_photo?: string; password?: string;
  }) => apiFetch<any>("/api/auth/complete-profile-json", { method: "POST", body, auth: "user" }),
  completeProfileForm: (form: FormData) => apiFetch<any>("/api/auth/complete-profile", { method: "POST", form, auth: "user" }),

  /* Forgot-password: request an OTP, verify it for a reset token, then set the
     new password with that token. Mirrors the website's four-step flow. */
  forgotRequest: (email: string) =>
    apiFetch<{ message: string }>("/api/auth/forgot-password/request", { method: "POST", body: { email } }),
  forgotVerifyOtp: (email: string, otp: string) =>
    apiFetch<{ reset_token: string; message?: string }>("/api/auth/forgot-password/verify-otp", { method: "POST", body: { email, otp } }),
  forgotReset: (reset_token: string, new_password: string, confirm_password: string) =>
    apiFetch<{ message: string }>("/api/auth/forgot-password/reset-password", { method: "POST", body: { reset_token, new_password, confirm_password } }),
  /** One-shot reset: email + OTP + new password together — the flow the website ships. */
  forgotConfirm: (email: string, otp: string, new_password: string, confirm_password: string) =>
    apiFetch<{ message: string; success?: boolean }>("/api/auth/forgot-password/confirm", { method: "POST", body: { email, otp, new_password, confirm_password } }),
};

/** A registered passkey (WebAuthn credential). Server shapes vary, so loose. */
export type PasskeyCredential = {
  id?: string;
  credential_id?: string;
  _id?: string;
  name?: string;
  device_name?: string;
  device?: string;
  created_at?: string;
  last_used_at?: string;
  [k: string]: any;
};

/**
 * Passkey (WebAuthn) endpoints. Login is options → native authenticator →
 * verify; the credential routes list and revoke saved passkeys.
 */
const WEBAUTHN_HEADERS = { Origin: WEBAUTHN_ORIGIN };

export const passkeyApi = {
  /* Register (a signed-in user adds a passkey on this device). */
  registerOptions: () => apiFetch<any>("/api/auth/passkey/register/options", { method: "POST", auth: "user", headers: WEBAUTHN_HEADERS }),
  registerVerify: (attestation: Record<string, any>) =>
    apiFetch<any>("/api/auth/passkey/register/verify", { method: "POST", body: attestation, auth: "user", headers: WEBAUTHN_HEADERS }),
  /* Login (usernameless, discoverable credential). */
  loginOptions: () => apiFetch<any>("/api/auth/passkey/login/options", { method: "POST", headers: WEBAUTHN_HEADERS }),
  loginVerify: (assertion: Record<string, any>) =>
    apiFetch<{ access_token?: string; token_type?: string; [k: string]: any }>("/api/auth/passkey/login/verify", { method: "POST", body: assertion, headers: WEBAUTHN_HEADERS }),
  /* Manage saved passkeys. */
  listCredentials: () => apiFetch<PasskeyCredential[]>("/api/auth/passkey/credentials", { auth: "user" }),
  deleteCredential: (credentialId: string) =>
    apiFetch<any>(`/api/auth/passkey/credentials/${encodeURIComponent(credentialId)}`, { method: "DELETE", auth: "user" }),
};

export const profileApi = {
  get: () => apiFetch<any>("/api/profile/me", { auth: "user" }),
  update: (body: any) => apiFetch<any>("/api/profile/me", { method: "PUT", body, auth: "user" }),
  /** Multipart variant, for when a profile photo is part of the change. */
  updateForm: (form: FormData) => apiFetch<any>("/api/profile/me", { method: "PUT", form, auth: "user" }),
  dashboard: () => apiFetch<any>("/api/profile/dashboard", { auth: "user" }),
  /** JSON profile-complete / update (alt to authApi.completeProfile). */
  complete: (body: { name?: string; phone_number?: string | number; date_of_birth?: string; address?: string; parent_phone_number?: string | number }) =>
    apiFetch<any>("/api/profile/complete", { method: "POST", body, auth: "user" }),
  /** Registered + booked events, flat list + category-wise grouping. */
  myEvents: () => apiFetch<any>("/api/profile/my-events", { auth: "user" }),
  /** Registered competitions, flat list + category-wise grouping. */
  myCompetitions: () => apiFetch<any>("/api/profile/my-competitions", { auth: "user" }),
};

export const bookingsApi = {
  create: (body: {
    event_id: string;
    ticket_id?: string;
    category?: string;
    quantity: number;
    holder_names?: string[];
    /** Seat ids from the seat map, e.g. "A-01". */
    seats?: string[];
    payment_method?: "ONLINE" | "CASH";
  }) => apiFetch<any>("/api/bookings/", { method: "POST", body, auth: "user" }),
  my: () => apiFetch<any[]>("/api/bookings/my", { auth: "user", query: { limit: 200 } }),
  cancel: (booking_id: string) => apiFetch<any>(`/api/bookings/${booking_id}/cancel`, { method: "POST", auth: "user" }),
  /** Release an unpaid online checkout (Razorpay closed / failed). If the payment
   *  was captured meanwhile the server says `confirmed: true` instead of cancelling. */
  cancelPending: (booking_id: string) =>
    apiFetch<{ status: string; cancelled: boolean; confirmed: boolean; booking_reference?: string; released_seats?: string[] }>(
      `/api/bookings/${encodeURIComponent(booking_id)}/cancel-pending`,
      { method: "POST", auth: "user" }
    ),
  myTickets: () => apiFetch<MyTicket[]>("/api/bookings/my-tickets", { auth: "user", query: { limit: 200 } }),
  ticketQr: (ticket_ref: string) => apiFetch<any>(`/api/bookings/tickets/${ticket_ref}/qr`, { auth: "user" }),
  /** Re-send (or send) the admission pass + QR to the attendee's email inbox. */
  sendTicketEmail: (ticket_ref: string) =>
    apiFetch<any>(`/api/bookings/tickets/${encodeURIComponent(ticket_ref)}/send-email`, { method: "POST", auth: "user" }),
  /** Signed "Add to Google Wallet" link for one of the caller's tickets (503 until the server has Wallet set up). */
  googleWallet: (ticket_ref: string) =>
    apiFetch<{ save_url: string }>(`/api/bookings/tickets/${encodeURIComponent(ticket_ref)}/google-wallet`, { auth: "user" }),
};

/* ─────────────── RAZORPAY WEBHOOK (health only) ───────────────
   POST /razorpay/webhook and POST /api/razorpay/webhook are for Razorpay's
   servers: every call is HMAC-signed with the webhook secret, which must never
   ship in the app — so the app never calls them. The GETs are health pings an
   admin can use to confirm the URL Razorpay posts to is reachable. */
export type WebhookStatus = { status?: string; service?: string; message?: string };

export const razorpayWebhookApi = {
  /** The two URLs Razorpay can be pointed at (root, and under /api). */
  urls: () => ({ root: `${getApiBase()}/razorpay/webhook`, api: `${getApiBase()}/api/razorpay/webhook` }),
  statusRoot: () => apiFetch<WebhookStatus>("/razorpay/webhook"),
  statusApi: () => apiFetch<WebhookStatus>("/api/razorpay/webhook"),
};

export const paymentsApi = {
  createOrder: (booking_id: string) => apiFetch<any>(`/api/payments/create-order/${booking_id}`, { method: "POST", auth: "user" }),
  verifyRazorpay: (body: {
    booking_id: string;
    razorpay_order_id: string;
    razorpay_payment_id: string;
    razorpay_signature: string;
  }) => apiFetch<any>("/api/payments/verify-razorpay", { method: "POST", body, auth: "user" }),

  /** Cash-on-Spot / test settlement — the backend marks the booking paid without a gateway. */
  verifyMock: (booking_id: string, body?: { transaction_id?: string; status?: string }) =>
    apiFetch<any>(`/api/payments/verify-mock/${booking_id}`, {
      method: "POST",
      body: {
        status: body?.status || "success",
        transaction_id: body?.transaction_id || `mock_${Date.now()}`,
      },
      auth: "user",
    }),

  /** On-demand reconciliation — recovers payments captured at Razorpay but not
   * yet marked confirmed (e.g. the app closed before verify, or the webhook was
   * delayed). The server inspects pending orders and settles the captured ones. */
  reconcilePending: () => apiFetch<any>("/api/payments/reconcile-pending", { method: "POST", auth: "user" }),
};

export type RegistrationCreate = {
  activity_id: string;
  activity_type: "event" | "competition" | "course" | "workshop" | string;
  category?: string;
  coins_to_use?: number;
  order_reference?: string;
  payment_method?: "ONLINE" | "CASH";
};

export const registrationsApi = {
  /** Register for an event / competition / course (optionally spending coins). */
  create: (body: RegistrationCreate) => apiFetch<any>("/api/registrations/", { method: "POST", body, auth: "user" }),
  /** Cancel a registration by its registration_id. */
  remove: (id: string) => apiFetch<any>(`/api/registrations/${encodeURIComponent(id)}`, { method: "DELETE", auth: "user" }),
  /** Verify the Razorpay signature for a paid registration → marks it CONFIRMED. */
  verifyPayment: (body: { order_reference: string; razorpay_order_id: string; razorpay_payment_id: string; razorpay_signature: string }) =>
    apiFetch<any>("/api/registrations/verify-payment", { method: "POST", body, auth: "user" }),
};

export const extrasApi = {
  /** Register this phone's FCM token so the backend can push to it (upserts). */
  registerDevice: (body: { provider_token: string; platform: "ANDROID" | "IOS" | "WEB"; app_identifier?: string; device_label?: string }) =>
    apiFetch<{ id: string; platform: string; is_active: boolean }>("/api/notifications/devices", { method: "POST", auth: "user", body }),
  devices: () => apiFetch<{ devices: any[]; total: number }>("/api/notifications/devices", { auth: "user" }),
  /** Deactivate this phone's token (on logout). */
  unregisterDevice: (deviceId: string) =>
    apiFetch<any>(`/api/notifications/devices/${encodeURIComponent(deviceId)}`, { method: "DELETE", auth: "user" }),
  notifications: () => apiFetch<any>("/api/notifications/", { auth: "user" }),
  notificationList: (p: { is_read?: boolean; notification_type?: string; page?: number; page_size?: number } = {}) =>
    apiFetch<any>("/api/notifications/", { auth: "user", query: { page: 1, page_size: 30, ...p } }),
  unreadCount: () => apiFetch<{ unread_count: number }>("/api/notifications/unread-count", { auth: "user" }),
  notification: (id: string) => apiFetch<any>(`/api/notifications/${encodeURIComponent(id)}`, { auth: "user" }),
  deleteNotification: (id: string) =>
    apiFetch<{ success?: boolean; modified_count?: number; message?: string }>(`/api/notifications/${encodeURIComponent(id)}`, { method: "DELETE", auth: "user" }),
  markRead: (id: string) => apiFetch<any>(`/api/notifications/${encodeURIComponent(id)}/read`, { method: "PATCH", auth: "user" }),
  markUnread: (id: string) => apiFetch<any>(`/api/notifications/${encodeURIComponent(id)}/unread`, { method: "PATCH", auth: "user" }),
  markAllRead: () => apiFetch<any>("/api/notifications/read-all", { method: "PATCH", auth: "user" }),
  notificationPrefs: () => apiFetch<any>("/api/notifications/preferences", { auth: "user" }),
  updateNotificationPrefs: (body: Record<string, boolean>) =>
    apiFetch<any>("/api/notifications/preferences", { method: "PATCH", auth: "user", body }),
  myCertificates: () => apiFetch<any>("/api/users/me/certificates", { auth: "user" }),
  certificate: (id: string) => apiFetch<any>(`/api/users/me/certificates/${encodeURIComponent(id)}`, { auth: "user" }),
  /** Social share metadata + preview link for a certificate. */
  certificateShare: (id: string) => apiFetch<any>(`/api/users/me/certificates/${encodeURIComponent(id)}/share`, { auth: "user" }),
  /** Absolute URL of the official certificate PDF — fetch with the Bearer token in the header. */
  certificateDownloadUrl: (id: string) => `${getApiBase()}/api/users/me/certificates/${encodeURIComponent(id)}/download`,
  myBadges: () => apiFetch<{ total: number; badges: any[] }>("/api/users/me/badges", { auth: "user" }),
  coins: () => apiFetch<{ total_coins: number; history: any[] }>("/api/rewards/coins", { auth: "user", query: { limit: 200 } }),
  wallet: () => apiFetch<any>("/api/rewards/wallet", { auth: "user" }),
  coinTransactions: (p: { limit?: number; skip?: number } = {}) =>
    apiFetch<any>("/api/rewards/transactions", { auth: "user", query: { limit: 50, ...p } }),
  coinLots: () => apiFetch<any>("/api/rewards/lots", { auth: "user", query: { limit: 200 } }),
  /** What a given number of coins is worth against an item, before committing. */
  calculateDiscount: (body: { item_id: string; item_type: "course" | "workshop"; coins_to_use?: number }) =>
    apiFetch<any>("/api/rewards/calculate-discount", { method: "POST", auth: "user", body }),
  reserveDiscount: (body: { item_id: string; item_type: "course" | "workshop"; coins_to_reserve: number; order_reference: string }) =>
    apiFetch<any>("/api/rewards/reserve-discount", { method: "POST", auth: "user", body }),

  /**
   * There is no single rewards endpoint — the wallet, the referral profile and
   * the ledger are three calls. Merged here into the one shape the rewards
   * screen and the profile widget read.
   */
  rewards: async () => {
    // Mirror the website exactly: the coin balance comes from /rewards/coins
    // (top-level `total_coins` + `history`). /rewards/wallet nests everything
    // under a `wallet` object, which made the old balance always read 0.
    const [coins, referral, ledger] = await Promise.all([
      safe(apiFetch<any>("/api/rewards/coins", { auth: "user", query: { limit: 200 } }), {} as any),
      safe(apiFetch<any>("/api/rewards/referral-profile", { auth: "user" }), {} as any),
      // The coin ledger is the authoritative activity list: it carries
      // `coin_amount` and `direction`. The legacy /coins history has neither.
      safe(apiFetch<any>("/api/rewards/transactions", { auth: "user", query: { limit: 50 } }), {} as any),
    ]);
    const totalCoins = Number(coins?.total_coins ?? 0);
    const entries = Array.isArray(ledger?.transactions) ? ledger.transactions : [];
    return {
      balance: totalCoins,
      total_earned: Number(referral?.total_referrer_rewards_earned ?? referral?.rewards_earned ?? referral?.total_coins_earned ?? totalCoins),
      referral_code: referral?.referral_code,
      referral_link: referral?.referral_link ?? referral?.website_referral_link ?? referral?.app_referral_link,
      referral_count: Number(referral?.total_referrals ?? 0),
      qualified_referrals: Number(referral?.qualified_referrals ?? 0),
      pending_referrals: Number(referral?.pending_referrals ?? 0),
      transactions: entries.length ? entries : (Array.isArray(coins?.history) ? coins.history : []),
    };
  },

  /** Public preview of a referral code — inviter + how many coins each side gets. */
  validateReferral: (code: string) =>
    apiFetch<{
      valid: boolean; referral_code?: string; inviter_name?: string; inviter_full_name?: string;
      inviter_photo?: string | null; welcome_coins?: number; referrer_coins?: number;
      welcome_coins_value_inr?: number; coin_value_rate?: number; message?: string; reason?: string;
    }>("/api/rewards/referral/validate", { query: { code } }),
};

/** The canonical invite link for a code — never a legacy eventora domain. */
export function referralLink(codeOrLink?: string | null): string {
  const raw = String(codeOrLink || "").trim();
  if (!raw) return "https://upgradetalentsindia.in/register";
  const link = /^https?:/i.test(raw) ? raw : `https://upgradetalentsindia.in/register?ref=${encodeURIComponent(raw)}`;
  return link.replace(/https?:\/\/(?:www\.)?eventora\.com/gi, "https://upgradetalentsindia.in");
}

/* ═══════════════════════════════════════════════════════════
   ADMIN API  (control room)
   ═══════════════════════════════════════════════════════════ */
function a<T = any>(path: string, opts: Omit<Opts, "auth"> = {}) {
  return apiFetch<T>(path, { ...opts, auth: "admin" });
}

export const adminAuthApi = {
  login: (email: string, password: string) =>
    apiFetch<{ access_token: string; token_type?: string }>("/api/admin/login", {
      method: "POST",
      body: { email, password },
    }),
  me: () => a<any>("/api/admin/me"),
  logout: () => a<any>("/api/admin/logout", { method: "POST" }),
  bootstrap: () => apiFetch<any>("/api/admin/bootstrap", { method: "POST" }),
  changePassword: (current_password: string, new_password: string) =>
    a<{ message: string }>("/api/admin/change-password", { method: "POST", body: { current_password, new_password } }),
  changeEmail: (current_password: string, new_email: string) =>
    a<{ message: string }>("/api/admin/change-email", { method: "POST", body: { current_password, new_email } }),
};

const cms = "/api/admin";
export const cmsApi = {
  getSettings: () => a(`${cms}/website-settings`),
  updateSettings: (body: any) => a(`${cms}/website-settings`, { method: "PUT", body }),
  listEvents: (q?: any) => a<any[]>(`${cms}/events`, { query: q }),
  createEvent: (body: any) => a(`${cms}/events`, { method: "POST", body }),
  updateEvent: (id: string, body: any) => a(`${cms}/events/${id}`, { method: "PUT", body }),
  deleteEvent: (id: string) => a(`${cms}/events/${id}`, { method: "DELETE" }),
  publishEvent: (id: string, q: any) => a(`${cms}/events/${id}/publish`, { method: "PATCH", query: q }),
  visibilityEvent: (id: string, q: any) => a(`${cms}/events/${id}/visibility`, { method: "PATCH", query: q }),
  reorderEvent: (id: string, q: any) => a(`${cms}/events/${id}/reorder`, { method: "PATCH", query: q }),
  listLiveEvents: () => a<any[]>(`${cms}/live-events`),
  createLiveEvent: (body: any) => a(`${cms}/live-events`, { method: "POST", body }),
  updateLiveEvent: (id: string, body: any) => a(`${cms}/live-events/${id}`, { method: "PUT", body }),
  deleteLiveEvent: (id: string) => a(`${cms}/live-events/${id}`, { method: "DELETE" }),
  publishLiveEvent: (id: string, q: any) => a(`${cms}/live-events/${id}/publish`, { method: "PATCH", query: q }),
  listBanners: () => a<any[]>(`${cms}/banners`),
  createBanner: (body: any) => a(`${cms}/banners`, { method: "POST", body }),
  updateBanner: (id: string, body: any) => a(`${cms}/banners/${id}`, { method: "PUT", body }),
  deleteBanner: (id: string) => a(`${cms}/banners/${id}`, { method: "DELETE" }),
  publishBanner: (id: string, q: any) => a(`${cms}/banners/${id}/publish`, { method: "PATCH", query: q }),
  listTestimonials: () => a<any[]>(`${cms}/testimonials`),
  createTestimonial: (body: any) => a(`${cms}/testimonials`, { method: "POST", body }),
  updateTestimonial: (id: string, body: any) => a(`${cms}/testimonials/${id}`, { method: "PUT", body }),
  deleteTestimonial: (id: string) => a(`${cms}/testimonials/${id}`, { method: "DELETE" }),
  approveTestimonial: (id: string, q: any) => a(`${cms}/testimonials/${id}/approve`, { method: "PATCH", query: q }),
  publishTestimonial: (id: string, q: any) => a(`${cms}/testimonials/${id}/publish`, { method: "PATCH", query: q }),
  listTickets: (q?: any) => a<any[]>(`${cms}/tickets`, { query: q }),
  createTicket: (body: any) => a(`${cms}/tickets`, { method: "POST", body }),
  updateTicket: (id: string, body: any) => a(`${cms}/tickets/${id}`, { method: "PUT", body }),
  deleteTicket: (id: string) => a(`${cms}/tickets/${id}`, { method: "DELETE" }),
  listContestPromos: () => a<any[]>(`${cms}/contest-promotions`),
  createContestPromo: (body: any) => a(`${cms}/contest-promotions`, { method: "POST", body }),
  updateContestPromo: (id: string, body: any) => a(`${cms}/contest-promotions/${id}`, { method: "PUT", body }),
  deleteContestPromo: (id: string) => a(`${cms}/contest-promotions/${id}`, { method: "DELETE" }),
  publishContestPromo: (id: string, q: any) => a(`${cms}/contest-promotions/${id}/publish`, { method: "PATCH", query: q }),
  getAppPromo: () => a(`${cms}/app-promotion`),
  updateAppPromo: (body: any) => a(`${cms}/app-promotion`, { method: "PUT", body }),
  getContact: () => a(`${cms}/contact-info`),
  updateContact: (body: any) => a(`${cms}/contact-info`, { method: "PUT", body }),
  listLinks: () => a<any[]>(`${cms}/important-links`),
  createLink: (body: any) => a(`${cms}/important-links`, { method: "POST", body }),
  updateLink: (id: string, body: any) => a(`${cms}/important-links/${id}`, { method: "PUT", body }),
  deleteLink: (id: string) => a(`${cms}/important-links/${id}`, { method: "DELETE" }),
  auditLogs: (q?: any) => a(`${cms}/audit-logs`, { query: q }),
  getVotingSettings: () => a(`${cms}/voting-settings`),
  updateVotingSettings: (body: any) => a(`${cms}/voting-settings`, { method: "PUT", body }),
};

export const usersApi = {
  list: (q?: any) => a("/api/admin/users/", { query: q }),
  remove: (email: string) => a(`/api/admin/users/${encodeURIComponent(email)}`, { method: "DELETE" }),
  verify: (identifier: string) => a(`/api/admin/users/${encodeURIComponent(identifier)}/verify`, { method: "POST" }),
  unverify: (identifier: string) => a(`/api/admin/users/${encodeURIComponent(identifier)}/unverify`, { method: "POST" }),
  recycleBin: (q?: any) => a("/api/admin/users/recycle-bin", { query: q }),
  restore: (id: string) => a(`/api/admin/users/recycle-bin/${id}/restore`, { method: "POST" }),
  forceDelete: (id: string) => a(`/api/admin/users/recycle-bin/${id}/force`, { method: "DELETE" }),
  profileSummary: (id: string) => a(`/api/admin/users/${id}/profile-summary`),
  activity: (id: string, q?: any) => a(`/api/admin/users/${id}/activity`, { query: q }),
  events: (id: string) => a(`/api/admin/users/${id}/events`),
  competitions: (id: string) => a(`/api/admin/users/${id}/competitions`),
  courses: (id: string) => a(`/api/admin/users/${id}/courses`),
  workshops: (id: string) => a(`/api/admin/users/${id}/workshops`),
  badges: (id: string) => a(`/api/admin/users/${id}/badges`),
  certificates: (id: string) => a(`/api/admin/users/${id}/certificates`),
  achievements: (id: string) => a(`/api/admin/users/${id}/achievements`),
  activitySummary: (id: string) => a(`/api/admin/users/${id}/activity-summary`),
  vipBookings: (id: string) => a(`/api/admin/users/${id}/vip-bookings`),
};

const comp = "/api/admin/advanced-competitions";
export const competitionsApi = {
  list: (q?: any) => a(`${comp}/`, { query: q }),
  create: (body: any) => a(`${comp}/`, { method: "POST", body }),
  update: (id: string, body: any) => a(`${comp}/${id}`, { method: "PATCH", body }),
  remove: (id: string) => a(`${comp}/${id}`, { method: "DELETE" }),
  publish: (id: string) => a(`${comp}/${id}/publish`, { method: "POST" }),
  unpublish: (id: string) => a(`${comp}/${id}/unpublish`, { method: "POST" }),
  overview: (id: string) => a(`${comp}/${id}/overview`),
  judgingProgress: (id: string) => a(`${comp}/${id}/judging/progress`),
  lockJudging: (id: string) => a(`${comp}/${id}/judging/lock`, { method: "POST" }),
  closeJudging: (id: string) => a(`${comp}/${id}/judging/close`, { method: "POST" }),
  closeVoting: (id: string) => a(`${comp}/${id}/voting/close`, { method: "POST" }),
  recalculate: (id: string) => a(`${comp}/${id}/recalculate-rankings`, { method: "POST" }),
  startFinalization: (id: string) => a(`${comp}/${id}/finalization/start`, { method: "POST" }),
  approveResults: (id: string) => a(`${comp}/${id}/results/approve`, { method: "POST" }),
  publishResults: (id: string) => a(`${comp}/${id}/results/publish`, { method: "POST" }),
  openSession: (id: string) => a(`${comp}/${id}/session/open`, { method: "POST" }),
  closeSession: (id: string) => a(`${comp}/${id}/session/close`, { method: "POST" }),
  feedbacks: (id: string) => a(`${comp}/${id}/feedbacks`),
};

export const judgesApi = {
  list: (q?: any) => a("/api/admin/judges/", { query: q }),
  create: (body: any) => a("/api/admin/judges/", { method: "POST", body }),
  sendInvitation: (email: string) => a(`/api/admin/judges/${encodeURIComponent(email)}/send-invitation`, { method: "POST" }),
  assign: (body: any) => a("/api/admin/judges/assignments", { method: "POST", body }),
  unassign: (body: any) => a("/api/admin/judges/assignments", { method: "DELETE", body }),
};

export const volunteersApi = {
  list: (q?: any) => a("/api/admin/volunteers/", { query: q }),
  create: (body: any) => a("/api/admin/volunteers/", { method: "POST", body }),
  remove: (email: string) => a(`/api/admin/volunteers/${encodeURIComponent(email)}`, { method: "DELETE" }),
};

function learnApi(base: string) {
  return {
    list: (q?: any) => a(`${base}/`, { query: q }),
    create: (body: any) => a(`${base}/`, { method: "POST", body }),
    get: (id: string) => a(`${base}/${id}`),
    update: (id: string, body: any) => a(`${base}/${id}`, { method: "PUT", body }),
    publish: (id: string, q: any) => a(`${base}/${id}/publish`, { method: "PATCH", query: q }),
    remove: (id: string) => a(`${base}/${id}`, { method: "DELETE" }),
    registrations: (id: string, q?: any) => a(`${base}/${id}/registrations`, { query: q }),
    registrationStats: (id: string) => a(`${base}/${id}/registration-stats`),
  };
}
export const adminCoursesApi = learnApi("/api/admin/courses");
export const adminWorkshopsApi = learnApi("/api/admin/workshops");

const vip = "/api/admin";
export const vipApi = {
  listConfigs: (eventId: string) => a(`${vip}/events/${eventId}/vip-configurations`),
  createConfig: (eventId: string, body: any) => a(`${vip}/events/${eventId}/vip-configurations`, { method: "POST", body }),
  getConfig: (id: string) => a(`${vip}/vip-configurations/${id}`),
  updateConfig: (id: string, body: any) => a(`${vip}/vip-configurations/${id}`, { method: "PUT", body }),
  enableConfig: (id: string) => a(`${vip}/vip-configurations/${id}/enable`, { method: "POST" }),
  disableConfig: (id: string) => a(`${vip}/vip-configurations/${id}/disable`, { method: "POST" }),
  capacity: (eventId: string) => a(`${vip}/events/${eventId}/vip-capacity`),
  analytics: (eventId: string) => a(`${vip}/events/${eventId}/vip-analytics`),
  issuePass: (eventId: string, body: any) => a(`${vip}/events/${eventId}/vip-passes/issue`, { method: "POST", body }),
  listPasses: (eventId: string, q?: any) => a(`${vip}/events/${eventId}/vip-passes`, { query: q }),
  getPass: (id: string) => a(`${vip}/vip-passes/${id}`),
  revokePass: (id: string, body?: any) => a(`${vip}/vip-passes/${id}/revoke`, { method: "POST", body }),
  passHistory: (id: string) => a(`${vip}/vip-passes/${id}/history`),
  listBookings: (eventId: string, q?: any) => a(`${vip}/events/${eventId}/vip-bookings`, { query: q }),
  cancelBooking: (id: string, body?: any) => a(`${vip}/vip-bookings/${id}/cancel`, { method: "POST", body }),
  checkins: (eventId: string, q?: any) => a(`${vip}/events/${eventId}/vip-checkins`, { query: q }),
  verifyPass: (body: any) => a(`${vip}/vip-passes/verify`, { method: "POST", body }),
};

export const checkinApi = {
  verify: (body: any) => a("/api/admin/tickets/verify", { method: "POST", body }),
  checkIn: (body: any) => a("/api/admin/tickets/check-in", { method: "POST", body }),
};

const merch = "/api/admin/merchandise";
export const merchApi = {
  listProducts: (q?: any) => a(`${merch}/products`, { query: q }),
  createProduct: (body: any) => a(`${merch}/products`, { method: "POST", body }),
  getProduct: (id: string) => a(`${merch}/products/${id}`),
  updateProduct: (id: string, body: any) => a(`${merch}/products/${id}`, { method: "PUT", body }),
  publishProduct: (id: string) => a(`${merch}/products/${id}/publish`, { method: "POST" }),
  archiveProduct: (id: string) => a(`${merch}/products/${id}/archive`, { method: "POST" }),
  listOrders: (q?: any) => a(`${merch}/orders`, { query: q }),
  getOrder: (id: string) => a(`${merch}/orders/${id}`),
  setOrderStatus: (id: string, body: any) => a(`${merch}/orders/${id}/status`, { method: "PATCH", body }),
  inventory: (q?: any) => a(`${merch}/inventory`, { query: q }),
  adjustInventory: (body: any) => a(`${merch}/inventory/adjustments`, { method: "POST", body }),
  analytics: () => a(`${merch}/analytics`),
};

const notif = "/api/admin/notifications";
export const notificationsApi = {
  list: (q?: any) => a(`${notif}/announcements`, { query: q }),
  create: (body: any) => a(`${notif}/announcements`, { method: "POST", body }),
  get: (id: string) => a(`${notif}/announcements/${id}`),
  update: (id: string, body: any) => a(`${notif}/announcements/${id}`, { method: "PATCH", body }),
  publish: (id: string) => a(`${notif}/announcements/${id}/publish`, { method: "POST" }),
  cancel: (id: string) => a(`${notif}/announcements/${id}/cancel`, { method: "POST" }),
  analytics: () => a(`${notif}/analytics`),
};

export const rewardsApi = {
  referralConfig: () => a("/api/admin/referral/config"),
  updateReferralConfig: (body: any) => a("/api/admin/referral/config", { method: "PUT", body }),
  rewardsConfig: () => a("/api/admin/rewards/config"),
  updateRewardsConfig: (body: any) => a("/api/admin/rewards/config", { method: "PUT", body }),
  expiryConfig: () => a("/api/admin/rewards/expiry-config"),
  updateExpiryConfig: (body: any) => a("/api/admin/rewards/expiry-config", { method: "PUT", body }),
  referrals: (q?: any) => a("/api/admin/referrals", { query: q }),
  referral: (id: string) => a(`/api/admin/referrals/${id}`),
  transactions: (q?: any) => a("/api/admin/rewards/transactions", { query: q }),
  expiryReport: (q?: any) => a("/api/admin/rewards/expiry-report", { query: q }),
  triggerExpiry: () => a("/api/admin/rewards/trigger-expiry", { method: "POST" }),
  analytics: () => a("/api/admin/referral/analytics"),
};

export const certificatesApi = {
  list: (q?: any) => a("/api/admin/certificates", { query: q }),
  get: (id: string) => a(`/api/admin/certificates/${id}`),
  revoke: (id: string, body?: any) => a(`/api/admin/certificates/${id}/revoke`, { method: "POST", body }),
  analytics: () => a("/api/admin/certificates/analytics/overview"),

  /* Competition awards & certificate issuing */
  eligibility: (compId: string) => a(`/api/admin/competitions/${compId}/certificate-eligibility`),
  awardConfig: (compId: string) => a(`/api/admin/competitions/${compId}/award-config`),
  updateAwardConfig: (compId: string, body: any) => a(`/api/admin/competitions/${compId}/award-config`, { method: "PUT", body }),
  generate: (compId: string, body?: any) => a(`/api/admin/competitions/${compId}/certificates/generate`, { method: "POST", body }),
  byCompetition: (compId: string, q?: any) => a(`/api/admin/competitions/${compId}/certificates`, { query: q }),

  /** Absolute URL of a certificate PDF — handed to the share/print sheet. */
  downloadUrl: (id: string) => `${getApiBase()}/api/admin/certificates/${id}/download`,
};

export const badgesApi = {
  list: (q?: any) => a("/api/admin/badges/", { query: q }),
  config: () => a("/api/admin/badges/config"),
  updateConfig: (body: any) => a("/api/admin/badges/config", { method: "PUT", body }),
  reconcile: () => a("/api/admin/badges/reconcile", { method: "POST" }),
  analytics: () => a("/api/admin/badges/analytics"),
  revoke: (awardId: string, body?: any) => a(`/api/admin/badges/user-badges/${awardId}/revoke`, { method: "POST", body }),
};

/* ─────────────── list-shape normalisers ─────────────── */
export function toRows(payload: any): any[] {
  if (Array.isArray(payload)) return payload;
  for (const key of [
    "items", "data", "results", "rows", "records", "users", "events", "orders", "products",
    "announcements", "transactions", "referrals", "certificates", "passes", "bookings",
    "judges", "volunteers", "competitions", "logs", "badges",
  ]) {
    if (Array.isArray(payload?.[key])) return payload[key];
  }
  return [];
}

export function totalOf(payload: any, rows: any[]): number {
  return Number(payload?.total ?? payload?.count ?? payload?.total_count ?? rows.length) || rows.length;
}

/* ═══════════════════════════════════════════════════════════
   STAFF: JUDGE + VOLUNTEER (OTP login, own token slot)
   ═══════════════════════════════════════════════════════════ */
type StaffToken = { access_token: string; token_type: string; user_email: string; role: string; must_set_password?: boolean };

export const judgeAuthApi = {
  loginStep1: (email: string) => apiFetch<{ message: string }>("/api/judge/auth/login/step1", { method: "POST", body: { email } }),
  loginStep2: (email: string, otp: string) =>
    apiFetch<StaffToken>("/api/judge/auth/login/step2", { method: "POST", body: { email, otp } }),
  /** Password sign-in, for a judge who has set one. */
  loginPassword: (email: string, password: string) =>
    apiFetch<StaffToken>("/api/judge/auth/login/password", { method: "POST", body: { email, password } }),
  /** First-time password set (after an OTP login). */
  setPassword: (password: string) =>
    apiFetch<{ message: string }>("/api/judge/auth/set-password", { method: "POST", body: { password }, auth: "staff" }),
  changePassword: (current_password: string, new_password: string) =>
    apiFetch<{ message: string }>("/api/judge/auth/change-password", { method: "POST", body: { current_password, new_password }, auth: "staff" }),
};

export const volunteerAuthApi = {
  loginStep1: (email: string) => apiFetch<{ message: string }>("/api/volunteer/auth/login/step1", { method: "POST", body: { email } }),
  loginStep2: (email: string, otp: string) =>
    apiFetch<StaffToken>("/api/volunteer/auth/login/step2", { method: "POST", body: { email, otp } }),
  loginPassword: (email: string, password: string) =>
    apiFetch<StaffToken>("/api/volunteer/auth/login/password", { method: "POST", body: { email, password } }),
  setPassword: (password: string) =>
    apiFetch<{ message: string }>("/api/volunteer/auth/set-password", { method: "POST", body: { password }, auth: "staff" }),
  changePassword: (current_password: string, new_password: string) =>
    apiFetch<{ message: string }>("/api/volunteer/auth/change-password", { method: "POST", body: { current_password, new_password }, auth: "staff" }),
};

export type JudgingCriterion = { name: string; max_score: number; weight?: number; description?: string };
export type JudgeCompetition = {
  _id: string; title: string; category: string; description?: string;
  judge_scoring_enabled?: boolean; judging_status?: string;
  judging_criteria?: JudgingCriterion[]; banner_url?: string;
};
export type JudgeContestant = {
  _id: string; competition_id: string; user_email: string; user_name?: string;
  title?: string; submission_url?: string; media_url?: string; description?: string;
  status: string; submitted_at?: string;
};

export const judgeCompetitionsApi = {
  /** Competitions this judge is assigned to. */
  listAssigned: () => apiFetch<JudgeCompetition[]>("/api/judge/", { auth: "staff" }),

  /** Approved submissions with scoring status (round/category/present-filter aware). */
  listContestants: (compId: string, opts: { category?: string; only_present?: boolean; round_number?: number } = {}) =>
    apiFetch<JudgeContestant[]>(`/api/judge/${compId}/contestants`, { auth: "staff", query: {
      ...(opts.category ? { category: opts.category } : {}),
      ...(opts.only_present ? { only_present: true } : {}),
      ...(opts.round_number != null ? { round_number: opts.round_number } : {}),
    } }),

  /** The official confirmed PRESENT lineup for event-day judging (per round). */
  finalContestants: (compId: string, opts: { category?: string; round_number?: number } = {}) =>
    apiFetch<JudgeContestant[]>(`/api/judge/${compId}/final-contestants`, { auth: "staff", query: {
      ...(opts.category ? { category: opts.category } : {}),
      ...(opts.round_number != null ? { round_number: opts.round_number } : {}),
    } }),

  /** The multi-round sequence + active round for an assigned competition. */
  rounds: (compId: string) => apiFetch<any>(`/api/judge/${compId}/rounds`, { auth: "staff" }),
  /** Independent leaderboard for a specific round (1st/2nd/3rd rankings). */
  roundLeaderboard: (compId: string, roundNumber: number, category?: string) =>
    apiFetch<any>(`/api/judge/${compId}/rounds/${roundNumber}/leaderboard`, { auth: "staff", query: category ? { category } : undefined }),

  verifyPin: (compId: string, pin: string) =>
    apiFetch<{ message: string }>(`/api/judge/${compId}/verify-pin`, { method: "POST", body: { pin }, auth: "staff" }),

  saveDraft: (compId: string, subId: string, scores: Record<string, number>, comments?: string, round_number?: number) =>
    apiFetch<{ message: string }>(`/api/judge/${compId}/contestants/${subId}/draft`, { method: "POST", body: { scores, comments, ...(round_number != null ? { round_number } : {}) }, auth: "staff" }),
  getDraft: (compId: string, subId: string) =>
    apiFetch<{ scores?: Record<string, number>; comments?: string }>(`/api/judge/${compId}/contestants/${subId}/draft`, { auth: "staff" }),

  skipContestant: (compId: string, subId: string, reason: string) =>
    apiFetch<{ message: string }>(`/api/judge/${compId}/contestants/${subId}/skip`, { method: "POST", body: { reason }, auth: "staff" }),

  /** How many this judge has scored / skipped / still pending. */
  myProgress: (compId: string) => apiFetch<any>(`/api/judge/${compId}/my-progress`, { auth: "staff" }),

  /** Text (and optional audio) feedback for a contestant. */
  sendFeedback: (compId: string, subId: string, feedback: string, audio_feedback_url?: string) =>
    apiFetch<{ message: string }>(`/api/judge/${compId}/contestants/${subId}/feedback`, { method: "POST", body: { text_feedback: feedback, ...(audio_feedback_url ? { audio_feedback_url } : {}) }, auth: "staff" }),

  /** Final official score by submission id (one per judge per participant). */
  submitScore: (subId: string, scores: Record<string, number>, comments?: string, extra?: { participant_id?: string; feedback?: string; round_number?: number }) =>
    apiFetch<{ message: string }>(`/api/judge/submissions/${subId}/scores`, { method: "POST", body: { scores, comments, ...(extra || {}) }, auth: "staff" }),

  /** Direct competition score (offline stage / multi-round) by participant/registration/email/submission id. */
  submitCompetitionScore: (compId: string, body: { scores: Record<string, number>; participant_id?: string; comments?: string; feedback?: string; round_number?: number }) =>
    apiFetch<any>(`/api/judge/${compId}/scores`, { method: "POST", body, auth: "staff" }),

  /** Who is on stage right now, in the one-by-one live round. */
  currentPerformer: (compId: string) => apiFetch<any>(`/api/judge/${compId}/current-performer`, { auth: "staff" }),
  /** The judge live-stage card (alias of current-performer). */
  liveStage: (compId: string) => apiFetch<any>(`/api/judge/${compId}/live-stage`, { auth: "staff" }),
  /** One-click score for the performer currently on stage. */
  scoreLiveStage: (compId: string, body: { submission_id?: string; participant_id?: string; scores: Record<string, number>; comments?: string; feedback?: string; round_number?: number }) =>
    apiFetch<any>(`/api/judge/${compId}/live-stage/score`, { method: "POST", body, auth: "staff" }),
};

export type TicketScanVerifyResult = {
  is_valid: boolean;
  ticket: { ticket_ref: string; holder_name: string; holder_email: string; is_checked_in: boolean; check_in_time: string | null; [k: string]: any };
  booking_status: string;
  /* multi-person capacity + cash state (loose — shapes vary) */
  admit_count?: number; max_admit?: number; remaining_admits?: number; admitted_count?: number;
  is_cash?: boolean; cash_payment?: boolean; cash_amount?: number; cash_status?: string;
  [k: string]: any;
};

export const volunteerScannerApi = {
  /** Scan a QR → full ticket status, multi-person capacity, cash state. */
  verifyTicket: (qr_token: string, opts: { event_id?: string; admit_count?: number } = {}) =>
    apiFetch<TicketScanVerifyResult>("/api/volunteer/tickets/verify", { method: "POST", body: { qr_token, ...opts }, auth: "staff" }),
  /** Atomically admit attendees (multi-person) and auto-collect cash if requested. */
  checkInTicket: (qr_token: string, opts: { admit_count?: number; event_id?: string; collect_cash?: boolean; cash_collected?: boolean; cash_amount?: number; notes?: string } = {}) =>
    apiFetch<{ message?: string; ticket_ref?: string; [k: string]: any }>("/api/volunteer/tickets/check-in", { method: "POST", body: { qr_token, ...opts }, auth: "staff" }),
  /** Live shift stats for this volunteer (check-ins, cash collected). */
  stats: (event_id?: string) => apiFetch<any>("/api/volunteer/tickets/stats", { auth: "staff", query: event_id ? { event_id } : undefined }),
  /** Recent check-ins across the shift. */
  checkinHistory: (opts: { limit?: number; event_id?: string } = {}) =>
    apiFetch<any>("/api/volunteer/tickets/checkin-history", { auth: "staff", query: { limit: 50, ...opts } }),
  /** Mark a cash ticket's payment as collected at the venue. */
  collectCash: (ticket_ref: string, opts: { qr_token?: string; amount?: number; notes?: string } = {}) =>
    apiFetch<any>(`/api/volunteer/tickets/${encodeURIComponent(ticket_ref)}/collect-cash`, { method: "POST", body: { ticket_ref, ...opts }, auth: "staff" }),
  /** Events assigned to this volunteer. */
  assignedEvents: () => apiFetch<any>("/api/volunteer/tickets/assigned-events", { auth: "staff" }),
};

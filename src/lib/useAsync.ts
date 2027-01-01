import { useCallback, useEffect, useRef, useState } from "react";
import { useFocusEffect } from "expo-router";
import { cached, hydrate, peek, type CacheOpts } from "@/lib/cache";

type State<T> = { data: T | null; loading: boolean; error: string | null };

type Opts = {
  refetchOnFocus?: boolean;
  /**
   * Cache key: show the last saved data instantly (this session or the last
   * one), then refresh quietly in the background. Screens using the same key
   * share one request. Per-user data must use a key that includes the user.
   */
  cache?: string;
} & Pick<CacheOpts, "fresh" | "persist">;

/** Data hook with manual refetch, pull-to-refresh and optional offline-first cache. */
export function useAsync<T>(fn: () => Promise<T>, deps: any[] = [], opts: Opts = {}) {
  const { cache, fresh, persist } = opts;
  const [state, setState] = useState<State<T>>(() => {
    const hit = cache ? peek<T>(cache) : undefined;
    return hit !== undefined ? { data: hit, loading: false, error: null } : { data: null, loading: true, error: null };
  });
  const [refreshing, setRefreshing] = useState(false);

  const run = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    else if (cache) {
      // paint the saved copy first, then revalidate without a spinner
      const saved = await hydrate<T>(cache);
      if (saved !== undefined) setState({ data: saved, loading: false, error: null });
      else setState((s) => ({ ...s, loading: s.data == null, error: null }));
    } else setState((s) => ({ ...s, loading: true, error: null }));
    try {
      const data = cache ? await cached(cache, fn, { fresh, persist, force: isRefresh }) : await fn();
      setState({ data, loading: false, error: null });
    } catch (e: any) {
      // keep whatever was on screen (cached or previous) — only surface the error
      setState((s) => ({ data: s.data, loading: false, error: e?.message || "Something went wrong." }));
    } finally {
      if (isRefresh) setRefreshing(false);
    }
  }, [...deps, cache]);

  useEffect(() => {
    run(false);
  }, [run]);

  // Re-pull when the screen regains focus (e.g. back from a booking) so data
  // is never stale and no manual reload is needed. With a cache key this is
  // a cheap no-op while the data is still fresh.
  const first = useRef(true);
  useFocusEffect(
    useCallback(() => {
      if (!opts.refetchOnFocus) return;
      if (first.current) { first.current = false; return; }
      if (cache) run(false);
      else run(true);
    }, [run])
  );

  return { ...state, refreshing, refresh: () => run(true), reload: () => run(false) };
}

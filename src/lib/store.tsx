"use client";

/**
 * Client store.
 *
 * One bootstrap fetch gives the shell everything it needs to render without a
 * request waterfall; individual screens then poll their own narrow endpoint.
 * There are no websockets in this deployment, so `usePoll` is the single
 * mechanism for liveness — intervals are tuned per screen (fast for the floor
 * and KDS, slow for reports).
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { api, ApiError, errorMessage } from "@/lib/api";
import { can, type Permission } from "@/domain/permissions";
import type { BootstrapState, SessionUser } from "@/types";

interface StoreValue {
  state: BootstrapState | null;
  loading: boolean;
  error: string | null;
  user: SessionUser | null;
  /** Permission check that is safe before the bootstrap resolves. */
  allowed: (permission: Permission) => boolean;
  refresh: () => Promise<void>;
  signIn: (pin: string, clockIn: boolean, restaurant?: string) => Promise<SessionUser>;
  signOut: () => Promise<void>;
}

const StoreContext = createContext<StoreValue | null>(null);

export function StoreProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<BootstrapState | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const bootstrapRequest = useRef(0);

  const refresh = useCallback(async () => {
    const request = ++bootstrapRequest.current;
    try {
      const next = await api.get<BootstrapState>("bootstrap");
      if (request !== bootstrapRequest.current) return;
      setState(next);
      setError(null);
    } catch (caught) {
      if (request !== bootstrapRequest.current) return;
      setError(errorMessage(caught));
      if (caught instanceof ApiError && caught.status === 401) setState(null);
    } finally {
      if (request === bootstrapRequest.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (!state?.user.id) return;
    const timer = window.setInterval(() => { if (!document.hidden) void refresh(); }, 30000);
    const reconnect = () => void refresh();
    const offline = () => setError("You are offline. Reconnect before making changes.");
    window.addEventListener("online", reconnect);
    window.addEventListener("offline", offline);
    return () => { window.clearInterval(timer); window.removeEventListener("online", reconnect); window.removeEventListener("offline", offline); };
  }, [state?.user.id, refresh]);

  const signIn = useCallback(
    async (pin: string, clockIn: boolean, restaurant?: string) => {
      const result = await api.post<{ user: SessionUser }>("session/signin", { pin, clockIn, restaurant });
      await refresh();
      return result.user;
    },
    [refresh],
  );

  const signOut = useCallback(async () => {
    try {
      await api.post("session/signout");
      bootstrapRequest.current += 1;
      setState(null);
      window.location.replace("/login");
    } catch (caught) {
      setError(`Could not sign out. ${errorMessage(caught)}`);
    }
  }, []);

  const allowed = useCallback(
    (permission: Permission) => can(state?.user.permissions ?? [], permission),
    [state],
  );

  const value = useMemo<StoreValue>(
    () => ({ state, loading, error, user: state?.user ?? null, allowed, refresh, signIn, signOut }),
    [state, loading, error, allowed, refresh, signIn, signOut],
  );

  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>;
}

export function useStore(): StoreValue {
  const context = useContext(StoreContext);
  if (!context) throw new Error("useStore must be used inside <StoreProvider>");
  return context;
}

/** Convenience accessor for the loaded bootstrap, or null while it resolves. */
export function useBootstrap(): BootstrapState | null {
  return useStore().state;
}

// --------------------------------------------------------------------- polling
export interface PollOptions {
  /** Milliseconds between refreshes. 0 disables polling. */
  interval?: number;
  /** Skip the request entirely (e.g. a modal is open, or an id is missing). */
  enabled?: boolean;
  /** Keep the previous payload while refetching, so the UI never flashes empty. */
  keepPrevious?: boolean;
}

/**
 * Fetch `path` immediately and then every `interval` ms.
 *
 * Requests are skipped while the tab is hidden and while one is still in
 * flight, so a slow response can never pile up behind the next tick.
 */
export function usePoll<T>(path: string | null, options: PollOptions = {}) {
  const { interval = 0, enabled = true, keepPrevious = true } = options;
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(true);
  const generation = useRef(0);
  const inFlight = useRef<number | null>(null);
  const [lastUpdated, setLastUpdated] = useState<number | null>(null);

  const load = useCallback(async () => {
    const current = generation.current;
    if (!path || !enabled || inFlight.current === current) return;
    inFlight.current = current;
    setPending(true);
    try {
      const result = await api.get<T>(path);
      if (current !== generation.current) return;
      setData(result);
      setError(null);
      setLastUpdated(Date.now());
    } catch (caught) {
      // A 401 mid-session means the cookie expired; surface it rather than
      // silently polling a dead endpoint forever.
      if (current === generation.current) setError(errorMessage(caught));
    } finally {
      if (inFlight.current === current) inFlight.current = null;
      if (current === generation.current) setPending(false);
    }
  }, [path, enabled]);

  useEffect(() => {
    generation.current += 1;
    if (!keepPrevious) { setData(null); setLastUpdated(null); }
    setError(null);
    setPending(Boolean(path && enabled));
    void load();
    return () => { generation.current += 1; };
  }, [load, keepPrevious, path, enabled]);

  useEffect(() => {
    if (!interval || !enabled || !path) return;
    const timer = window.setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      void load();
    }, interval);
    return () => window.clearInterval(timer);
  }, [interval, enabled, path, load]);

  return { data, error, pending, lastUpdated, reload: load };
}

/** A ticking clock, for live table and KDS timers. */
export function useTicker(intervalMs = 15000): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  return now;
}

/**
 * Subscribe to real-time SSE events from `/api/events/stream`.
 * Automatically triggers `onEvent` whenever matching events arrive, while
 * `usePoll` remains as a resilient fallback.
 */
export function useLiveEvents(
  onEvent: (event: { type: string; tableId?: string | null; station?: string | null; matchId?: string | null }) => void,
  options: { token?: string; station?: string; enabled?: boolean } = {},
): boolean {
  const { token, station, enabled = true } = options;
  const [connected, setConnected] = useState(false);
  const handlerRef = useRef(onEvent);
  handlerRef.current = onEvent;

  useEffect(() => {
    if (!enabled || typeof EventSource === "undefined") return;
    const params = new URLSearchParams();
    if (token) params.set("token", token);
    if (station) params.set("station", station);
    const url = `/api/events/stream${params.toString() ? `?${params.toString()}` : ""}`;
    const source = new EventSource(url);

    source.addEventListener("connected", () => setConnected(true));
    source.addEventListener("rms", (msg) => {
      try {
        const parsed = JSON.parse((msg as MessageEvent).data) as {
          type: string;
          tableId?: string | null;
          station?: string | null;
          matchId?: string | null;
        };
        handlerRef.current(parsed);
      } catch {
        /* ignore malformed event */
      }
    });
    source.onerror = () => setConnected(false);

    return () => {
      setConnected(false);
      source.close();
    };
  }, [token, station, enabled]);

  return connected;
}

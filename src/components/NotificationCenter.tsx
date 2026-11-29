"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { createPortal } from "react-dom";
import { api, errorMessage } from "@/lib/api";
import { useLiveEvents, useStore } from "@/lib/store";
import { Button, Chip, Empty, Modal, toast } from "@/components/ui";
import { freshNotifications, type NotificationFeed, type StaffNotification } from "@/domain/notifications";

function Bell() {
  return <svg className="size-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9Z" strokeLinecap="round" strokeLinejoin="round" /><path d="M10 21h4" strokeLinecap="round" /></svg>;
}

/** One instance per staff layout; guests and the customer-facing display never mount it. */
export function NotificationCenter({ compact = false }: { compact?: boolean }) {
  const { state } = useStore();
  const router = useRouter();
  const identity = state ? `${state.tenant?.id ?? "legacy"}:${state.user.id}` : "";
  // Keying the inner component also cancels any in-flight work when the employee changes.
  return identity ? <NotificationSession key={identity} identity={identity} timeZone={state?.settings.timeZone || "Asia/Kathmandu"} compact={compact} navigate={path => router.push(path)} /> : null;
}

function NotificationSession({ identity, compact, navigate, timeZone }: { identity: string; compact: boolean; navigate: (path: string) => void; timeZone: string }) {
  const [feed, setFeed] = useState<NotificationFeed | null>(null);
  const [open, setOpen] = useState(false);
  const [popups, setPopups] = useState<StaffNotification[]>([]);
  const [sound, setSound] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const actionRunning = useRef(false);
  const cursor = useRef<number | null>(null);
  const running = useRef(false);
  const queued = useRef(false);
  const live = useRef(true);
  const soundEnabled = useRef(false);
  const audio = useRef<AudioContext | null>(null);
  const popupTimers = useRef(new Set<number>());
  const cursorKey = `rms-notification-cursor:${identity}`;
  const soundKey = `rms-notification-sound:${identity}`;

  const chime = useCallback(() => {
    const context = audio.current;
    if (!soundEnabled.current || !context || context.state !== "running") return;
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.connect(gain); gain.connect(context.destination);
    oscillator.frequency.setValueAtTime(740, context.currentTime);
    oscillator.frequency.setValueAtTime(990, context.currentTime + 0.12);
    gain.gain.setValueAtTime(0.07, context.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, context.currentTime + 0.32);
    oscillator.start(); oscillator.stop(context.currentTime + 0.33);
    oscillator.onended = () => { oscillator.disconnect(); gain.disconnect(); };
  }, []);

  const load = useCallback(async () => {
    if (running.current) { queued.current = true; return; }
    running.current = true;
    try {
      const next = await api.get<NotificationFeed>("notifications");
      if (!live.current) return;
      const arrivals = freshNotifications(next.notifications, cursor.current);
      cursor.current = Math.max(cursor.current ?? 0, next.latestSequence);
      try { sessionStorage.setItem(cursorKey, String(cursor.current)); } catch { /* storage is optional */ }
      setFeed(next); setError(null);
      if (arrivals.length) {
        // Keep the screen usable during a rush. Every alert remains in the bell's history.
        setPopups(current => [...current, ...arrivals].slice(-3));
        chime();
        const ids = new Set(arrivals.map(item => item.id));
        const timer = window.setTimeout(() => { popupTimers.current.delete(timer); setPopups(current => current.filter(item => !ids.has(item.id))); }, 14000);
        popupTimers.current.add(timer);
      }
    } catch (caught) { if (live.current) setError(errorMessage(caught)); }
    finally {
      running.current = false;
      if (queued.current && live.current) { queued.current = false; void load(); }
    }
  }, [chime, cursorKey]);
  const connected = useLiveEvents(event => { if (event.type === "notification.created") void load(); });

  useEffect(() => {
    live.current = true;
    try {
      const saved = sessionStorage.getItem(cursorKey);
      cursor.current = saved !== null && Number.isSafeInteger(Number(saved)) && Number(saved) >= 0 ? Number(saved) : null;
      soundEnabled.current = localStorage.getItem(soundKey) === "on";
      setSound(soundEnabled.current);
    } catch { /* browser storage can be unavailable */ }
    void load();
    const interval = window.setInterval(() => void load(), 10000);
    const resume = () => { if (!document.hidden) void load(); };
    const unlockAudio = () => {
      if (!soundEnabled.current || !window.AudioContext) return;
      try { audio.current ??= new AudioContext(); void audio.current.resume().catch(() => {}); } catch { /* sound is optional */ }
    };
    window.addEventListener("online", resume);
    window.addEventListener("focus", resume);
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("pointerdown", unlockAudio);
    window.addEventListener("keydown", unlockAudio);
    return () => {
      live.current = false;
      window.clearInterval(interval);
      for (const timer of popupTimers.current) window.clearTimeout(timer);
      popupTimers.current.clear();
      window.removeEventListener("online", resume); window.removeEventListener("focus", resume);
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("pointerdown", unlockAudio); window.removeEventListener("keydown", unlockAudio);
      if (audio.current) void audio.current.close().catch(() => {});
      audio.current = null;
    };
  }, [cursorKey, soundKey, load]);

  async function activate(item: StaffNotification) {
    if (actionRunning.current) return;
    actionRunning.current = true;
    setBusy(true);
    try {
      await api.post(`notifications/${item.id}/read`);
      if (!live.current) return;
      setPopups(current => current.filter(entry => entry.id !== item.id));
      setOpen(false); navigate(item.href); void load();
    } catch (caught) { toast(errorMessage(caught), "late"); }
    finally { actionRunning.current = false; if (live.current) setBusy(false); }
  }
  async function toggleSound() {
    const enabled = !soundEnabled.current;
    if (enabled) {
      try {
        if (!window.AudioContext) throw new Error("This browser does not support notification sound");
        audio.current ??= new AudioContext(); await audio.current.resume();
      } catch (caught) { toast(errorMessage(caught), "warn"); return; }
    }
    soundEnabled.current = enabled; setSound(enabled);
    try { localStorage.setItem(soundKey, enabled ? "on" : "off"); } catch { /* optional preference */ }
    if (enabled) chime();
  }
  const unread = feed?.unreadCount ?? 0;
  return <>
    <button type="button" aria-label={`Notifications${unread ? `, ${unread} unread` : ""}`} aria-haspopup="dialog" aria-expanded={open}
      onClick={() => { setOpen(true); void load(); }} title="Notifications"
      className={`relative flex size-11 shrink-0 items-center justify-center rounded-xl border ${compact ? "border-stage-rule text-stage-ink hover:bg-stage-card" : "border-rule text-ink-soft hover:bg-paper-sunken"}`}>
      <Bell />{unread > 0 && <span className="absolute -right-1 -top-1 min-w-5 rounded-full bg-ember-500 px-1 text-center text-[10px] font-extrabold leading-5 text-white">{unread > 99 ? "99+" : unread}</span>}
      {error && <span className="absolute bottom-0 right-0 size-2 rounded-full bg-warn" />}
    </button>
    {typeof document !== "undefined" && createPortal(<div className="pointer-events-none fixed right-3 top-24 z-[70] flex max-h-[calc(100dvh-7rem)] w-[min(24rem,calc(100vw-1.5rem))] flex-col gap-2 overflow-y-auto overscroll-contain text-ink [overflow-wrap:anywhere]" aria-live="polite" aria-relevant="additions">
      {popups.map(item => <div key={item.id} className="pointer-events-auto rounded-2xl border border-rule border-l-4 border-l-brand-500 bg-paper-raised p-4 shadow-xl">
        <div className="flex items-start gap-2"><span className="mt-0.5 text-brand-600"><Bell /></span><div className="min-w-0 flex-1"><p className="text-sm font-extrabold">{item.title}</p><p className="mt-1 break-words text-sm leading-snug text-ink-soft">{item.message}</p></div><button type="button" aria-label={`Dismiss popup: ${item.title}`} className="-mr-1 -mt-1 grid size-8 shrink-0 place-items-center rounded-lg text-xl text-ink-faint hover:bg-paper-sunken" onClick={() => setPopups(current => current.filter(entry => entry.id !== item.id))}>×</button></div>
        <button type="button" disabled={busy} className="mt-3 text-sm font-extrabold text-brand-700 underline underline-offset-2" onClick={() => void activate(item)}>{item.actionLabel} →</button>
      </div>)}
    </div>, document.body)}
    <Modal open={open} onClose={() => setOpen(false)} title="Notifications" subtitle="Recent restaurant activity · last 7 days" width="max-w-lg sm:!max-h-[calc(100dvh-6rem)]" placementClassName="sm:!items-start sm:!justify-end sm:!pt-20" bodyClassName="flex flex-col !overflow-hidden">
      <div className="mb-3 flex shrink-0 flex-wrap items-center gap-2">
        <Chip tone={connected ? "ok" : "warn"} dot>{connected ? "Live" : "Reconnecting · checking every 10s"}</Chip>
        <Button size="sm" variant="ghost" onClick={() => void toggleSound()}>Sound {sound ? "on" : "off"}</Button>
        <Button size="sm" variant="ghost" disabled={busy || !unread} onClick={async () => {
          if (actionRunning.current) return;
          actionRunning.current = true;
          setBusy(true);
          try { const next = await api.post<NotificationFeed>("notifications/read-all", { throughSequence: feed?.latestSequence ?? 0 }); if (live.current) { setFeed(next); setPopups([]); } }
          catch (caught) { toast(errorMessage(caught), "late"); }
          finally { actionRunning.current = false; if (live.current) setBusy(false); }
        }}>Mark all read</Button>
      </div>
      {error && <p role="alert" className="mb-3 rounded-lg bg-warn-soft p-2 text-sm text-ink">Could not update notifications. <button type="button" onClick={() => void load()} className="font-bold underline">Retry</button></p>}
      <div className="min-h-0 space-y-2 overflow-y-auto overscroll-contain [overflow-wrap:anywhere]">
        {!feed ? <p className="py-6 text-center text-sm text-ink-soft">Loading notifications…</p> : !feed.notifications.length ? <Empty icon="floor" title="You're up to date" hint="New bookings, orders and service alerts for your role appear here." /> : feed.notifications.map(item => <button key={item.id} type="button" disabled={busy} onClick={() => void activate(item)} className={`block w-full rounded-xl border p-3 text-left transition-colors hover:bg-paper-sunken ${item.read ? "border-rule bg-paper" : "border-brand-200 bg-brand-50"}`}>
          <span className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1"><span className="min-w-0 text-sm font-extrabold text-ink">{!item.read && <span className="mr-2 inline-block size-2 rounded-full bg-brand-500" />}{item.title}</span><time dateTime={new Date(item.createdMs).toISOString()} className="text-[11px] text-ink-faint">{new Date(item.createdMs).toLocaleString(undefined, { timeZone, month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}</time></span>
          <span className="mt-1 block break-words text-sm text-ink-soft">{item.message}</span><span className="mt-2 block text-xs font-bold text-brand-700">{item.actionLabel} →</span>
        </button>)}
      </div>
      <p className="mt-3 shrink-0 text-xs text-ink-faint">Showing the latest 50 alerts for your role. Closing a popup keeps it in this list. Sound works while this app is open, after a click or tap.</p>
    </Modal>
  </>;
}

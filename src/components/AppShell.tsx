"use client";

/**
 * The staff application shell: a role-gated sidebar, a live metrics strip and
 * the page content.
 *
 * Navigation entries are filtered by the signed-in employee's effective
 * permissions, so a cook never sees the executive dashboard and a server never
 * sees the floor-plan builder. Back-of-house routes opt out of the shell
 * entirely and render full-bleed in "theatre mode".
 */
import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useLiveEvents, useStore } from "@/lib/store";
import { Avatar, Button, Chip, Icon, Spinner, toast, type Tone } from "@/components/ui";
import { formatMoneyShort } from "@/domain/money";
import { businessDateNow } from "@/domain/time";
import type { Permission } from "@/domain/permissions";
import { NotificationCenter } from "@/components/NotificationCenter";

import { NAV } from "@/domain/navigation";

export function AppShell({ children }: { children: ReactNode }) {
  const { state, loading, error, allowed, signOut, refresh } = useStore();
  const pathname = usePathname();
  const router = useRouter();
  const [navOpen, setNavOpen] = useState(false);
  useLiveEvents((event) => { if (["kds.updated", "order.updated", "attendance.updated"].includes(event.type)) void refresh(); }, { enabled: Boolean(state?.tenant) });

  // Bounce to the PIN pad if the session died underneath us.
  useEffect(() => {
    if (!loading && !state?.user.id && (!error || error === "authentication required")) router.replace("/login");
  }, [loading, state, error, router]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setNavOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Close the mobile drawer on navigation.
  useEffect(() => setNavOpen(false), [pathname]);

  // Shared staff terminals lock after the configured inactivity window. This
  // deliberately lives in the staff shell: kitchen theatre displays and public
  // guest ordering do not inherit the register's lock timer.
  useEffect(() => {
    const seconds = state?.settings.autoLockSeconds ?? 0;
    if (!state?.user.id || seconds <= 0) return;
    let timer: number;
    const reset = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        toast("Terminal locked after inactivity", "neutral");
        void signOut();
      }, seconds * 1000);
    };
    const events = ["pointerdown", "keydown", "touchstart", "mousemove"] as const;
    for (const event of events) window.addEventListener(event, reset, { passive: true });
    reset();
    return () => {
      window.clearTimeout(timer);
      for (const event of events) window.removeEventListener(event, reset);
    };
  }, [state?.settings.autoLockSeconds, state?.user.id, signOut]);

  if (!loading && !state && error && error !== "authentication required") {
    return <div className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-4 p-6"><Icon name="alert" className="size-8 text-warn" /><h1 className="text-xl font-bold">Unable to load your workspace</h1><p role="alert" className="text-sm text-ink-soft">{error}</p><Button variant="primary" onClick={() => void refresh()}>Retry connection</Button><Link href="/login" className="text-sm font-bold text-brand-700">Return to sign in</Link></div>;
  }
  if (loading || !state) {
    return (
      <div className="flex min-h-screen items-center justify-center gap-3 text-ink-faint">
        <Spinner />
        <span className="text-sm font-semibold">Loading your restaurant…</span>
      </div>
    );
  }

  if (!state.user.id) return null;

  const metrics = state.metrics;
  const groups = NAV.map((group) => ({
    ...group,
    items: group.items.filter((item) => !item.permission || allowed(item.permission)),
  })).filter((group) => group.items.length);

  const currentPage = NAV.flatMap((group) => group.items).find((item) => item.href === pathname)?.label ?? (pathname.startsWith("/checkout/") ? "Payment & checkout" : "Restaurant workspace");

  return (
    <div className="flex min-h-screen">
      <a href="#main-content" className="sr-only z-50 focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:rounded-lg focus:bg-white focus:p-3">Skip to content</a>
      {/* ---------------------------------------------------------------- sidebar */}
      <aside
        id="restaurant-navigation"
        className={`rms-sidebar fixed inset-y-0 left-0 z-40 flex w-[272px] max-w-[calc(100vw-32px)] shrink-0 flex-col border-r transition-transform lg:sticky lg:top-0 lg:h-screen lg:translate-x-0 ${
          navOpen ? "translate-x-0" : "-translate-x-full"
        }`}
      >
        <div className="flex min-h-[88px] items-center gap-3 border-b border-rule px-5 py-5">
          <span className="flex size-11 shrink-0 items-center justify-center overflow-hidden rounded-2xl bg-brand-500 text-base font-bold text-white">
            {state.settings.logoDataUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={state.settings.logoDataUrl} alt="" className="size-full bg-white object-contain" />
            ) : (
              state.restaurant.name.slice(0, 2).toUpperCase()
            )}
          </span>
          <div className="min-w-0">
            <p className="truncate text-base font-bold leading-tight text-ink">{state.restaurant.name}</p>
            <p className="mt-1 truncate text-caption text-ink-faint">{state.restaurant.tagline}</p>
          </div>
        </div>

        <nav aria-label="Restaurant navigation" className="scroll-y flex-1 px-3 py-5">
          {groups.map((group) => (
            <div key={group.label} className="mb-6">
              <p className="mb-2 px-3 text-caption font-semibold tracking-wide text-ink-faint">{group.label}</p>
              <ul className="flex flex-col gap-1">
                {group.items.map((item) => {
                  const active =
                    pathname === item.href ||
                    (item.href.startsWith("/admin/") && pathname === item.href);
                  const badge = item.badge ? item.badge(metrics) : null;
                  return (
                    <li key={item.href}>
                      <Link
                        href={item.href}
                        aria-current={active ? "page" : undefined}
                        className={`flex min-h-11 items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-semibold transition-colors ${
                          active ? "bg-brand-500 text-white shadow-sm ring-1 ring-inset ring-white/10" : "text-ink-soft hover:bg-paper-sunken hover:text-ink"
                        }`}
                      >
                        <Icon name={item.icon} className="size-5 shrink-0" />
                        <span className="truncate">{item.label}</span>
                        {badge !== null && badge !== undefined && badge !== 0 && (
                          <span
                            className="tnum ml-auto shrink-0 rounded-full px-1.5 py-0.5 text-caption font-bold"
                            style={{
                              background: active ? "rgba(255,255,255,0.24)" : "var(--color-ember-100)",
                              color: active ? "#fff" : "var(--color-ember-700)",
                            }}
                          >
                            {badge}
                          </span>
                        )}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}

        </nav>

        <div className="border-t border-rule px-4 py-4">
          <div className="flex items-center gap-2.5">
            <Avatar name={state.user.name} initials={state.user.initials} color={state.user.color} size={34} />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-bold text-ink">{state.user.name}</p>
              <p className="truncate text-xs text-ink-faint">{state.user.roleTitle}</p>
            </div>
            <button
              type="button"
              onClick={() => void signOut()}
              title="Sign out"
              aria-label="Sign out"
              className="flex size-11 shrink-0 items-center justify-center rounded-xl text-ink-faint hover:bg-paper-sunken hover:text-late"
            >
              <Icon name="logout" className="size-[18px]" />
            </button>
          </div>
        </div>
      </aside>

      {navOpen && (
        <button
          type="button"
          aria-label="Close navigation"
          className="fixed inset-0 z-30 bg-ink/40 lg:hidden"
          onClick={() => setNavOpen(false)}
        />
      )}

      {/* ------------------------------------------------------------------ main */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 flex min-h-[64px] items-center gap-2.5 border-b border-rule bg-paper-raised/95 px-3 py-2.5 backdrop-blur sm:min-h-[76px] sm:gap-3 sm:px-6 sm:py-3">
          <button
            type="button"
            aria-label="Open navigation"
            aria-expanded={navOpen}
            aria-controls="restaurant-navigation"
            className="flex size-11 shrink-0 items-center justify-center rounded-xl text-ink-soft hover:bg-paper-sunken lg:hidden"
            onClick={() => setNavOpen(true)}
          >
            <Icon name="menu" className="size-5" />
          </button>

          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
            <p className="min-w-0 max-w-full truncate text-base font-bold tracking-tight">{currentPage}</p>
            <span className="hidden text-xs font-medium text-ink-faint sm:inline">
              {businessDateNow()}
            </span>
            {state.tenant && (
              <span className="hidden 2xl:inline-flex"><Chip tone="neutral">
                <span className="font-mono text-caption">{state.tenant.code}</span>
              </Chip></span>
            )}
            <span className="hidden xl:inline-flex"><Chip tone={metrics.openOrders + metrics.sentOrders > 0 ? "brand" : "neutral"} dot>
              {metrics.openOrders + metrics.sentOrders} open ticket{metrics.openOrders + metrics.sentOrders === 1 ? "" : "s"}
            </Chip></span>
            <span className="hidden 2xl:inline-flex"><Chip tone={metrics.dirtyTables > 0 ? "warn" : "neutral"}>
              {metrics.occupiedTables}/{metrics.totalTables} tables
            </Chip></span>
          </div>

          <div className="ml-auto flex shrink-0 items-center gap-1.5 sm:gap-2">
            <NotificationCenter />
            <span className="hidden 2xl:inline-flex"><LiveBadge tone={metrics.lateKds > 0 ? "late" : "ok"}>
              {metrics.lateKds > 0 ? `${metrics.lateKds} late` : "Kitchen on time"}
            </LiveBadge></span>
            <div className="hidden text-right sm:block">
              <p className="tnum text-sm font-extrabold leading-none text-ink">{formatMoneyShort(metrics.netSalesToday)}</p>
              <p className="text-xs text-ink-faint">
                {metrics.checksToday} checks · avg {formatMoneyShort(metrics.averageCheck)}
              </p>
            </div>
            <button
              type="button"
              onClick={() => void refresh()}
              title="Refresh now"
              aria-label="Refresh now"
              className="flex size-11 shrink-0 items-center justify-center rounded-xl border border-rule text-ink-soft hover:bg-paper-sunken hover:text-ink"
            >
              <Icon name="refresh" className="size-[18px]" />
            </button>
          </div>
        </header>

        {state.demoMode && <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-amber-200/70 bg-warn-soft/70 px-4 py-2.5 text-caption text-ink-soft sm:px-6"><span><strong className="font-semibold">Demo workspace</strong> · Sample accounts and transactions. Use a separate clean restaurant for real service.</span><Link href="/platform" className="shrink-0 font-semibold text-brand-700 hover:underline">Platform console →</Link></div>}
        {error && <div role="alert" className="border-b border-amber-200 bg-warn-soft px-4 py-3 text-sm"><strong>Workspace update failed.</strong> {error} <button type="button" className="ml-2 font-bold underline" onClick={() => void refresh()}>Retry</button></div>}
        {allowed("pos.serve") && (metrics.readyForPickup ?? 0) > 0 && pathname !== "/service" && <div role="status" className="flex flex-wrap items-center justify-between gap-2 border-b border-brand-200 bg-brand-50 px-4 py-3 text-sm text-brand-800"><span className="flex items-center gap-2 font-bold"><Icon name="expo" className="size-4" />{metrics.readyForPickup} dish{metrics.readyForPickup === 1 ? " is" : "es are"} ready at the kitchen pass.</span><Link href="/service" className="font-extrabold underline">Collect food →</Link></div>}
        <main id="main-content" tabIndex={-1} className="min-w-0 flex-1">{children}</main>
      </div>
    </div>
  );
}

function LiveBadge({ children, tone }: { children: ReactNode; tone: Tone }) {
  return <Chip tone={tone} dot>{children}</Chip>;
}


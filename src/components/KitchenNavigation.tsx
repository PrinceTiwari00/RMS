"use client";

import { useState } from "react";
import Link from "next/link";
import { NAV } from "@/domain/navigation";
import { useStore } from "@/lib/store";
import { Icon } from "@/components/ui";

/** Manager-only navigation; capabilities still come from the staff session. */
export function KitchenNavigation() {
  const { user, allowed } = useStore();
  const [expanded, setExpanded] = useState(false);
  if (user?.role !== "manager") return null;
  const groups = NAV.map(group => ({ ...group, items: group.items.filter(item => !item.permission || allowed(item.permission)) })).filter(group => group.items.length);
  return <aside aria-label="Manager kitchen navigation" className={`rms-sidebar flex shrink-0 flex-col border-b border-rule lg:h-dvh lg:border-r lg:border-b-0 ${expanded ? "lg:w-56" : "lg:w-20"}`}>
    <button type="button" aria-label={expanded ? "Collapse navigation" : "Expand navigation"} aria-expanded={expanded} aria-controls="kitchen-navigation-links" onClick={() => setExpanded(value => !value)} className="flex min-h-16 items-center justify-center gap-2 px-3 text-sm font-bold text-ink">
      <Icon name="menu" className="size-5" /><span className={expanded ? "" : "lg:sr-only"}>Navigation</span>
    </button>
    <nav id="kitchen-navigation-links" aria-label="Restaurant navigation" className={`min-h-0 flex-1 overflow-y-auto px-2 pb-3 ${expanded ? "block" : "hidden lg:block"}`}>
      {groups.map(group => <div key={group.label} className="mb-3">
        <p className={expanded ? "px-2 py-2 text-xs font-semibold text-ink-faint" : "sr-only"}>{group.label}</p>
        {group.items.map(item => <Link key={item.href} href={item.href} title={item.label} aria-label={item.label} aria-current={item.href === "/kitchen" ? "page" : undefined} className={`flex min-h-11 items-center gap-3 rounded-xl px-3 py-2 text-sm font-semibold ${expanded ? "" : "justify-center"} ${item.href === "/kitchen" ? "bg-stage text-white" : "text-ink-soft hover:bg-paper-sunken hover:text-ink"}`}>
          <Icon name={item.icon} className="size-5 shrink-0" /><span className={expanded ? "" : "sr-only"}>{item.label}</span>
        </Link>)}
      </div>)}
    </nav>
  </aside>;
}

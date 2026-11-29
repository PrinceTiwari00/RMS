import type { Permission } from "@/domain/permissions";
import type { IconName } from "@/components/ui";
import type { BootstrapState } from "@/types";

export interface NavItem {
  href: string;
  label: string;
  icon: IconName;
  permission: Permission | null;
  /** Extra badge count pulled from the live metrics. */
  badge?: (metrics: BootstrapState["metrics"]) => number | string | null;
}

interface NavGroup {
  label: string;
  items: NavItem[];
}

export const NAV: NavGroup[] = [
  { label: "Service", items: [{ href: "/overview", label: "Service overview", icon: "chart", permission: null }] },
  {
    label: "Front of house",
    items: [
      { href: "/pos", label: "POS Terminal", icon: "pos", permission: "pos.open" },
      { href: "/service", label: "Food pickup", icon: "expo", permission: "pos.serve", badge: (metrics) => metrics.readyForPickup || null },
      {
        href: "/floor",
        label: "Floor Plan",
        icon: "floor",
        permission: "host.seat",
        badge: (metrics) => ((metrics.openHelpRequests ?? 0) + (metrics.pendingQrOrders ?? 0) + metrics.dirtyTables) || null,
      },
    ],
  },
  {
    label: "Back of house",
    items: [
      {
        href: "/kitchen",
        label: "Kitchen Display",
        icon: "kitchen",
        permission: "kds.view",
        badge: (metrics) => metrics.pendingKds || null,
      },
    ],
  },
  {
    label: "Configuration",
    items: [
      { href: "/admin/menu", label: "Menu & Modifiers", icon: "menu", permission: "admin.menu" },
      { href: "/admin/floorplan", label: "Floor Plan Builder", icon: "floor", permission: "admin.floorplan" },
      { href: "/admin/users", label: "Users & Permissions", icon: "users", permission: "admin.users" },
      { href: "/admin/qrcodes", label: "QR Codes", icon: "qr", permission: "admin.settings" },
      { href: "/admin/settings", label: "Settings", icon: "settings", permission: "admin.settings" },
    ],
  },
  {
    label: "Inventory",
    items: [
      {
        href: "/admin/inventory",
        label: "Inventory",
        icon: "inventory",
        permission: "admin.inventory",
        badge: (metrics) => metrics.lowStock || null,
      },
      { href: "/admin/waste", label: "Waste & Counts", icon: "waste", permission: "admin.waste" },
    ],
  },
  {
    label: "Labour",
    items: [
      { href: "/attendance", label: "My attendance", icon: "clock", permission: null },
      { href: "/admin/attendance", label: "Employee attendance", icon: "users", permission: "admin.timeclock" },
      { href: "/admin/schedule", label: "Shift Scheduler", icon: "schedule", permission: "admin.schedule" },
      { href: "/admin/timeclock", label: "Timesheet corrections", icon: "edit", permission: "admin.timeclock" },
    ],
  },
  {
    label: "Reports",
    items: [
      { href: "/admin/executive", label: "Executive Dashboard", icon: "chart", permission: "reports.executive" },
      { href: "/admin/pmix", label: "Product Mix", icon: "matrix", permission: "reports.pmix" },
      { href: "/admin/zreport", label: "Reconcile Day / Z Report", icon: "report", permission: "reports.zreport" },
    ],
  },
  {
    label: "Displays",
    items: [{ href: "/cfd", label: "Customer Display", icon: "display", permission: "guest.cfd" }],
  },
];

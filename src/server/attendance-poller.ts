import { all, withTenant } from "@/db/client";
import { listTenants, tenantScope } from "@/server/tenant";
import { syncAttendanceDevice } from "@/server/attendance-devices";
import { planFor } from "@/domain/plans";

const state = globalThis as typeof globalThis & { __rmsAttendanceTimer?: ReturnType<typeof setInterval>; __rmsAttendancePolling?: boolean };
/** Single-instance worker; only explicitly enabled devices are contacted. */
export function startAttendancePoller() {
  if (state.__rmsAttendanceTimer || process.env.NODE_ENV === "test" || process.env.VITEST) return;
  state.__rmsAttendanceTimer = setInterval(async () => {
    if (state.__rmsAttendancePolling) return;
    state.__rmsAttendancePolling = true;
    try {
      for (const tenant of listTenants()) {
        const permissions = planFor(tenant.plan).permissions;
        if (permissions && !permissions.includes("admin.timeclock")) continue;
        await withTenant(tenantScope(tenant), async () => {
          const due = all<{ id: string }>("SELECT id FROM attendance_devices WHERE enabled=1 AND auto_sync=1 AND last_attempt + interval_seconds*1000 <= ?", Date.now());
          for (const device of due) {
            try { await syncAttendanceDevice(device.id, "sync", null); }
            catch { /* The bounded error is saved on the device and shown in RMS. */ }
          }
        });
      }
    } catch { /* A failed tenant must not crash restaurant service. */ }
    finally { state.__rmsAttendancePolling = false; }
  }, 15000);
  state.__rmsAttendanceTimer.unref();
}

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { get, resetConnection, run } from "@/db/client";
import { seedIfEmpty } from "@/db/seed";
import { signInWithPin } from "@/server/staff";
import { loadUser } from "@/server/identity";
import { dispatch, routeTable } from "@/server/router";
import { PERMISSIONS, permissionsFor } from "@/domain/permissions";
import { planFor } from "@/domain/plans";
import "src/server/routes";
import type { SessionUser } from "@/types";

process.env.RMS_DB_PATH = ":memory:";
let manager: SessionUser;
beforeAll(() => {
  seedIfEmpty();
  manager = signInWithPin("1357", false).user;
});
afterAll(() => resetConnection());

describe("split-the-check retirement", () => {
  it("no longer registers the split preview endpoint, even for a legacy pos.split holder", async () => {
    const legacy = { ...manager, permissions: [...manager.permissions, "pos.split"] } as SessionUser;
    const result = await dispatch({
      method: "GET",
      segments: ["orders", "order", "split"],
      query: new URLSearchParams("mode=even"),
      body: {},
      user: legacy,
    });
    expect(result.kind).toBe("no-match");
    expect(routeTable().some((entry) => entry.pattern.endsWith("/split"))).toBe(false);
  });

  it("drops pos.split from the catalogue, every role and the starter plan", () => {
    expect(Object.keys(PERMISSIONS)).not.toContain("pos.split");
    for (const role of ["manager", "server", "cashier", "shift_lead", "cook", "host", "bartender", "expo"] as const) {
      expect(permissionsFor(role, ["*"]), role).not.toContain("pos.split");
    }
    expect(planFor("free").permissions).not.toContain("pos.split");
  });

  it("keeps multi-tender payment and checkout rights intact", () => {
    for (const role of ["manager", "server", "cashier", "shift_lead"] as const) {
      expect(permissionsFor(role), role).toContain("pos.checkout");
    }
    expect([...permissionsFor("server")].sort()).toEqual(
      ["pos.open", "pos.send", "pos.serve", "pos.fire", "pos.checkout", "host.seat", "kds.view"].sort(),
    );
  });

  it("treats a persisted legacy pos.split grant as inert without disturbing the rest", () => {
    const role = get<{ id: string }>("SELECT id FROM roles WHERE name='manager'")!.id;
    const before = loadUser(manager.id)!.permissions;
    run("INSERT OR IGNORE INTO role_permissions(role_id,permission) VALUES(?,?)", role, "pos.split");
    expect(loadUser(manager.id)!.permissions).toEqual(before);
    expect(before).toContain("pos.checkout");
  });
});

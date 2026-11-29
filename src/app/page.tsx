import { redirect } from "next/navigation";
import { ensureDatabase } from "@/db/boot";
import { landingFor } from "@/domain/permissions";
import { platformSetupRequired } from "@/server/platform";
import { currentStaffContext } from "@/server/request-tenant";

export const dynamic = "force-dynamic";

/**
 * Landing route.
 *
 * There is no generic "home" screen: each role has its own natural starting
 * point, so an authenticated employee is sent to the first screen their
 * permissions actually allow. That keeps a cook out of the POS and a server out
 * of the kitchen board without anybody having to configure a homepage.
 */
export default async function IndexPage() {
  ensureDatabase();
  const context = await currentStaffContext();
  if (!context) {
    // No staff session: the very first visitor on a new deployment belongs in
    // the platform console, because that is where restaurants are created.
    if (platformSetupRequired()) redirect("/platform");
    redirect("/login");
  }
  redirect(landingFor(context.user.permissions));
}

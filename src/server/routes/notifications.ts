import { route } from "@/server/router";
import { num } from "@/server/coerce";
import { notificationFeed, readNotification, readNotificationsThrough } from "@/server/notifications";

route("GET", "notifications", null, ({ user }) => notificationFeed(user));
route("POST", "notifications/read-all", null, ({ user, body }) => {
  readNotificationsThrough(num(body, "throughSequence", 0), user);
  return notificationFeed(user);
});
route("POST", "notifications/:id/read", null, ({ user, params }) => {
  readNotification(params.id, user);
  return { ok: true };
});

import { route } from "@/server/router";
import { decideVisitRequest, pendingVisitRequests } from "@/server/table-visits";
import { str } from "@/server/coerce";

route("GET", "visit-requests", "host.seat", () => ({ requests: pendingVisitRequests() }));
route("POST", "visit-requests/:id/approve", "host.seat", ({ params, user }) => decideVisitRequest(params.id, true, user));
route("POST", "visit-requests/:id/decline", "host.seat", ({ params, body, user }) => decideVisitRequest(params.id, false, user, str(body, "note")));

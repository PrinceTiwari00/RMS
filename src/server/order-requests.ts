import { createHash } from "node:crypto";
import { get, run, tx } from "@/db/client";
import { nowStamp } from "@/domain/time";
import { badRequest, conflict } from "@/server/router";

/** Successful mutations are replayable; failed attempts leave no request or business records. */
export function orderRequest<T>(scope: string, requestId: string | undefined, input: unknown, action: () => T): T {
  if (requestId === undefined) return tx(action);
  if (!/^[a-zA-Z0-9_-]{16,80}$/.test(requestId)) throw badRequest("Invalid order request ID");
  const fingerprint = createHash("sha256").update(JSON.stringify(input)).digest("hex");
  return tx(() => {
    const previous = get<{ fingerprint: string; result: string }>("SELECT fingerprint,result FROM order_requests WHERE scope=? AND request_id=?", scope, requestId);
    if (previous) {
      if (previous.fingerprint !== fingerprint) throw conflict("This request ID was already used with different details");
      return JSON.parse(previous.result) as T;
    }
    const result = action();
    run("INSERT INTO order_requests (scope,request_id,fingerprint,result,created_at) VALUES (?,?,?,?,?)", scope, requestId, fingerprint, JSON.stringify(result), nowStamp());
    return result;
  });
}

import { NextResponse } from "next/server";
import { created, route } from "@/server/router";
import { addDayBookEntry, dayBookCsv, dayBookReport, voidDayBookEntry } from "@/server/daybook";
import { q, str } from "@/server/coerce";
import { businessDateNow } from "@/domain/time";

route("GET", "reports/daybook", "reports.zreport", ({ query }) => dayBookReport(q(query, "date", businessDateNow())));
route("GET", "reports/daybook/export", "reports.zreport", ({ query }) => {
  const report = dayBookReport(q(query, "date", businessDateNow()));
  return new NextResponse(dayBookCsv(report), { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="day-book-${report.date}.csv"`, "Cache-Control": "private, no-store" } });
});
route("POST", "reports/daybook/entries", "reports.zreport", ({ body, user }) => created({ entry: addDayBookEntry({ date: str(body, "date", businessDateNow()), kind: str(body, "kind"), amount: str(body, "amount"), category: str(body, "category"), method: str(body, "method"), description: str(body, "description"), party: str(body, "party"), reference: str(body, "reference"), requestId: str(body, "requestId") }, user) }));
route("POST", "reports/daybook/entries/:id/void", "reports.zreport", ({ params, body, user }) => ({ entry: voidDayBookEntry(params.id, str(body, "reason"), user) }));

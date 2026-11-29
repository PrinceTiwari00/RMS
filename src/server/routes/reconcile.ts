import { all } from "@/db/client";
import { created, route } from "@/server/router";
import { q, str } from "@/server/coerce";
import { businessDateNow } from "@/domain/time";
import { addReconcileEntry, openReconciliationDay, reconciliationReport, reviewReconciliation, saveReconcileDraft } from "@/server/reconciliation";

route("GET","reports/reconcile","reports.zreport",({query})=>{
  const date=q(query,"date",businessDateNow());
  return {report:reconciliationReport(date),currentDate:businessDateNow(),dates:all<{date:string;status:string}>("SELECT business_date AS date,status FROM business_days ORDER BY business_date DESC"),serverTime:Date.now()};
});
route("POST","reports/reconcile/open","reports.zreport",({body,user})=>({report:openReconciliationDay(str(body,"date",businessDateNow()),{cash:body.cash,bank:body.bank},user),serverTime:Date.now()}));
route("PUT","reports/reconcile/draft","reports.zreport",({body,user})=>({report:saveReconcileDraft(str(body,"date",businessDateNow()),body,body.revision,user),serverTime:Date.now()}));
route("POST","reports/reconcile/entries","reports.zreport",({body,user})=>created({...addReconcileEntry(str(body,"date",businessDateNow()),body,user),serverTime:Date.now()}));
route("POST","reports/reconcile/review","reports.zreport",({body,user})=>({report:reviewReconciliation(str(body,"date",businessDateNow()),body,user)}));

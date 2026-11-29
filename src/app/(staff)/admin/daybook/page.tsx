import { redirect } from "next/navigation";
/** Existing bookmarks lead to the combined reconciliation workflow. */
export default async function DayBookRedirect({searchParams}:{searchParams:Promise<{date?:string}>}) {
  const {date}=await searchParams;
  redirect(`/admin/zreport${date?`?date=${encodeURIComponent(date)}`:""}`);
}

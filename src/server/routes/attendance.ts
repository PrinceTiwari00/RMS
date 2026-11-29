import { NextResponse } from "next/server";
import { all } from "@/db/client";
import { route, badRequest } from "@/server/router";
import { attendanceCsv, attendancePreferences, attendanceRange, attendanceReport, myAttendance, punchBreak, saveAttendancePreferences } from "@/server/attendance";
import { attendanceDevices, mapDeviceEmployee, saveAttendanceDevice, syncAttendanceDevice } from "@/server/attendance-devices";
import { getStaff } from "@/server/staff";
import { bool, num, optStr, q, required, str } from "@/server/coerce";
import { businessDateNow } from "@/domain/time";

route("GET", "attendance/me", null, ({ user, query }) => myAttendance(user, q(query, "from", businessDateNow()), q(query, "to", businessDateNow())));
route("POST", "attendance/me/break", null, ({ user, body }) => {
  const action = str(body, "action");
  if (action !== "start" && action !== "end") throw badRequest("Choose start or end break");
  return { entry: punchBreak(user, action) };
});
route("GET", "attendance", "admin.timeclock", ({ query }) => attendanceReport(q(query, "from", businessDateNow()), q(query, "to", q(query, "from", businessDateNow())), q(query, "employeeId") || undefined));
route("GET", "attendance/export", "admin.timeclock", ({ query }) => {
  const report = attendanceReport(q(query, "from", businessDateNow()), q(query, "to", q(query, "from", businessDateNow())));
  return new NextResponse(attendanceCsv(report, q(query, "view") === "monthly"), { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="attendance-${report.from}-${report.to}.csv"`, "Cache-Control": "private, no-store" } });
});
route("GET", "attendance/settings", "admin.timeclock", () => attendancePreferences());
route("PATCH", "attendance/settings", "admin.timeclock", ({ body, user }) => saveAttendancePreferences(num(body, "graceMinutes"), user));
route("GET", "attendance/devices", "admin.timeclock", () => ({ devices: attendanceDevices(), staff: getStaff(), ...attendancePreferences() }));
route("POST", "attendance/devices", "admin.settings", ({ body, user }) => ({ device: saveAttendanceDevice({ id: optStr(body, "id"), name: required(body, "name", "A device name"), ip: required(body, "ip", "The terminal IP"), port: num(body, "port", 4370), commKey: optStr(body, "commKey"), enabled: bool(body, "enabled", true), autoSync: bool(body, "autoSync", false), intervalSeconds: num(body, "intervalSeconds", 60) }, user) }));
route("POST", "attendance/devices/:id/sync", "admin.timeclock", ({ params, user }) => syncAttendanceDevice(params.id, "sync", user));
route("POST", "attendance/devices/:id/test", "admin.timeclock", ({ params, user }) => syncAttendanceDevice(params.id, "test", user));
route("POST", "attendance/devices/:id/map", "admin.timeclock", ({ params, body, user }) => mapDeviceEmployee(params.id, required(body, "userId", "A device user ID"), str(body, "employeeId"), user));
route("GET", "attendance/punches", "admin.timeclock", ({ query }) => {
  const from = q(query, "from", businessDateNow()), to = q(query, "to", from);
  attendanceRange(from, to);
  return { punches: all(`SELECT p.id,p.punched_at AS "punchedAt",p.source,p.kind,p.device_user_id AS "deviceUserId",e.name AS "employeeName",d.name AS "deviceName" FROM attendance_punches p LEFT JOIN employees e ON e.id=p.employee_id LEFT JOIN attendance_devices d ON d.id=p.device_id WHERE substr(p.punched_at,1,10) BETWEEN ? AND ? ORDER BY p.punched_at DESC LIMIT 1000`, from, to) };
});

import { http, HttpResponse, delay } from "msw";
import { format } from "date-fns";
import {
  AppointmentRequestStatus,
  BookAppointmentInput,
  ChangeAppointmentStatusInput,
  CreateAppointmentRequestInput,
  DEFAULT_FOLLOW_UP_RULES,
  REQUESTS_NOT_ON_PLAN,
  RESTRICTED_BOOKING_MESSAGE,
  TIER_LIMITS,
  RescheduleAppointmentInput,
  canReschedule,
  canTransition,
  chairNotBookable,
  findConflict,
  isDueItemOpen,
  outsideClinicHours,
  requestDayClosed,
  holdsRole,
  rolesCan,
  worksAt,
  type Appointment,
  type AppointmentRequest,
} from "@pedia/shared";
import { env } from "@/lib/env";
import { activeBranch, sessionOf, usableBranchesOf } from "@/mocks/access";
import { currentAccount, currentClinicId, db, persist } from "@/mocks/db";
import { cancelQueued, queueBookingMessages, queueMessage } from "@/mocks/outbox";
import { EARLY_NO_SHOW, canMarkNoShow, whenProblem } from "./booking";

const url = (p: string) => `${env.apiUrl}${p}`;
/**
 * #10: may the caller change this branch's appointment? The Owner (`branches.all`) anywhere, anyone else at a branch
 * they work at (a parent's are every open one). Out of reach answers as if it weren't there (the API's `reachesBranch`).
 */
const reaches = (request: Request, branchId: string) => {
  const session = sessionOf(request)!;
  return rolesCan(session.roles, "branches.all") || usableBranchesOf(session).some((b) => b.id === branchId);
};
const byStart = (a: Appointment, b: Appointment) => a.startsAt.localeCompare(b.startsAt);

/**
 * 400 for unknown references, a chair at another branch, or a time the clinic is closed; 409 for a double-booking.
 * Undefined when the slot is free. Conflicts are checked across every branch: a dentist can't be in two places.
 */
function rejectSlot(slot: Appointment) {
  const dentist = db.staff.find((s) => s.id === slot.dentistId && holdsRole(s, "dentist")); // a second role counts (#39)
  if (!dentist) return new HttpResponse("Unknown dentist", { status: 400 });
  const branch = db.branches.find((b) => b.id === slot.branchId);
  if (!branch || branch.archived) return new HttpResponse("This branch isn't taking bookings", { status: 400 });
  if (!worksAt(dentist, branch)) return new HttpResponse(`${dentist.fullName} doesn't work at this branch`, { status: 400 });
  const chair = db.chairs.find((c) => c.id === slot.chairId && c.branchId === slot.branchId);
  if (!chair) return new HttpResponse("Choose a chair at this branch", { status: 400 });
  if (chair.archived) return new HttpResponse(chairNotBookable(chair.name), { status: 400 });
  const closed = outsideClinicHours(slot.startsAt, slot.durationMin, branch.openingHours);
  if (closed) return new HttpResponse(closed, { status: 400 });
  const conflict = findConflict(slot, db.appointments);
  if (!conflict) return undefined;
  const who =
    conflict.on === "chair"
      ? db.chairs.find((c) => c.id === conflict.appointment.chairId)?.name
      : db.staff.find((s) => s.id === conflict.appointment.dentistId)?.fullName;
  const when = format(new Date(conflict.appointment.startsAt), "h:mm a");
  return new HttpResponse(`${who} is already booked at ${when}`, { status: 409 });
}

/** API contract for apps/api's AppointmentsController. */
export const appointmentHandlers = [
  // The active branch's appointments starting in [from, to). Both are ISO timestamps.
  http.get(url("/appointments"), async ({ request }) => {
    await delay(100);
    const params = new URL(request.url).searchParams;
    const from = new Date(params.get("from") ?? 0).getTime();
    const to = new Date(params.get("to") ?? 8.64e15).getTime();
    const branchId = activeBranch(request).id;
    const rows = db.appointments.filter((a) => {
      const t = new Date(a.startsAt).getTime();
      return a.branchId === branchId && t >= from && t < to;
    });
    return HttpResponse.json(rows.sort(byStart));
  }),

  http.get(url("/patients/:id/appointments"), async ({ params }) => {
    await delay(100);
    return HttpResponse.json(db.appointments.filter((a) => a.patientId === params.id).sort(byStart));
  }),

  http.post(url("/appointments"), async ({ request }) => {
    const parsed = BookAppointmentInput.safeParse(await request.json());
    if (!parsed.success) return HttpResponse.json(parsed.error.issues, { status: 400 });
    const patient = db.patients.find((p) => p.id === parsed.data.patientId);
    if (!patient) return new HttpResponse("Patient not found", { status: 404 });
    if (patient.restrictedAt) return new HttpResponse(RESTRICTED_BOOKING_MESSAGE, { status: 409 }); // B13c2b E7
    // A procedure and follow-up rule that exist (#28), then a start from now to the horizon (#6).
    const { procedureCode, sourceRuleId, startsAt } = parsed.data;
    if (procedureCode !== undefined && !db.procedures.some((p) => p.code === procedureCode)) return new HttpResponse("Unknown procedure", { status: 400 });
    if (sourceRuleId !== undefined && !DEFAULT_FOLLOW_UP_RULES.some((r) => r.id === sourceRuleId)) {
      return new HttpResponse("Unknown follow-up rule", { status: 400 });
    }
    const when = whenProblem(new Date(startsAt));
    if (when) return new HttpResponse(when, { status: 400 });
    const branchId = activeBranch(request).id; // booked at the branch this device is on
    const appointment: Appointment = { ...parsed.data, id: crypto.randomUUID(), clinicId: currentClinicId(), branchId, status: "booked" };
    const rejected = rejectSlot(appointment);
    if (rejected) return rejected;
    db.appointments.push(appointment);
    // Booked from the due list: the patient's earliest open item for that rule is now booked.
    if (appointment.sourceRuleId) {
      const due = db.dueItems
        .filter((i) => i.patientId === appointment.patientId && i.ruleId === appointment.sourceRuleId && isDueItemOpen(i, db.appointments))
        .sort((a, b) => a.dueOn.localeCompare(b.dueOn))[0];
      if (due) due.appointmentId = appointment.id;
    }
    queueBookingMessages(appointment); // a confirmation now, a reminder the day before
    persist();
    return HttpResponse.json(appointment, { status: 201 });
  }),

  http.put(url("/appointments/:id"), async ({ params, request }) => {
    const appointment = db.appointments.find((a) => a.id === params.id && reaches(request, a.branchId)); // #10
    if (!appointment) return new HttpResponse("Appointment not found", { status: 404 });
    const parsed = RescheduleAppointmentInput.safeParse(await request.json());
    if (!parsed.success) return HttpResponse.json(parsed.error.issues, { status: 400 });
    if (!canReschedule(appointment.status)) {
      return new HttpResponse("Only booked or confirmed appointments can be moved", { status: 409 });
    }
    // Only a new time is checked: a booked one whose hour has come can still change chair or dentist.
    const when = new Date(parsed.data.startsAt).getTime() !== new Date(appointment.startsAt).getTime() && whenProblem(new Date(parsed.data.startsAt));
    if (when) return new HttpResponse(when, { status: 400 });
    const moved = { ...appointment, ...parsed.data };
    const rejected = rejectSlot(moved);
    if (rejected) return rejected;
    Object.assign(appointment, parsed.data);
    cancelQueued(appointment.id); // the old time's reminder must not go out
    queueBookingMessages(appointment);
    persist();
    return HttpResponse.json(appointment);
  }),

  http.post(url("/appointments/:id/status"), async ({ params, request }) => {
    const appointment = db.appointments.find((a) => a.id === params.id && reaches(request, a.branchId)); // #10
    if (!appointment) return new HttpResponse("Appointment not found", { status: 404 });
    const parsed = ChangeAppointmentStatusInput.safeParse(await request.json());
    if (!parsed.success) return HttpResponse.json(parsed.error.issues, { status: 400 });
    // Confirm-only callers (a parent) can't check in, cancel or mark a no-show.
    const session = sessionOf(request);
    if (parsed.data.status !== "confirmed" && !(session && rolesCan(session.roles, "appointments.manage"))) {
      return new HttpResponse("You can confirm this appointment. To change it, call the clinic.", { status: 403 });
    }
    if (!canTransition(appointment.status, parsed.data.status)) {
      return new HttpResponse(`Can't go from ${appointment.status} to ${parsed.data.status}`, { status: 409 });
    }
    if (parsed.data.status === "no_show" && !canMarkNoShow(appointment)) return new HttpResponse(EARLY_NO_SHOW, { status: 409 });
    Object.assign(appointment, parsed.data);
    if (appointment.status === "cancelled" || appointment.status === "no_show") cancelQueued(appointment.id);
    if (appointment.status === "no_show") {
      queueMessage({ kind: "missed_appointment", patientId: appointment.patientId, appointmentId: appointment.id, startsAt: appointment.startsAt, dentistId: appointment.dentistId, sendAt: new Date().toISOString() });
    }
    persist();
    return HttpResponse.json(appointment);
  }),

  // Parent requests from the portal, newest first. ?status=pending narrows it (the staff inbox).
  http.get(url("/appointment-requests"), async ({ request }) => {
    await delay(100);
    const status = AppointmentRequestStatus.safeParse(new URL(request.url).searchParams.get("status"));
    const rows = db.appointmentRequests.filter((r) => !status.success || r.status === status.data);
    return HttpResponse.json(rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
  }),

  http.get(url("/patients/:id/appointment-requests"), async ({ params }) => {
    await delay(100);
    const rows = db.appointmentRequests.filter((r) => r.patientId === params.id);
    return HttpResponse.json(rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
  }),

  http.post(url("/patients/:id/appointment-requests"), async ({ params, request }) => {
    const patient = db.patients.find((p) => p.id === params.id);
    if (!patient) return new HttpResponse("Patient not found", { status: 404 });
    if (!TIER_LIMITS[currentAccount().tier].appointmentRequests) return new HttpResponse(REQUESTS_NOT_ON_PLAN, { status: 409 });
    const parsed = CreateAppointmentRequestInput.safeParse(await request.json());
    if (!parsed.success) return HttpResponse.json(parsed.error.issues, { status: 400 });
    if (parsed.data.preferredDate < format(new Date(), "yyyy-MM-dd")) {
      return new HttpResponse("Pick today or a later date", { status: 400 });
    }
    // Issue 13, as the API: a weekday no active branch opens.
    const closed = requestDayClosed(parsed.data.preferredDate, db.branches.filter((b) => !b.archived).map((b) => b.openingHours));
    if (closed) return new HttpResponse(closed, { status: 400 });
    if (db.appointmentRequests.some((r) => r.patientId === patient.id && r.status === "pending")) {
      return new HttpResponse("You already have a request waiting. The clinic will call you to book it.", { status: 409 });
    }
    const guardianId = sessionOf(request)?.guardianId ?? (patient.guardians.find((g) => g.isPrimary) ?? patient.guardians[0]).id;
    const row: AppointmentRequest = {
      ...parsed.data,
      id: crypto.randomUUID(),
      clinicId: currentClinicId(),
      patientId: patient.id,
      guardianId,
      status: "pending",
      createdAt: new Date().toISOString(),
    };
    db.appointmentRequests.push(row);
    persist();
    return HttpResponse.json(row, { status: 201 });
  }),

  http.post(url("/appointment-requests/:id/handled"), async ({ params }) => {
    const row = db.appointmentRequests.find((r) => r.id === params.id);
    if (!row) return new HttpResponse("Request not found", { status: 404 });
    row.status = "handled";
    persist();
    return HttpResponse.json(row);
  }),
];

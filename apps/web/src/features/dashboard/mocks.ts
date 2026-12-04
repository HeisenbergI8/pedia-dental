import { http, HttpResponse, delay } from "msw";
import {
  FinanceExport, RESTRICTED_NAME, TIER_LIMITS, exportMonthRefusal, exportPeriod, featureMessage, financeExportRecord, financeExportRow,
  financeExportSummary, financeSummary, reportBranchLabel, todaySummary,
} from "@pedia/shared";
import { manilaDay } from "@/features/billing/manila-time";
import { byReceived } from "@/features/billing/mocks";
import { env } from "@/lib/env";
import { recordAudit, reportBranches, sessionOf } from "@/mocks/access";
import { today as clockToday } from "@/mocks/clock";
import { currentAccount, db, type Db } from "@/mocks/db";

const url = (p: string) => `${env.apiUrl}${p}`;

/** API contract for apps/api's ReportsController. Computed on every request; no totals are stored. */
const dayParam = (request: Request) => new URL(request.url).searchParams.get("today") ?? clockToday();
/** apps/api reports.service dayRefusal: a real day, from 2000 to the end of the sixth year ahead, past the 5-year booking horizon (bot report #24). */
function dayRefusal(day: string) {
  const real = /^\d{4}-\d{2}-\d{2}$/.test(day) && new Date(`${day}T00:00:00Z`).toISOString().startsWith(day); // 2026-02-30 rolls over
  if (!real) return new HttpResponse("today must be YYYY-MM-DD", { status: 400 });
  const [first, last] = ["2000-01-01", `${Number(clockToday().slice(0, 4)) + 6}-12-31`];
  return day < first || day > last ? new HttpResponse(`today must be a day from ${first} to ${last}`, { status: 400 }) : undefined;
}

/**
 * The branches' share of the account, for the branch-level reports: their appointments, invoices and payments, with
 * every account-level collection (patients, staff, visits) as is. One branch, or all of them for the Owner's
 * "All branches" total (decision #20): the same report over more rows, never a new report type.
 */
const branchView = (all: Db, branchIds: string[]): Db => ({
  ...all,
  appointments: all.appointments.filter((a) => branchIds.includes(a.branchId)),
  invoices: all.invoices.filter((i) => branchIds.includes(i.branchId)),
  payments: all.payments.filter((p) => branchIds.includes(p.branchId)),
});

export const dashboardHandlers = [
  // ?today=YYYY-MM-DD (the clinic's local day; defaults to now). ?branch= a branch id or `all` (reportBranches).
  http.get(url("/reports/finance"), async ({ request }) => {
    await delay(100);
    const today = dayParam(request);
    const refused = dayRefusal(today);
    if (refused) return refused;
    const branches = reportBranches(request);
    if (branches instanceof Response) return branches;
    return HttpResponse.json(financeSummary(branchView(db, branches), today));
  }),

  // Finance export (Pro; decisions 2026-12-04): apps/api ReportsService.financeExport. 409 plan → 400 month → 403
  // branches; the month's summary (the dashboard's, for the period's last day) and its payment rows; one `export`
  // audit entry, written here because its name carries the month (the gate's rule has no static `audit`).
  http.post(url("/reports/finance/exports"), async ({ request }) => {
    await delay(100);
    const session = sessionOf(request)!;
    const account = currentAccount();
    if (!TIER_LIMITS[account.tier].financeExport) return new HttpResponse(featureMessage(account.tier, "financeExport"), { status: 409 });
    const today = clockToday();
    const asked = new URL(request.url).searchParams;
    const month = asked.get("month") ?? today.slice(0, 7);
    const refusal = exportMonthRefusal(month, today);
    if (refusal) return new HttpResponse(refusal, { status: 400 });
    const branches = reportBranches(request);
    if (branches instanceof Response) return branches;
    const { first, next, through } = exportPeriod(month, today);
    const view = branchView(db, branches);
    const payments = view.payments.filter((p) => { const d = manilaDay(p.receivedAt); return d >= first && d < next; }).sort(byReceived);
    const nameOf = (id: string) => {
      const p = db.patients.find((x) => x.id === id);
      return !p || p.restrictedAt ? RESTRICTED_NAME : `${p.firstName} ${p.lastName}`;
    };
    const branchName = (id: string) => db.branches.find((b) => b.id === id)?.name ?? id;
    const branchLabel = reportBranchLabel(asked.get("branch"), branches, db.branches);
    recordAudit(session, "export", financeExportRecord(month, branchLabel));
    return HttpResponse.json(FinanceExport.parse({
      month, through, generatedAt: new Date().toISOString(), clinicName: account.name, branchLabel, requestedBy: session.name,
      summary: financeExportSummary(financeSummary(view, through), db.procedures),
      payments: payments.map((p) => financeExportRow(p, nameOf(p.patientId), branchName(p.branchId))),
    }));
  }),

  // Today at a glance, for every staff role. Same ?today= rule. The birthday job is NOT run here: opening
  // the dashboard must not send texts as a side effect.
  http.get(url("/reports/today"), async ({ request }) => {
    await delay(100);
    const today = dayParam(request);
    const refused = dayRefusal(today);
    if (refused) return refused;
    const branches = reportBranches(request);
    if (branches instanceof Response) return branches;
    // B13c2b E6: no name or birthday for a restricted child (the API's PatientsService.basics).
    return HttpResponse.json(todaySummary({ ...branchView(db, branches), patients: db.patients.filter((p) => !p.restrictedAt) }, today));
  }),
];

import { BadRequestException, ConflictException, Injectable } from "@nestjs/common";
import {
  FinanceExport, FinanceSummary, RESTRICTED_NAME, TIER_LIMITS, TodaySummary, exportMonthRefusal, exportPeriod, featureMessage,
  financeExportRecord, financeExportRow, financeExportSummary, isBirthdayOn, reportBranchLabel, summarizeFinance, todaySummary,
  unpaidSince, type Payment,
} from "@pedia/shared";
import { addDays, format, isValid, parseISO, startOfWeek } from "date-fns";
import { AppointmentRecordsService } from "../appointments/appointment-records.service";
import { AppointmentRequestsService } from "../appointments/appointment-requests.service";
import { AuditService } from "../audit/audit.service";
import { BillingRecordsService } from "../billing-records/billing-records.service";
import { byStartThenChair } from "../appointments/appointment.rows";
import type { ClinicIdentity } from "../auth/identity.service";
import { ClinicService } from "../clinic/clinic.service";
import { Clock } from "../common/clock";
import { refuse } from "../common/refusal";
import { requireContext } from "../common/request-context";
import { MessageQueueService } from "../message-queue/message-queue.service";
import { PatientsService } from "../patients/patients.service";
import { VisitDaysService } from "../visits/visit-days.service";
import { reportBranches } from "./report-branches";

const DAY = /^\d{4}-\d{2}-\d{2}$/; // dashboard/mocks.ts:12
/** The clinic day's start as an instant: Manila midnight (E3), whatever the process zone. */
const manilaMidnight = (day: string) => new Date(`${day}T00:00:00+08:00`);
/** The shape, and a real calendar day: 2026-02-30 would throw in date-fns (a 500) where a 400 is meant. */
const BAD_DAY = "today must be YYYY-MM-DD";
const isDay = (day: string) => DAY.test(day) && isValid(parseISO(day)) && format(parseISO(day), "yyyy-MM-dd") === day;
/**
 * Bot report #24: a real day the database can't window (1900, 9999) was a 500. Reports reach back to 2000 and up to
 * the end of the sixth year ahead (past the 5-year booking horizon, so a booked day has a report); outside that is a 400 naming the range. `today` is the clinic's real day.
 */
export function dayRefusal(day: string, today: string): string | undefined {
  if (!isDay(day)) return BAD_DAY;
  const [first, last] = ["2000-01-01", `${Number(today.slice(0, 4)) + 6}-12-31`];
  return day < first || day > last ? `today must be a day from ${first} to ${last}` : undefined;
}

/**
 * features/dashboard/mocks.ts:38–47: todaySummary over the branches' share of the account, computed on every request.
 * Not audited (decision 6); the finance export is (finance export decision 9). The inputs are narrowed to what the summary can use: today's appointments, the week's
 * patients' visit days, the pending requests, every patient's name and birthday.
 */
@Injectable()
export class ReportsService {
  constructor(
    private readonly records: AppointmentRecordsService,
    private readonly visitDays: VisitDaysService,
    private readonly patients: PatientsService,
    private readonly clinic: ClinicService,
    private readonly requests: AppointmentRequestsService,
    private readonly billing: BillingRecordsService,
    private readonly clock: Clock,
    private readonly messages: MessageQueueService,
    private readonly audit: AuditService,
  ) {}

  /**
   * GET /reports/finance (dashboard/mocks.ts:29–36): 400 day → 403 branches → summarizeFinance over SQL facts (E7).
   * Not audited (B8 question 4).
   */
  async finance(who: ClinicIdentity, day: string | undefined, branch: string | undefined): Promise<FinanceSummary> {
    const today = this.day(day);
    const branchIds = await this.branchesFor(who, branch);
    return this.summaryOf(branchIds, today);
  }

  /**
   * POST /reports/finance/exports (finance export, Pro): 409 plan → 400 month → 403 branches, then the month's summary
   * (the dashboard's, for the period's last day), its payment rows with names, and one `export` audit entry, written
   * only after every check passed. The browser builds the .xlsx.
   */
  async financeExport(who: ClinicIdentity, asked: string | undefined, branch: string | undefined): Promise<FinanceExport> {
    const tier = await this.clinic.tier();
    if (!TIER_LIMITS[tier].financeExport) throw new ConflictException(featureMessage(tier, "financeExport"));
    const today = this.clock.today();
    const month = asked ?? today.slice(0, 7);
    const refusal = exportMonthRefusal(month, today);
    if (refusal) throw new BadRequestException(refusal);
    const branchIds = await this.branchesFor(who, branch);
    const { first, next, through } = exportPeriod(month, today);
    const [summary, payments, every, procedures, clinicName] = await Promise.all([
      this.summaryOf(branchIds, through),
      this.billing.paymentsBetween(branchIds, manilaMidnight(first), manilaMidnight(next)),
      this.clinic.branches(),
      this.clinic.procedures(),
      this.clinic.name(),
    ]);
    const names = await this.patients.exportNamesOf(payments.map((p) => p.patientId));
    const branchName = (id: string) => every.find((b) => b.id === id)?.name ?? id;
    const branchLabel = reportBranchLabel(branch, branchIds, every);
    await this.audit.record("export", financeExportRecord(month, branchLabel));
    return FinanceExport.parse({
      month, through, generatedAt: this.clock.now().toISOString(), clinicName, branchLabel, requestedBy: who.user.name,
      summary: financeExportSummary(summary, procedures),
      payments: payments.map((p) => financeExportRow(p, names.get(p.patientId) ?? RESTRICTED_NAME, branchName(p.branchId))),
    });
  }

  /** The dashboard's numbers for these branches on `today` (B8 E7): summarizeFinance over SQL facts. */
  private async summaryOf(branchIds: string[], today: string): Promise<FinanceSummary> {
    const done = (await this.records.inWindow(branchIds, manilaMidnight(unpaidSince(today)), addDays(manilaMidnight(today), 1))).filter((a) => a.status === "done");
    return FinanceSummary.parse(summarizeFinance(await this.billing.financeFacts(branchIds, today, done), today));
  }

  /**
   * GET /payments: the day's collections (billing/mocks.ts:97–106), payments and refunds received on the clinic's day
   * at the device's branch or the ?branch= one. Branches first, as the mock; an unparsable date lists nothing (its
   * string compare). Not audited (B8 question 4).
   */
  async collections(who: ClinicIdentity, date: string | undefined, branch: string | undefined): Promise<Payment[]> {
    const day = date ?? this.clock.today();
    const branchIds = await this.branchesFor(who, branch);
    if (dayRefusal(day, this.clock.today())) return [];
    return this.billing.paymentsBetween(branchIds, manilaMidnight(day), addDays(manilaMidnight(day), 1));
  }

  /** GET /reports/today: 400 day → 403 branches → the summary. */
  async today(who: ClinicIdentity, day: string | undefined, branch: string | undefined): Promise<TodaySummary> {
    const today = this.day(day);
    const branchIds = await this.branchesFor(who, branch);
    const monday = format(startOfWeek(parseISO(today), { weekStartsOn: 1 }), "yyyy-MM-dd");
    const [from, to] = [manilaMidnight(today), addDays(manilaMidnight(today), 1)];
    const [todays, weekDone, weekVisitors, staff, pending, refs] = await Promise.all([
      this.records.inWindow(branchIds, from, to),
      this.records.inWindow(branchIds, manilaMidnight(monday), to).then((xs) => xs.filter((a) => a.status === "done")),
      this.visitDays.visitorsBetween(monday, today),
      this.clinic.staffNames(),
      this.requests.pending(),
      this.clinic.scheduleRefs(),
    ]);
    // The week's patients: visitMix counts only their days, and "new" needs each one's whole history (visits + done).
    const week = [...new Set([...weekVisitors, ...weekDone.map((a) => a.patientId)])];
    // B14: only the patients the summary can name or count: visitMix counts only this week's, names come from today's
    // appointments, birthdays from basicsFor. The same summary as over every patient (today.int).
    const [facts, patients] = await Promise.all([
      this.visitDays.facts(week, branchIds),
      this.patients.basicsFor([...new Set([...week, ...todays.map((a) => a.patientId)])], today),
    ]);
    // Today's done appointments are in both lists: one row each.
    const appointments = [...new Map([...todays, ...facts.done].map((a) => [a.id, a])).values()].sort(byStartThenChair(refs.chairOrder));
    // Only this year's greetings of today's birthday children: all Today's tick reads (birthdayGreeting).
    const born = patients.filter((p) => isBirthdayOn(p.birthDate, today)).map((p) => p.id);
    const messages = await this.messages.greetings(born, Number(today.slice(0, 4)));
    return TodaySummary.parse(todaySummary({ patients, staff, appointments, appointmentRequests: pending, visits: facts.visits, messages }, today));
  }

  /** The report's day: ?today= or the clinic's, checked before the branches (400 → 403). */
  private day(asked: string | undefined): string {
    const today = this.clock.today();
    const refusal = dayRefusal(asked ?? today, today);
    if (refusal) throw new BadRequestException(refusal);
    return asked ?? today;
  }

  /** reportBranches with this caller's tier, roles, device branch and usable branches; a refusal is thrown as is. */
  private async branchesFor(who: ClinicIdentity, asked: string | undefined): Promise<string[]> {
    const [every, tier] = await Promise.all([this.clinic.branches(), this.clinic.tier()]);
    const device = every.find((b) => b.id === requireContext().branchId)!;
    const answer = reportBranches(asked, device, tier, who.user.roles, who.branches, every);
    if (!Array.isArray(answer)) refuse(answer);
    return answer as string[];
  }
}

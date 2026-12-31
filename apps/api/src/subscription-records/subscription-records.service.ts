import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from "@nestjs/common";
import {
  BILLING_ONLY_PAUSES, RECEIPT_RULES, ReceiptUploadInput, TRIAL_NEVER_STARTED, TRIAL_NOT_STARTED, billedTier, downgradeProblem, extendedTrialEnd, isTierUpgrade, keptPrice, nextBoundary,
  paidOnProblem, settleStep, subscriptionDueOn, subscriptionMonthLine, subscriptionStatus, trialEndsOn, trialQuote, trialSignInEndsOn, unpaidFrom, upfrontLines, vatPart,
  type AccountStatus, type AmountDue, type ConfirmReceiptInput, type RecordUpfrontPaymentInput, type Role, type Subscription,
  type SubscriptionPayment, type SubscriptionView, type Tier, type UpfrontPayment,
} from "@pedia/shared";
import type { Request } from "express";
import { randomUUID } from "node:crypto";
import { Clock } from "../common/clock";
import { currentContext, requestContext, requireContext } from "../common/request-context";
import { lockAccountById } from "../clinic/account-lock";
import { countUsage } from "../clinic/limits";
import { TextTopUpsService } from "../text-topups/text-topups.service";
import { nextInvoiceNo } from "./invoice-counter";
import { IdempotencyService, isDuplicateKey, type Answer } from "../idempotency/idempotency.service";
import { PlatformSettingsService } from "../platform-settings/platform-settings.service";
import { PrismaService } from "../prisma/prisma.service";
import { runInTransaction, type Tx } from "../prisma/transaction";
import { AuditService } from "../audit/audit.service";
import { ALREADY_CHECKED, ReceiptRecordsService } from "../receipt-records/receipt-records.service";
import { readImageForm } from "../storage/image-form";
import { PlatformFilesService } from "../storage/platform-files.service";
import { LINE_COLUMNS, PAYMENT_COLUMNS, lineRows, paymentRow, subscriptionPatch, toSubscription, toSubscriptionPayment } from "./subscription.rows";

type Db = Tx | PrismaService;
type Account = { tier: Tier; status: AccountStatus };

export const CANCELLED_NO_PAYMENTS = "This subscription is cancelled, so Primolar records no more payments for it.";
export const MONTH_ALREADY_PAID = "This month is already paid.";
/** #18: the same reference on the same paid date, already recorded for this clinic. */
export const PAYMENT_ALREADY_RECORDED = "This payment is already recorded";
/** Free trial (decision 10): a trial has no paid month to run out; it ends with End trial now. */
export const ON_TRIAL_NO_CANCEL = "This clinic is on a free trial, so there is nothing to cancel. Use End trial now instead.";
export const NOT_ON_TRIAL = "This clinic isn't on a free trial.";
export const PURGED_TRIAL = "This clinic's data was deleted at its request, so its free trial can't be reopened or paid.";
export const TRIAL_ENDED_REFUSAL = "This clinic's free trial has ended. Record the payment, or add 3 more days, to reopen it.";
const CANCELLED_NO_RECEIPTS = "This subscription is cancelled, so Primolar takes no more payments for it.";
const RECEIPT_MONTH_PAID = "This month is already paid. Reject the receipt if it was sent twice.";
const AMOUNT_CHANGED = "The amount due has changed since this receipt was sent. Reject it and ask for a new one.";
const PAGE = 200;

/** Runs `fn` as this clinic: inside a request (the operator's, sign-in's) or a job (no context yet). */
const asClinic = <T>(clinicId: string, fn: () => Promise<T>): Promise<T> =>
  currentContext() ? requestContext.within({ clinicId }, fn) : requestContext.run({ requestId: `clinic:${clinicId}`, clinicId, operator: false }, async () => await fn());

/**
 * Primolar's monthly subscriptions (billing #25–#33, B12): the only reader and writer of Subscription,
 * SubscriptionPayment, SubscriptionLine and InvoiceCounter. Every write takes the clinic's account row, then its
 * subscription (E6); the invoice counter is always the last lock. Platform tables: every query names clinicId.
 */
@Injectable()
export class SubscriptionRecordsService {
  private readonly log = new Logger(SubscriptionRecordsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
    private readonly settings: PlatformSettingsService,
    private readonly receipts: ReceiptRecordsService,
    private readonly files: PlatformFilesService,
    private readonly audit: AuditService,
    private readonly topUps: TextTopUpsService,
    private readonly keys: IdempotencyService,
  ) {}

  /** E6's account lock by id (the operator and the jobs name the clinic; a clinic request has it in context). */
  async lockAccount(tx: Tx, clinicId: string): Promise<Account> {
    const account = await lockAccountById(tx, clinicId);
    if (!account) throw new NotFoundException("Clinic account not found");
    return account;
  }

  async lock(tx: Tx, clinicId: string): Promise<void> {
    await tx.$queryRaw`SELECT clinicId FROM Subscription WHERE clinicId = ${clinicId} FOR UPDATE`;
  }

  /** The subscription with its payments, oldest first; undefined for a clinic without one. */
  async read(db: Db, clinicId: string): Promise<Subscription | undefined> {
    const row = await db.subscription.findUnique({ where: { clinicId } });
    if (!row) return undefined;
    const payments = await db.subscriptionPayment.findMany({ where: { clinicId }, orderBy: [{ periodStart: "asc" }, { id: "asc" }], select: PAYMENT_COLUMNS });
    const lines = await db.subscriptionLine.findMany({ where: { paymentId: { in: payments.map((p) => p.id) } }, select: LINE_COLUMNS });
    return toSubscription(row, payments.map((p) => toSubscriptionPayment(p, lines.filter((l) => l.paymentId === p.id))));
  }

  private async mustRead(db: Db, clinicId: string): Promise<Subscription> {
    const sub = await this.read(db, clinicId);
    if (!sub) throw new NotFoundException("Clinic account not found");
    return sub;
  }


  /**
   * Billing #24, #26, S12, S13: a new clinic's subscription anchored today, its upfront payment as its first invoice
   * (setup fee, first month, design add-on). In ClinicFactory's transaction; the caller checked the payment.
   */
  async start(tx: Tx, s: { clinicId: string; tier: Tier; quote: AmountDue; payment: UpfrontPayment }): Promise<void> {
    const anchor = this.clock.today();
    const lines = upfrontLines(s.quote); // decision 8: "Setup fee: FREE (Founding Clinic Promo)", ₱0, on a promo quote
    await tx.subscription.create({ data: { clinicId: s.clinicId, anchor: new Date(`${anchor}T00:00:00.000Z`), paidMonths: 1 }, select: { clinicId: true } });
    const payment: SubscriptionPayment = {
      ...s.payment, id: randomUUID(), invoiceNo: await nextInvoiceNo(tx), tier: s.tier, periodStart: anchor, periodEnd: subscriptionDueOn(anchor, 1), lines,
    };
    await this.insertPayment(tx, s.clinicId, payment, null);
  }

  /** Free trial (decisions 7, 14): nothing paid, no invoice. It waits for its Owner (beginTrial) for TRIAL_SIGN_IN_DAYS days. */
  async startTrial(tx: Tx, s: { clinicId: string; slot: boolean }): Promise<void> {
    const today = this.clock.today();
    await tx.subscription.create({
      data: {
        clinicId: s.clinicId, anchor: new Date(`${today}T00:00:00.000Z`), paidMonths: 0,
        trialEndsOn: new Date(`${trialSignInEndsOn(today)}T00:00:00.000Z`), trialSlot: s.slot, trialWaiting: true,
      },
      select: { clinicId: true },
    });
  }

  /** The 3 days, today the first: what starting a waiting trial writes. */
  private startedToday() {
    const today = this.clock.today();
    return { anchor: new Date(`${today}T00:00:00.000Z`), trialEndsOn: new Date(`${trialEndsOn(today)}T00:00:00.000Z`), trialWaiting: false };
  }

  /**
   * Trial at first sign-in: the Owner is signing in with a password they chose, so their 3 days start today. Once only:
   * read again under both locks, so two sign-ins at one moment start it once. Nothing to do for a clinic not waiting, one
   * paused, or one past its deadline (the settle pauses it).
   */
  async beginTrial(clinicId: string, owner: { id: string; name: string; role: Role }): Promise<void> {
    if (!(await this.prisma.subscription.findUnique({ where: { clinicId }, select: { trialWaiting: true } }))?.trialWaiting) return;
    await asClinic(clinicId, () =>
      runInTransaction(this.prisma, async (tx) => {
        const account = await this.lockAccount(tx, clinicId);
        await this.lock(tx, clinicId);
        const { trial } = await this.mustRead(tx, clinicId);
        if (!trial?.waiting || account.status !== "active" || trial.endsOn <= this.clock.today()) return;
        await tx.subscription.update({ where: { clinicId }, data: this.startedToday(), select: { clinicId: true } });
        await this.audit.recordFor(tx, owner, "update", "Free trial (started)", this.clock.now());
      }),
    );
  }

  private async insertPayment(tx: Tx, clinicId: string, p: SubscriptionPayment, receiptId: string | null): Promise<void> {
    try {
      await tx.subscriptionPayment.create({ data: paymentRow(clinicId, p, receiptId), select: { id: true } });
    } catch (error) {
      if (isDuplicateKey(error)) throw new ConflictException(MONTH_ALREADY_PAID); // @@unique([clinicId, periodStart]): the race backstop
      throw error;
    }
    await tx.subscriptionLine.createMany({ data: lineRows(p) });
  }

  /** S14: what the Owner and the console both see. Newest payment first. Every date is the server's. */
  async view(clinicId: string, db: Db = this.prisma): Promise<SubscriptionView> {
    const sub = await this.mustRead(db, clinicId);
    const account = await db.clinicAccount.findUniqueOrThrow({ where: { id: clinicId }, select: { tier: true, name: true, tin: true, contactEmail: true } });
    const today = this.clock.today();
    const { state, nextDue, payBy, daysUntilDue } = subscriptionStatus(sub, today);
    const nextTier = billedTier(sub, account.tier);
    // Free trial: what converting costs now, instead of a month's fee.
    const quote = sub.trial ? await this.trialQuoteNow(db, sub.trial, account.tier) : undefined;
    const nextAmount = quote ? quote.total : await this.settings.monthlyFee(nextTier, nextDue, db);
    return {
      clinicId,
      billedTo: { name: account.name, tin: account.tin, contactEmail: account.contactEmail },
      tier: account.tier,
      nextTier,
      downgrade: sub.downgrade ?? null,
      state,
      nextDue,
      payBy,
      daysUntilDue,
      nextAmount,
      nextVat: quote ? quote.vat : vatPart(nextAmount),
      cancelledAt: sub.cancelledAt ?? null,
      pausedFor: sub.pause ?? null,
      payments: [...sub.payments].reverse(),
      topUps: await this.topUps.forClinic(clinicId, db),
      receipts: await this.receipts.ofClinic(clinicId, db),
      paymentQr: await this.settings.qr(db),
      today,
      trial: sub.trial && quote ? { startedOn: sub.anchor, endsOn: sub.trial.endsOn, ...(sub.trial.waiting && { waiting: true as const }), quote } : null,
    };
  }

  /**
   * Free trial (decisions 19, 20): what paying a trial costs today, at today's list: setup FREE while it holds a founding
   * slot, or while one is left for it to take when it pays.
   */
  private async trialQuoteNow(db: Db, trial: NonNullable<Subscription["trial"]>, tier: Tier): Promise<AmountDue> {
    const free = trial.slot || (await this.settings.foundingPromo(db)).slotsLeft > 0;
    return trialQuote(await this.settings.prices(db), tier, free);
  }

  /**
   * The step that settles one clinic, in the caller's transaction after both locks (E5: the shared settleStep). A
   * founding slot goes back only when the caller took the platform lock first (E6); otherwise the next settle does it.
   */
  private async settleIn(tx: Tx, clinicId: string, account: Account, platformLocked = false): Promise<void> {
    const sub = await this.read(tx, clinicId);
    if (!sub) return;
    const patch = settleStep(sub, account, this.clock.today());
    if (!platformLocked) delete patch.returnSlot;
    if (patch.returnSlot) await this.settings.returnFoundingSlot(tx); // free trial, decision 7
    if (patch.tier || patch.status) {
      await tx.clinicAccount.update({ where: { id: clinicId }, data: { ...(patch.tier && { tier: patch.tier }), ...(patch.status && { status: patch.status }) }, select: { id: true } });
    }
    const data = subscriptionPatch(patch);
    if (Object.keys(data).length) await tx.subscription.update({ where: { clinicId }, data, select: { clinicId: true } });
    if (Object.keys(patch).length) this.log.log({ clinicId, patch: Object.keys(patch) }, "Subscription settled");
  }

  /** S2 (decision 4): applies a downgrade whose date has come and pauses a lapsed or ended clinic. Idempotent. */
  async settle(clinicId: string): Promise<void> {
    // Free trial (decision 7): an ending trial may give its founding slot back, and the platform row is E6's first lock.
    // Only set at creation, so a read before the transaction can't miss one (a slot cleared in between is harmless).
    const holdsSlot = !!(await this.prisma.subscription.findUnique({ where: { clinicId }, select: { trialSlot: true } }))?.trialSlot;
    await runInTransaction(this.prisma, async (tx) => {
      if (holdsSlot) await this.settings.lockPlatform(tx);
      const account = await tx.$queryRaw<Account[]>`SELECT tier, status FROM ClinicAccount WHERE id = ${clinicId} FOR UPDATE`;
      if (!account[0]) return;
      await this.lock(tx, clinicId);
      await this.settleIn(tx, clinicId, account[0], holdsSlot);
    });
  }

  /** The nightly job: every subscription by cursor, one transaction each; a failure is logged and the loop goes on. */
  async settleAll(): Promise<number> {
    let cursor: string | undefined;
    let settled = 0;
    for (;;) {
      const page = await this.prisma.subscription.findMany({ select: { clinicId: true }, orderBy: { clinicId: "asc" }, take: PAGE, ...(cursor ? { cursor: { clinicId: cursor }, skip: 1 } : {}) });
      for (const { clinicId } of page) {
        try {
          await this.settle(clinicId);
          settled++;
        } catch (error) {
          this.log.error(`Settling ${clinicId} failed (${error instanceof Error ? error.name : "Error"})`);
        }
      }
      if (page.length < PAGE) return settled;
      cursor = page.at(-1)!.clinicId;
    }
  }

  /**
   * Billing #29, S5: the first unpaid month at the fee for the plan it is billed at (decision 11: the list in force when
   * it began). Moves the schedule by one month, never by the date paid; lifts this subscription's own overdue pause once
   * back within grace. The caller holds the account and subscription locks.
   */
  async recordPayment(tx: Tx, clinicId: string, account: Account, input: RecordUpfrontPaymentInput, receiptId: string | null = null): Promise<void> {
    const sub = await this.mustRead(tx, clinicId);
    if (sub.cancelledAt) throw new ConflictException(CANCELLED_NO_PAYMENTS);
    if (sub.trial) return this.convertTrial(tx, clinicId, account, { trial: sub.trial, pause: sub.pause }, input, receiptId);
    const periodStart = unpaidFrom(sub);
    const tier = billedTier(sub, account.tier, periodStart);
    const amount = await this.settings.monthlyFee(tier, periodStart, tx);
    const paidMonths = sub.paidMonths + 1;
    const lifts = sub.pause === "overdue" && subscriptionStatus({ ...sub, paidMonths }, this.clock.today()).state !== "lapsed";
    await tx.subscription.update({ where: { clinicId }, data: { paidMonths, ...(lifts && { pause: null }) }, select: { clinicId: true } });
    if (lifts) await tx.clinicAccount.update({ where: { id: clinicId }, data: { status: "active" }, select: { id: true } });
    const invoiceNo = await nextInvoiceNo(tx); // the counter is the last lock (E6)
    await this.insertPayment(tx, clinicId, {
      ...input, id: randomUUID(), invoiceNo, tier, periodStart, periodEnd: subscriptionDueOn(sub.anchor, paidMonths),
      lines: [{ label: subscriptionMonthLine(tier, periodStart), amount }], amount, recordedAt: this.clock.now().toISOString(),
    }, receiptId);
  }

  /**
   * Free trial (decisions 6, 9, 13, 14, 19, 20): a payment converts it. The first paid month starts today, the day it is
   * recorded (the trial days are a bonus); its invoice is the upfront lines at today's list for the plan the clinic is on
   * now. A held slot is used; a trial without one (it lapsed and gave it back, or none were left) takes one if any are
   * left now. A trial pause lifts at once. The caller took the platform lock first (`onTrial`), then account and
   * subscription.
   */
  /** A purged trial (B13c2b-2 D13) has no staff, patients or files left: extending or paying it would reopen an empty shell. */
  private async refuseIfPurged(tx: Tx, clinicId: string): Promise<void> {
    const { purgedAt } = await tx.clinicAccount.findUniqueOrThrow({ where: { id: clinicId }, select: { purgedAt: true } });
    if (purgedAt) throw new ConflictException(PURGED_TRIAL);
  }

  private async convertTrial(
    tx: Tx, clinicId: string, account: Account, { trial, pause }: Pick<Subscription, "pause"> & { trial: NonNullable<Subscription["trial"]> },
    input: RecordUpfrontPaymentInput, receiptId: string | null,
  ): Promise<void> {
    await this.refuseIfPurged(tx, clinicId);
    const anchor = this.clock.today();
    const freeSetup = trial.slot || (await this.settings.takeFoundingSlot(tx));
    const quote = trialQuote(await this.settings.prices(tx), account.tier, freeSetup);
    const lifts = pause === "trial"; // a pause made by hand stays (#27)
    await tx.subscription.update({
      where: { clinicId },
      data: { anchor: new Date(`${anchor}T00:00:00.000Z`), paidMonths: 1, trialEndsOn: null, trialSlot: false, trialWaiting: false, ...(lifts && { pause: null }) },
      select: { clinicId: true },
    });
    if (lifts) await tx.clinicAccount.update({ where: { id: clinicId }, data: { status: "active" }, select: { id: true } });
    const invoiceNo = await nextInvoiceNo(tx); // the counter is the last lock (E6)
    await this.insertPayment(tx, clinicId, {
      ...input, id: randomUUID(), invoiceNo, tier: account.tier, periodStart: anchor, periodEnd: subscriptionDueOn(anchor, 1),
      lines: upfrontLines(quote), amount: quote.total, recordedAt: this.clock.now().toISOString(),
    }, receiptId);
  }

  /**
   * Free trial: is this clinic on one? Read before the transaction so a payment that may take a founding slot locks the
   * platform row first (E6). A trial only ever ends, so a stale "yes" just takes a lock it didn't need.
   */
  private async onTrial(clinicId: string): Promise<boolean> {
    return !!(await this.prisma.subscription.findUnique({ where: { clinicId }, select: { trialEndsOn: true } }))?.trialEndsOn;
  }

  /** What the first unpaid period costs now: a trial's setup + first month (trialQuoteNow), else the month's fee. */
  private async dueNow(tx: Tx, sub: Subscription, tier: Tier): Promise<number> {
    if (sub.trial) return (await this.trialQuoteNow(tx, sub.trial, tier)).total;
    return this.settings.monthlyFee(billedTier(sub, tier), unpaidFrom(sub), tx);
  }

  /** Issue 13: a payment is dated today at the latest, by the API's clock (400). */
  private paidOnCheck(paidOn: string): void {
    const problem = paidOnProblem(paidOn, this.clock.today());
    if (problem) throw new BadRequestException(problem);
  }

  /**
   * POST /operator/accounts/:id/subscription/payments: one month marked by hand (201 view). #18: once per
   * Idempotency-Key, claimed first in the clinic's own key space (the key, then account, subscription, counter), and
   * refused when this clinic already has a payment with the same reference on the same paid date.
   */
  async recordByHand(clinicId: string, input: RecordUpfrontPaymentInput, key: string): Promise<Answer<SubscriptionView>> {
    this.paidOnCheck(input.paidOn);
    const actor = requireContext().operatorId ?? "operator";
    const request = { route: "POST /operator/accounts/:id/subscription/payments", params: { id: clinicId }, actor, body: input };
    const trial = await this.onTrial(clinicId);
    return requestContext.within({ clinicId }, () =>
      this.keys.once(key, request, async (tx) => {
        if (trial) await this.settings.lockPlatform(tx); // converting may take a founding slot (decision 19)
        const account = await this.lockAccount(tx, clinicId);
        await this.lock(tx, clinicId);
        const paidOn = new Date(`${input.paidOn}T00:00:00.000Z`);
        if (input.reference && (await tx.subscriptionPayment.findFirst({ where: { clinicId, paidOn, reference: input.reference }, select: { id: true } }))) {
          throw new ConflictException(PAYMENT_ALREADY_RECORDED);
        }
        await this.recordPayment(tx, clinicId, account, input);
        return { status: 201, body: await this.view(clinicId, tx) };
      }),
    );
  }

  /**
   * Billing #27, S6, B12 decision 12: an upgrade now (the running months keep their price); a downgrade on the next due
   * date, refused while the clinic has more than the smaller plan allows; the current plan drops a waiting downgrade.
   */
  async changePlan(clinicId: string, tier: Tier): Promise<void> {
    await asClinic(clinicId, () =>
      runInTransaction(this.prisma, async (tx) => {
        const account = await this.lockAccount(tx, clinicId);
        await this.lock(tx, clinicId);
        const sub = await this.mustRead(tx, clinicId);
        if (sub.cancelledAt) throw new ConflictException("This subscription is cancelled, so its plan no longer changes.");
        if (sub.trial) {
          // Free trial (decision 4): the plan changes at once, up or down (nothing is billed yet), and the amount owed
          // follows it (trialQuote reads the tier). A downgrade the clinic doesn't fit is refused, as everywhere.
          const down = tier !== account.tier && !isTierUpgrade(account.tier, tier);
          const over = down ? downgradeProblem(tier, await countUsage(tx)) : undefined;
          if (over) throw new ConflictException(over);
          await tx.clinicAccount.update({ where: { id: clinicId }, data: { tier }, select: { id: true } });
          return;
        }
        const boundary = nextBoundary(sub, this.clock.today());
        if (isTierUpgrade(account.tier, tier)) {
          const kept = keptPrice(sub, account.tier, boundary);
          await tx.clinicAccount.update({ where: { id: clinicId }, data: { tier }, select: { id: true } });
          await tx.subscription.update({
            where: { clinicId },
            data: { downgradeTier: null, downgradeOn: null, ...(kept && { priceTier: kept.tier, priceTierUntil: new Date(`${kept.until}T00:00:00.000Z`) }) },
            select: { clinicId: true },
          });
          return;
        }
        if (tier === account.tier) {
          await tx.subscription.update({ where: { clinicId }, data: { downgradeTier: null, downgradeOn: null }, select: { clinicId: true } });
          return;
        }
        const over = downgradeProblem(tier, await countUsage(tx)); // under the account lock: branches and logins can't move
        if (over) throw new ConflictException(over);
        await tx.subscription.update({ where: { clinicId }, data: { downgradeTier: tier, downgradeOn: new Date(`${boundary}T00:00:00.000Z`) }, select: { clinicId: true } });
      }),
    );
  }

  /** Billing #30, S7: the clinic pauses when the paid month ends (at once if it already has). Nothing is deleted. */
  async cancel(clinicId: string): Promise<SubscriptionView> {
    await runInTransaction(this.prisma, async (tx) => {
      const account = await this.lockAccount(tx, clinicId);
      await this.lock(tx, clinicId);
      const sub = await this.mustRead(tx, clinicId);
      if (sub.cancelledAt) throw new ConflictException("This subscription is already cancelled.");
      if (sub.trial) throw new ConflictException(ON_TRIAL_NO_CANCEL); // decision 10: End trial now is the way out
      await tx.subscription.update({ where: { clinicId }, data: { cancelledAt: this.clock.now(), downgradeTier: null, downgradeOn: null }, select: { clinicId: true } });
      await this.settleIn(tx, clinicId, account);
    });
    return this.view(clinicId);
  }

  /**
   * Decision 10, Add 3 more days (repeatable): from the later of the trial's end and today (extendedTrialEnd). A locked
   * trial reopens at once: the settle in the same transaction lifts its `trial` pause. A returned slot stays returned.
   * One that ended before its Owner signed in starts its 3 days today; one still waiting has no days to add to.
   */
  async extendTrial(clinicId: string): Promise<SubscriptionView> {
    await runInTransaction(this.prisma, async (tx) => {
      const account = await this.lockAccount(tx, clinicId);
      await this.lock(tx, clinicId);
      const sub = await this.mustRead(tx, clinicId);
      if (!sub.trial) throw new ConflictException(NOT_ON_TRIAL);
      await this.refuseIfPurged(tx, clinicId);
      const today = this.clock.today();
      if (sub.trial.waiting && sub.trial.endsOn > today) throw new ConflictException(TRIAL_NOT_STARTED);
      const data = sub.trial.waiting ? this.startedToday() : { trialEndsOn: new Date(`${extendedTrialEnd(sub.trial.endsOn, today)}T00:00:00.000Z`) };
      await tx.subscription.update({ where: { clinicId }, data, select: { clinicId: true } });
      await this.settleIn(tx, clinicId, account);
    });
    return this.view(clinicId);
  }

  /** Decision 10, End trial now: locks at once (its first locked day becomes today) and gives a held slot back (7). */
  async endTrial(clinicId: string): Promise<SubscriptionView> {
    await runInTransaction(this.prisma, async (tx) => {
      await this.settings.lockPlatform(tx); // E6: first; the slot's count lives on the platform row
      const account = await this.lockAccount(tx, clinicId);
      await this.lock(tx, clinicId);
      const sub = await this.mustRead(tx, clinicId);
      if (!sub.trial) throw new ConflictException(NOT_ON_TRIAL);
      const today = this.clock.today();
      if (sub.trial.endsOn > today) await tx.subscription.update({ where: { clinicId }, data: { trialEndsOn: new Date(`${today}T00:00:00.000Z`) }, select: { clinicId: true } });
      await this.settleIn(tx, clinicId, account, true);
    });
    return this.view(clinicId);
  }

  /** S3: why the operator's Reactivate can't work now (the next settle would pause it again). Under both locks. */
  async reactivateRefusal(tx: Tx, clinicId: string): Promise<string | undefined> {
    // B13c2b-2 D13: a purged clinic has no staff, patients or files left; reactivating it would open an empty shell.
    const { purgedAt } = await tx.clinicAccount.findUniqueOrThrow({ where: { id: clinicId }, select: { purgedAt: true } });
    if (purgedAt) return "This clinic's data was deleted at its request. It can't be reactivated.";
    const sub = await this.read(tx, clinicId);
    const state = sub && subscriptionStatus(sub, this.clock.today()).state;
    if (state === "lapsed") return "This clinic's Primolar payment is past its grace period. Record the payment to reactivate it.";
    if (state === "ended") return "This clinic's subscription is cancelled and its paid month has ended.";
    if (state === "trial_ended") return sub?.trial?.waiting ? TRIAL_NEVER_STARTED : TRIAL_ENDED_REFUSAL;
    return undefined;
  }

  /** A manual reactivation also clears a subscription pause, and only it clears `manual` (#27). */
  async forgetPause(tx: Tx, clinicId: string): Promise<void> {
    await tx.subscription.updateMany({ where: { clinicId }, data: { pause: null } });
  }

  /**
   * #27: the operator's Suspend records the pause as theirs, over any the subscription made, so neither a payment nor
   * the settle reactivates the clinic (both lift only the subscription's own pause) and its Owner gets no billing-only
   * session. Under the account and subscription locks.
   */
  async pauseByHand(tx: Tx, clinicId: string): Promise<void> {
    await tx.subscription.updateMany({ where: { clinicId }, data: { pause: "manual" } });
  }

  /** E13: the plan a waiting downgrade goes to, for the limit checks (after lockAccount: account → subscription). */
  async waitingDowngrade(tx: Tx, clinicId: string): Promise<{ tier: Tier } | null> {
    const row = await tx.subscription.findUnique({ where: { clinicId }, select: { downgradeTier: true } });
    return row?.downgradeTier ? { tier: row.downgradeTier } : null;
  }

  /** B12 decision 25, free trial decision 9: an account paused by its own unpaid subscription or trial (not by hand, not a cancellation). */
  async pausedForPayment(clinicId: string, db: Db = this.prisma): Promise<boolean> {
    const row = await db.subscription.findUnique({ where: { clinicId }, select: { pause: true } });
    return !!row?.pause && BILLING_ONLY_PAUSES.includes(row.pause);
  }

  /**
   * POST /clinic/subscription/receipts (decisions 6, 21): the receipt for the first unpaid month, at what that month
   * costs now. Stored before the transaction; removed if the transaction refuses.
   */
  async addReceipt(clinicId: string, req: Request): Promise<SubscriptionView> {
    const form = await readImageForm(req, ReceiptUploadInput, RECEIPT_RULES, true);
    try {
      const file = form.file!;
      const key = await this.files.putFile("receipts", file.ext, file);
      await this.files.keepIf([key], () =>
        runInTransaction(this.prisma, async (tx) => {
          const account = await this.lockAccount(tx, clinicId);
          await this.lock(tx, clinicId);
          const sub = await this.mustRead(tx, clinicId);
          if (sub.cancelledAt) throw new ConflictException(CANCELLED_NO_RECEIPTS);
          const periodStart = unpaidFrom(sub); // a trial's first day while on one
          const amountDue = await this.dueNow(tx, sub, account.tier); // a trial's: setup + first month
          await this.receipts.add(tx, { payer: { kind: "subscription", clinicId }, reference: form.data.reference, amountDue, periodStart, fileKey: key, bytes: file.bytes });
          await this.audit.record("create", "Primolar payment receipt", undefined, tx); // as the mock's rule records it
        }),
      );
      return this.view(clinicId);
    } finally {
      await form.dispose();
    }
  }

  /**
   * Decisions 6, 22: confirms the full amount due for the month it was sent for, recording that month's payment (which
   * lifts an overdue pause). Locks: account → subscription → receipt → (payment) → invoice counter.
   */
  async confirmReceipt(clinicId: string, receiptId: string, input: ConfirmReceiptInput): Promise<void> {
    this.paidOnCheck(input.paidOn);
    const trial = await this.onTrial(clinicId);
    await runInTransaction(this.prisma, async (tx) => {
      if (trial) await this.settings.lockPlatform(tx); // converting may take a founding slot (decision 19)
      const account = await this.lockAccount(tx, clinicId);
      await this.lock(tx, clinicId);
      const receipt = await this.receipts.lock(tx, receiptId);
      if (receipt.status !== "pending") throw new ConflictException(ALREADY_CHECKED);
      const sub = await this.mustRead(tx, clinicId);
      if (sub.cancelledAt) throw new ConflictException(CANCELLED_NO_PAYMENTS);
      const periodStart = unpaidFrom(sub);
      // A trial has one unpaid period, and starting a lapsed one moves its first day: its receipt is still for it.
      if (!sub.trial && receipt.periodStart?.toISOString().slice(0, 10) !== periodStart) throw new ConflictException(RECEIPT_MONTH_PAID);
      if (receipt.amountDue !== (await this.dueNow(tx, sub, account.tier))) throw new ConflictException(AMOUNT_CHANGED);
      await this.recordPayment(tx, clinicId, account, { ...input, reference: receipt.reference }, receiptId);
      await this.receipts.decide(tx, receiptId, { status: "confirmed" });
    });
  }

  /** Decision 6: the reason the Owner reads; they can send a new one (21). Same locks as a confirm. */
  async rejectReceipt(clinicId: string, receiptId: string, reason: string): Promise<void> {
    await runInTransaction(this.prisma, async (tx) => {
      await this.lockAccount(tx, clinicId);
      await this.lock(tx, clinicId);
      const receipt = await this.receipts.lock(tx, receiptId);
      if (receipt.status !== "pending") throw new ConflictException(ALREADY_CHECKED);
      await this.receipts.decide(tx, receiptId, { status: "rejected", reason });
    });
  }
}

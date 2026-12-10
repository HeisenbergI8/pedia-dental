"use client";
import { useRef, useState } from "react";
import Link from "next/link";
import { FormProvider, useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";
import {
  RecordUpfrontPaymentInput,
  SUBSCRIPTION_STATE_LABEL,
  TIER_LABEL,
  formatBillingDate,
  formatPeso,
  type AccountOverview,
  type SubscriptionView,
} from "@pedia/shared";
import { Loading } from "@/components/brand";
import { ErrorState } from "@/components/error-state";
import { SectionCard } from "@/components/section-card";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { PaymentHistory } from "@/features/clinic/components/payment-history";
import { ReceiptList } from "@/features/payments/components/receipt-list";
import { useIdempotencyKey } from "@/lib/idempotency";
import { receiptImageUrl, useAccountSubscription, useCancelSubscription, useRecordSubscriptionPayment } from "../api";
import { PaymentFields } from "./payment-fields";

type Open = "payment" | "cancel" | undefined;

/**
 * Billing #29–#31: the clinic's subscription as Primolar sees it: its state, the next due date and amount, a waiting
 * downgrade, why it is paused, every payment with its invoice, Record payment and Cancel subscription.
 */
export function SubscriptionCard({ row }: { row: AccountOverview }) {
  const sub = useAccountSubscription(row.account.id);
  const [open, setOpen] = useState<Open>();
  // The dialogs open from buttons that a cancel removes, so focus returns here by hand (WCAG 2.4.3).
  const payButton = useRef<HTMLButtonElement>(null);
  const summary = useRef<HTMLDListElement>(null);
  if (sub.isLoading) return <Loading label="Loading the subscription" />;
  if (!sub.data) return <ErrorState what="the subscription" onRetry={() => void sub.refetch()} />;
  const s = sub.data;
  const close = () => setOpen(undefined);

  return (
    <SectionCard title="Subscription" description={SUBSCRIPTION_STATE_LABEL[s.state]}>
      <dl ref={summary} tabIndex={-1} className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm outline-none">
        <dt className="text-ink-muted">{s.cancelledAt ? "Ends on" : "Next due"}</dt>
        <dd>
          {formatBillingDate(s.nextDue)}
          {s.state === "overdue" && <> · pay by {formatBillingDate(s.payBy)}</>}
        </dd>
        {!s.cancelledAt && (
          <>
            <dt className="text-ink-muted">Next payment</dt>
            <dd className="tabular-nums">
              {formatPeso(s.nextAmount)} <span className="text-ink-muted">({TIER_LABEL[s.nextTier]}, includes {formatPeso(s.nextVat)} VAT)</span>
            </dd>
          </>
        )}
        {s.downgrade && (
          <>
            <dt className="text-ink-muted">Plan change</dt>
            <dd>To {TIER_LABEL[s.downgrade.tier]} on {formatBillingDate(s.downgrade.on)}</dd>
          </>
        )}
        {s.pausedFor && (
          <>
            <dt className="text-ink-muted">Paused for</dt>
            <dd>{PAUSED_FOR[s.pausedFor]}</dd>
          </>
        )}
        {s.cancelledAt && (
          <>
            <dt className="text-ink-muted">Cancelled on</dt>
            <dd>{formatBillingDate(s.cancelledAt.slice(0, 10))}</dd>
          </>
        )}
      </dl>
      {!s.cancelledAt && (
        <div className="flex flex-wrap gap-2">
          <Button ref={payButton} onClick={() => setOpen("payment")}>Record payment</Button>
          <Button variant="outline" onClick={() => setOpen("cancel")}>Cancel subscription</Button>
        </div>
      )}
      <div className="space-y-2 border-t border-line pt-4">
        <h3 className="text-sm font-semibold">Payment history</h3>
        <PaymentHistory subscription={s} />
      </div>
      <ReceiptsSent s={s} />
      {open === "payment" && <MonthPaymentDialog name={row.account.name} s={s} onClose={close} returnFocus={() => (payButton.current ?? summary.current)?.focus()} />}
      {open === "cancel" && <CancelDialog name={row.account.name} s={s} onClose={close} returnFocus={() => summary.current?.focus()} />}
    </SectionCard>
  );
}

/** The Owner's receipts, newest first, with the way to check a waiting one. Nothing when none were sent. */
export function ReceiptsSent({ s }: { s: SubscriptionView }) {
  if (s.receipts.length === 0) return null;
  return (
    <div className="space-y-2 border-t border-line pt-4">
      <h3 className="text-sm font-semibold">Receipts sent</h3>
      <ReceiptList receipts={s.receipts} imageUrl={receiptImageUrl} />
      {s.receipts[0]!.status === "pending" && (
        <Link href="/operator/payments" className="text-sm font-semibold text-brand underline-offset-2 hover:underline">Check it in Payments to check</Link>
      )}
    </div>
  );
}

/** S5: one month at the amount shown; the server sets it. The date paid never moves the schedule (billing #29). */
type DialogProps = { name: string; s: SubscriptionView; onClose: () => void; returnFocus: () => void };
const keepFocus = (returnFocus: () => void) => (e: Event) => (e.preventDefault(), returnFocus());

/** Why the clinic is paused, in the console's words. Only the operator's Reactivate lifts a pause made by hand (#27). */
const PAUSED_FOR: Record<NonNullable<SubscriptionView["pausedFor"]>, string> = {
  overdue: "Non-payment. Recording the payment reactivates it.",
  cancelled: "Cancellation",
  manual: "Paused by Primolar. Only Reactivate reopens it.",
  trial: "The free trial ended unpaid. Recording the payment reactivates it.",
};

/** A free trial's payment (decision 6) is setup and the first month, and that month starts on the day it is recorded. */
export function MonthPaymentDialog({ name, s, onClose, returnFocus }: DialogProps) {
  const record = useRecordSubscriptionPayment(s.clinicId);
  const idem = useIdempotencyKey(); // #18: one per attempt; kept for a retry whose outcome is unknown (B8 E2)
  const form = useForm<RecordUpfrontPaymentInput>({
    resolver: zodResolver(RecordUpfrontPaymentInput),
    defaultValues: { method: "bank_transfer", reference: "", paidOn: s.today }, // the server's day, so it follows the demo clock
  });
  // mutateAsync, not mutate's callbacks: paying a trial swaps the Trial card (and this dialog) out before those would run.
  const submit = form.handleSubmit(async (input) => {
    try {
      const after = await record.mutateAsync({ ...input, reference: input.reference || undefined, key: idem.current });
      idem.settle();
      toast.success(
        after.pausedFor === "manual"
          ? "Payment recorded. The clinic stays paused until you reactivate it."
          : after.pausedFor
            ? "Payment recorded. The clinic is still behind, so it stays paused."
            : s.trial
              ? `Payment recorded. ${name} is now a paying clinic.`
              : `Payment recorded for ${name}`,
      );
      onClose();
    } catch (err) {
      idem.settle(err);
    }
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent onCloseAutoFocus={keepFocus(returnFocus)}>
        <DialogHeader>
          <DialogTitle>Record payment</DialogTitle>
          <DialogDescription>
            {s.trial ? (
              <>
                {formatPeso(s.nextAmount)} for setup and the first month, {TIER_LABEL[s.nextTier]} plan. The free trial becomes a paid month
                starting on the day you record it, and the next due date is a month after.
              </>
            ) : (
              <>
                {formatPeso(s.nextAmount)} for the month from {formatBillingDate(s.nextDue)}, {TIER_LABEL[s.nextTier]} plan. The next due
                date stays on {name}&apos;s schedule.
              </>
            )}
          </DialogDescription>
        </DialogHeader>
        <FormProvider {...form}>
          <form onSubmit={submit} noValidate className="space-y-4">
            <PaymentFields />
            {record.error && <p role="alert" className="text-sm text-danger">{record.error.message}</p>}
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
              <Button type="submit" disabled={record.isPending}>{record.isPending ? "Recording" : "Record payment"}</Button>
            </DialogFooter>
          </form>
        </FormProvider>
      </DialogContent>
    </Dialog>
  );
}

/** Billing #30, S7: says what happens before it happens. There is no undo in the prototype. */
function CancelDialog({ name, s, onClose, returnFocus }: DialogProps) {
  const cancel = useCancelSubscription(s.clinicId);
  const endsNow = s.daysUntilDue <= 0; // the paid month has already ended, so the pause is immediate
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent onCloseAutoFocus={keepFocus(returnFocus)}>
        <DialogHeader>
          <DialogTitle>Cancel {name}&apos;s subscription?</DialogTitle>
          <DialogDescription>
            {endsNow
              ? `${name}'s paid month ended on ${formatBillingDate(s.nextDue)}, so it pauses now`
              : `${name} keeps working until ${formatBillingDate(s.nextDue)}, the end of its paid month. Then it pauses`}
            : staff can&apos;t sign in, and parents keep read-only access. Nothing is deleted. This can&apos;t be undone here.
          </DialogDescription>
        </DialogHeader>
        {cancel.error && <p role="alert" className="text-sm text-danger">{cancel.error.message}</p>}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Keep subscription</Button>
          <Button
            variant="destructive"
            disabled={cancel.isPending}
            onClick={() => cancel.mutate(undefined, { onSuccess: () => (toast.success(`${name}'s subscription is cancelled`), onClose()) })}
          >
            Cancel subscription
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

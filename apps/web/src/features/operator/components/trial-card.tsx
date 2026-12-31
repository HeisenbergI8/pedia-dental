"use client";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { TIER_LABEL, formatBillingDate, formatPeso, trialDaysLeft, trialLastDay, trialRanOutUnstarted, type AccountOverview } from "@pedia/shared";
import { Loading } from "@/components/brand";
import { ErrorState } from "@/components/error-state";
import { SectionCard } from "@/components/section-card";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useAccountSubscription, useEndTrial, useExtendTrial } from "../api";
import { MonthPaymentDialog, ReceiptsSent } from "./subscription-card";

const daysLeft = (n: number) => (n === 1 ? "today is the last day" : `${n} days left`);

/** Longer than the slowest double-click, shorter than reading the message and pressing again on purpose. */
const DOUBLE_CLICK_MS = 1000;

/** The card's first line: waiting for the Owner, ended before they came, ended unpaid, or running. */
const describe = (waiting: boolean, ended: boolean) => {
  if (waiting && ended) return "It ended before the Owner signed in, so the clinic is paused and any founding slot it held is given back. Nothing is deleted.";
  if (waiting) return "The 3 days haven't started. Nothing paid yet.";
  return ended ? "Ended unpaid: the clinic is paused and every record is kept. Recording the payment reopens it." : "Nothing paid yet.";
};

/**
 * Free trial (preview screen 2, decisions 1, 6, 8, 23): in place of the Subscription card until the clinic pays. The
 * dates name the last usable day; Record payment turns it into a paid month from that day.
 */
export function TrialCard({ row }: { row: AccountOverview }) {
  const sub = useAccountSubscription(row.account.id);
  const extend = useExtendTrial(row.account.id);
  const giving = useRef(false); // one press, one 3 days: held from the first click (isPending disables too late)
  const [open, setOpen] = useState<"payment" | "end">();
  const summary = useRef<HTMLDListElement>(null);
  if (sub.isLoading) return <Loading label="Loading the free trial" />;
  if (!sub.data?.trial) return <ErrorState what="the free trial" onRetry={() => void sub.refetch()} />;
  const s = sub.data;
  const { startedOn, endsOn, waiting = false } = s.trial!;
  const ended = s.state === "trial_ended";
  const close = () => setOpen(undefined);
  const returnFocus = () => summary.current?.focus();
  const give3Days = () => {
    if (giving.current) return;
    giving.current = true;
    extend.mutate(undefined, {
      onSuccess: (after) => {
        const until = `${row.account.name}'s free trial now runs to ${formatBillingDate(trialLastDay(after.trial!.endsOn))}`;
        // Paused by hand as well: the days run while it stays closed, so say what is left to do.
        if (after.pausedFor === "manual") toast.warning(`${until}, but the clinic stays paused until you reactivate it.`);
        else toast.success(until);
        // The answer can beat the second click of a double-click, so hold a moment longer: it would add 3 more.
        setTimeout(() => (giving.current = false), DOUBLE_CLICK_MS);
      },
      onError: (e) => {
        giving.current = false;
        toast.error(e.message);
      },
    });
  };

  return (
    <SectionCard
      title="Free trial"
      description={describe(waiting, ended)}
    >
      <dl ref={summary} tabIndex={-1} className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm outline-none">
        {waiting && ended ? (
          <>
            <dt className="text-ink-muted">Not started</dt>
            <dd>{trialRanOutUnstarted(s.trial!) ? `Sign-in ended ${formatBillingDate(trialLastDay(endsOn))}` : `Ended by Primolar on ${formatBillingDate(endsOn)}`}</dd>
          </>
        ) : (
          <>
            <dt className="text-ink-muted">{waiting ? "Waiting for" : "Started"}</dt>
            <dd>{waiting ? `${row.owner?.name ?? "The Owner"} to sign in and choose a password` : formatBillingDate(startedOn)}</dd>
            <dt className="text-ink-muted">{waiting ? "Sign in by" : "Last day"}</dt>
            <dd>
              {formatBillingDate(trialLastDay(endsOn))}
              {!ended && <span className="text-ink-muted"> ({daysLeft(trialDaysLeft(endsOn, s.today))})</span>}
            </dd>
            {waiting && (
              <>
                <dt className="text-ink-muted">Then</dt>
                <dd>3 free days, starting that day</dd>
              </>
            )}
          </>
        )}
        <dt className="text-ink-muted">To keep it</dt>
        <dd className="tabular-nums">
          {formatPeso(s.nextAmount)} <span className="text-ink-muted">(setup + first month, {TIER_LABEL[s.nextTier]}, includes VAT)</span>
        </dd>
        <dt className="text-ink-muted">Texts</dt>
        <dd>Off until paid</dd>
      </dl>
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => setOpen("payment")}>Record payment</Button>
        {(!waiting || ended) && (
          <Button
            variant="outline"
            disabled={extend.isPending}
            onClick={give3Days}
          >
            {waiting ? "Start the 3 days now" : "Add 3 more days"}
          </Button>
        )}
        {!ended && (
          <Button variant="outline" onClick={() => setOpen("end")}>
            End trial now
          </Button>
        )}
      </div>
      {waiting && (
        <p className="text-sm text-ink-muted">
          {ended
            ? "Start the 3 days now reopens the clinic, with today as day 1. Do it when the Owner is ready."
            : "Lost the temporary password? Reset it in the Owner section below."}
        </p>
      )}
      <p className="text-sm text-ink-muted">Record payment turns the trial into a normal paid month starting that day. The next due date is a month after.</p>
      <ReceiptsSent s={s} />
      {open === "payment" && <MonthPaymentDialog name={row.account.name} s={s} onClose={close} returnFocus={returnFocus} />}
      {open === "end" && <EndTrialDialog row={row} waiting={waiting} onClose={close} returnFocus={returnFocus} />}
    </SectionCard>
  );
}

/** Says what ending does before it happens; Add 3 more days (Start the 3 days now, if it never started) undoes it, so the confirm names that way back. */
function EndTrialDialog({ row, waiting, onClose, returnFocus }: { row: AccountOverview; waiting: boolean; onClose: () => void; returnFocus: () => void }) {
  const end = useEndTrial(row.account.id);
  const name = row.account.name;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent onCloseAutoFocus={(e) => (e.preventDefault(), returnFocus())}>
        <DialogHeader>
          <DialogTitle>End {name}&apos;s free trial now?</DialogTitle>
          <DialogDescription>
            {name} is paused at once: staff can&apos;t sign in, and the Owner can only pay. Nothing is deleted. Recording their payment reopens it, and{" "}
            {waiting ? "Start the 3 days now gives them their trial" : "Add 3 more days gives them more time"}.
          </DialogDescription>
        </DialogHeader>
        {end.error && <p role="alert" className="text-sm text-danger">{end.error.message}</p>}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Keep the trial</Button>
          <Button
            variant="destructive"
            disabled={end.isPending}
            onClick={() => end.mutate(undefined, { onSuccess: () => (toast.success(`${name}'s free trial has ended`), onClose()) })}
          >
            End trial now
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

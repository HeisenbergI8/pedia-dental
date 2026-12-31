"use client";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { formatBillingDate, trialLastDay, trialRanOutUnstarted } from "@pedia/shared";
import { useSession } from "@/features/auth/access";
import { useSignOut } from "@/features/auth/api";
import { useSubscription } from "../api";
import { ClinicLogo } from "./clinic-logo";
import { PlanPanel } from "./plan-panel";

/**
 * B12 decision 25: the Owner of a clinic paused for an unpaid subscription sees only their plan, to pay and send the
 * receipt. No nav: every other route answers 403. Once Primolar confirms, the next check of /auth/me opens the app.
 */
export function BillingOnlyScreen() {
  const name = useSession()?.user.name;
  const signOut = useSignOut();
  const qc = useQueryClient();
  // Free trial (preview screen 4, decision 23): the heading and first line say the trial ended, naming its last day.
  const trial = useSubscription().data?.trial;
  const missed = !!trial?.waiting && trialRanOutUnstarted(trial); // the 14 days to start it ran out, not ended by Primolar
  return (
    <div className="min-h-screen bg-ground">
      <header className="border-b border-line bg-surface">
        <div className="mx-auto flex h-16 max-w-3xl items-center gap-3 px-4 sm:px-6">
          <ClinicLogo className="w-40" />
          <Button variant="outline" size="sm" className="ml-auto" onClick={signOut}>Sign out</Button>
        </div>
      </header>
      <main id="main" tabIndex={-1} className="mx-auto w-full max-w-3xl space-y-5 px-4 py-6 outline-none sm:px-6 lg:py-8">
        <div className="space-y-2">
          <h1 className="text-2xl font-semibold tracking-tight">{missed ? "Your free trial wasn't started in time" : trial ? "Your free trial has ended" : "Your clinic is paused"}</h1>
          <p className="text-ink-muted">
            {trial?.waiting
              ? `Hi ${name}. ${missed ? `The time to start it ended on ${formatBillingDate(trialLastDay(trial.endsOn))}` : `Primolar ended it on ${formatBillingDate(trial.endsOn)}, before its 3 days started`}, so your clinic is paused. To use your 3 free days, contact Primolar.`
              : trial
              ? `Hi ${name}. Your free trial's last day was ${formatBillingDate(trialLastDay(trial.endsOn))}, so your staff can't sign in for now.`
              : `Hi ${name}. Your Primolar subscription is unpaid, so your staff can't sign in.`}{" "}
            Every record is kept. Pay below and send your receipt; once Primolar confirms it, your clinic reopens
            {trial && !trial.waiting ? " right where you left it" : ""}.
          </p>
          <Button variant="link" className="h-auto px-0" onClick={() => void qc.invalidateQueries({ queryKey: ["session-user"] })}>
            Primolar confirmed it? Open the clinic
          </Button>
        </div>
        <PlanPanel />
      </main>
    </div>
  );
}

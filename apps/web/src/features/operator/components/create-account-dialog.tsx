"use client";
import { useState } from "react";
import { FormProvider, useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { format } from "date-fns";
import type { z } from "zod";
import {
  CreateAccountInput, TIER_LABEL, TRIAL_NO_DESIGN, amountDue, brandColorProblem, formatBillingDate, trialLastDay, trialQuote, trialSignInEndsOn,
  type AccountStart, type CreateAccountResult, type PriceList, type Tier,
} from "@pedia/shared";
import { ChoiceChips } from "@/components/choice-chips";
import { Loading } from "@/components/brand";
import { CheckField } from "@/components/check-field";
import { FormField } from "@/components/form-field";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { AmountDueSummary, SignupFields, emptySignup, showDuplicate, type SignupFiles } from "@/features/signup/components/signup-fields";
import { useCreateAccount, useOperatorFoundingPromo, useOperatorPrices } from "../api";
import { OwnerPassword } from "./owner-password";
import { PaymentFields } from "./payment-fields";

/** Free trial (preview screen 1): the Payment choice, the paid start as today first. */
const START: { value: AccountStart; label: string; hint: string }[] = [
  { value: "paid", label: "Paid now", hint: "Record their payment, as today" },
  { value: "trial", label: "Free 3-day trial", hint: "Nothing to pay yet" },
];

/** A sign-up by phone or in person (billing #16): the public form's fields, plus the payment marked by hand. */
// `signedOnFile` starts unticked (privacy #8): the operator ticks it once they hold the signed copy.
const empty = () => ({
  ...emptySignup(),
  start: "paid" as const,
  payment: { method: "bank_transfer" as const, reference: "", paidOn: format(new Date(), "yyyy-MM-dd") },
  signedOn: format(new Date(), "yyyy-MM-dd"),
});

/**
 * Billing #16: a clinic signed up by phone or in person, created at once: the same fields and branding choices as
 * Get started, and the upfront payment recorded by hand. The Owner's temporary password and PIN show once (#21).
 */
export function CreateAccountDialog({ onClose }: { onClose: () => void }) {
  const create = useCreateAccount();
  const prices = useOperatorPrices();
  const promo = useOperatorFoundingPromo();
  const [result, setResult] = useState<CreateAccountResult>();
  const [files, setFiles] = useState<SignupFiles>({ references: [] });
  const [logoError, setLogoError] = useState<string>();
  const form = useForm<z.input<typeof CreateAccountInput>, unknown, CreateAccountInput>({ resolver: zodResolver(CreateAccountInput), defaultValues: empty() });
  const [tier, choice, start] = useWatch({ control: form.control, name: ["account.tier", "branding.choice", "start"] });
  const trial = start === "trial";
  const submit = form.handleSubmit((input) => {
    if (input.branding.choice === "own") {
      if (!files.logo) return setLogoError("Add the clinic's logo, or choose Use the default look");
      if (brandColorProblem(input.branding.brandColor)) return;
    }
    setLogoError(undefined);
    // Free trial (decision 2): no payment is sent at all.
    const payment = input.start === "paid" && input.payment ? { ...input.payment, reference: input.payment.reference || undefined } : undefined;
    create.mutate(
      { input: { ...input, payment }, logo: files.logo, references: files.references },
      {
        onSuccess: setResult,
        // Billing #10: a duplicate name or contact email goes under its own field.
        onError: (e) => showDuplicate(e, form.setError),
      },
    );
  });
  const fieldConflict = !!(form.formState.errors.account?.name || form.formState.errors.account?.contactEmail);

  return (
    <Dialog open onOpenChange={(o) => !o && !result && onClose()}>
      {/* No X once the password shows: "I've passed it on" is the way out, so it isn't lost to a stray click. */}
      <DialogContent showCloseButton={!result} className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{result ? `${result.overview.account.name} is on Primolar` : "New clinic account"}</DialogTitle>
          <DialogDescription>
            {result
              ? "Pass the Owner's sign-in on in person or by phone."
              : "For a clinic signing up by phone or in person. It is created at once, already in its look, once the payment is recorded here or on a free 3-day trial."}
          </DialogDescription>
        </DialogHeader>
        {result ? (
          <OwnerPassword result={result} onDone={onClose} />
        ) : !prices.data ? (
          <Loading compact label="Loading prices" />
        ) : (
          <FormProvider {...form}>
            <form onSubmit={submit} noValidate className="space-y-6">
              <SignupFields prices={prices.data} files={files} onFilesChange={setFiles} logoError={logoError} />
              <fieldset className="space-y-4 border-t border-line pt-5">
                <legend className="mb-3 text-base font-semibold">Payment</legend>
                <ChoiceChips
                  size="card"
                  className="grid sm:flex"
                  aria-label="Payment"
                  value={start}
                  onChange={(v) => form.setValue("start", v, { shouldValidate: form.formState.isSubmitted })}
                  options={START}
                />
                {trial ? (
                  <TrialTerms
                    prices={prices.data}
                    tier={tier}
                    freeSetup={(promo.data?.slotsLeft ?? 0) > 0}
                    designProblem={choice === "designed" ? TRIAL_NO_DESIGN : undefined}
                  />
                ) : (
                  <>
                    <AmountDueSummary quote={amountDue(prices.data, tier, choice)} />
                    <PaymentFields prefix="payment." />
                  </>
                )}
              </fieldset>
              <fieldset className="space-y-4 border-t border-line pt-5">
                <legend className="mb-3 text-base font-semibold">Agreement</legend>
                <CheckField name="signedOnFile">
                  Signed agreement on file: the Owner signed the Terms of Service and the Data Processing Agreement
                </CheckField>
                <FormField name="signedOn" label="Signed on">
                  <Input type="date" className="sm:w-56" {...form.register("signedOn")} />
                </FormField>
              </fieldset>
              {create.error && !fieldConflict && <p role="alert" className="text-sm text-danger">{create.error.message}</p>}
              <DialogFooter>
                <Button type="button" variant="ghost" onClick={onClose}>
                  Cancel
                </Button>
                <Button type="submit" disabled={create.isPending}>
                  {create.isPending ? "Creating" : trial ? "Create the trial account" : "Create clinic account"}
                </Button>
              </DialogFooter>
            </form>
          </FormProvider>
        )}
      </DialogContent>
    </Dialog>
  );
}

/**
 * Preview screen 1's box: when the trial starts and the last day it can (trial at first sign-in), what keeping it costs at today's prices (setup FREE
 * while a founding slot is left, decision 19), and that texts stay off (decision 5). Display only: the server dates it.
 */
function TrialTerms({ prices, tier, freeSetup, designProblem }: { prices: PriceList; tier: Tier; freeSetup: boolean; designProblem?: string }) {
  const signInBy = trialLastDay(trialSignInEndsOn(format(new Date(), "yyyy-MM-dd")));
  return (
    <div className="space-y-3">
      <p className="rounded-lg border border-info-line bg-info-bg px-4 py-3 text-sm text-info">
        The 3 days start when the Owner signs in and chooses their own password. They have until {formatBillingDate(signInBy)} to do that. If
        they don&apos;t, the clinic is paused and any founding slot it holds goes back. If they don&apos;t pay after the 3 days, it is paused too.
        Every record is kept.
      </p>
      <AmountDueSummary quote={trialQuote(prices, tier, freeSetup)} title="To keep it after the trial" />
      <div className="space-y-1 text-sm">
        <h3 className="font-semibold">During the trial</h3>
        <ul className="list-disc space-y-0.5 pl-5 text-ink-muted">
          <li>Everything in the {TIER_LABEL[tier]} plan they picked above</li>
          <li>Texts to parents stay off until they pay (each text costs Primolar money)</li>
        </ul>
      </div>
      {designProblem && <p role="alert" className="text-sm text-danger">{designProblem}</p>}
    </div>
  );
}

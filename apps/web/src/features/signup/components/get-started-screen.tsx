"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CheckIcon } from "lucide-react";
import { FormProvider, useForm, useFormContext, useWatch, type FieldErrors, type FieldPath } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { BRANDING_CHOICE_LABEL, FOUNDING_PROMO, GetStartedInput, type FoundingPromo, TIER_LABEL, amountDue, brandColorProblem, formatPeso, openingHoursSummary, type PriceList } from "@pedia/shared";
import { Loading } from "@/components/brand";
import { CheckField } from "@/components/check-field";
import { ErrorState } from "@/components/error-state";
import { SectionCard } from "@/components/section-card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { useFoundingPromo, usePrices, useSubmitSignup } from "../api";
import {
  AmountDueSummary,
  SignupBranchFields,
  SignupClinicFields,
  SignupLookFields,
  SignupOwnerFields,
  SignupPlanFields,
  emptySignup,
  showDuplicate,
  type SignupFiles,
} from "./signup-fields";
import { foundingPromoNote } from "@/features/plans/plans-content";
import { FoundingPromoNotice } from "./founding-promo-notice";
import { SignupFrame } from "./signup-frame";

type Field = FieldPath<GetStartedInput>;

/** One topic per screen (GOV.UK "one thing per page"); Next checks only that step's fields. */
const STEPS: { title: string; fields: Field[] }[] = [
  { title: "Your clinic", fields: ["account.name", "account.contactEmail", "account.tin"] },
  { title: "Plan", fields: ["account.tier"] },
  { title: "First branch", fields: ["branch"] },
  { title: "Owner", fields: ["owner"] },
  { title: "Your clinic's look", fields: ["branding"] },
  { title: "Check and send", fields: ["acceptTerms"] },
];
const LOOK = 4;
const REVIEW = STEPS.length - 1;

/** The step that asks for a field, so an error found at Send opens where it can be fixed. */
const stepOf = (path: string) => STEPS.findIndex((s) => s.fields.some((f) => path === f || path.startsWith(`${f}.`)));

/** The dotted path of the first field with an error, in the form's order. */
function firstError(errors: FieldErrors, prefix = ""): string | undefined {
  for (const [key, value] of Object.entries(errors)) {
    if (!value || typeof value !== "object") continue;
    const path = prefix ? `${prefix}.${key}` : key;
    if ("message" in value && typeof value.message === "string") return path;
    const inner = firstError(value as FieldErrors, path);
    if (inner) return inner;
  }
  return undefined;
}

/** Billing #4–#11: the public form, one step at a time. No sign-in; the clinic exists only once Primolar approves it (#12). */
export function GetStartedScreen() {
  const prices = usePrices();
  // Decision 8: waited for, so the fee never flips from full to FREE; a failed read quotes the normal fee.
  const promo = useFoundingPromo();
  return (
    <SignupFrame>
      <header className="space-y-2">
        <h1 className="text-3xl font-semibold tracking-tight">Get started with Primolar</h1>
        <p className="max-w-prose text-ink-muted">
          Tell us about your clinic. It takes about 5 minutes, and you&apos;ll need your TIN and your branch&apos;s hours. Then you pay, and
          once Primolar approves your sign-up, the Owner signs in.
        </p>
        <p className="text-sm text-ink-muted">
          Already signed up?{" "}
          <a href="#check-signup" className="font-semibold text-brand underline underline-offset-2">
            Check your sign-up
          </a>
        </p>
      </header>
      {(prices.isLoading || promo.isLoading) && <Loading label="Loading plans and prices" />}
      {prices.error && <ErrorState what="the plans and prices" onRetry={() => void prices.refetch()} />}
      {prices.data && !promo.isLoading && <SignupSteps prices={prices.data} founding={promo.data} />}
      <CheckSignup />
    </SignupFrame>
  );
}

function SignupSteps({ prices, founding }: { prices: PriceList; founding?: FoundingPromo }) {
  const foundingPromo = !!founding && founding.slotsLeft > 0;
  const router = useRouter();
  const send = useSubmitSignup();
  const [files, setFiles] = useState<SignupFiles>({ references: [] });
  const [logoError, setLogoError] = useState<string>();
  const [step, setStep] = useState(0);
  /** Once the clinic has seen Check and send, every step's main button goes straight back to it. */
  const [reachedReview, setReachedReview] = useState(false);
  const form = useForm<GetStartedInput>({ resolver: zodResolver(GetStartedInput), defaultValues: emptySignup() });
  const [tier, choice] = useWatch({ control: form.control, name: ["account.tier", "branding.choice"] });

  const top = useRef<HTMLDivElement>(null);
  const refusal = useRef<HTMLParagraphElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const focusAfterMove = useRef<Field | "heading" | null>(null);
  useEffect(() => {
    const target = focusAfterMove.current;
    focusAfterMove.current = null;
    if (!target) return;
    top.current?.scrollIntoView({ block: "start" });
    if (target === "heading") heading.current?.focus({ preventScroll: true });
    else form.setFocus(target);
  }, [step, form]);

  const go = (to: number, focus: Field | "heading" = "heading") => {
    focusAfterMove.current = focus;
    if (to === REVIEW) setReachedReview(true);
    setStep(to);
  };

  /** What the schema can't say: Use my own needs a logo file and a colour that passes (billing #19). */
  const lookReady = () => {
    const branding = form.getValues("branding");
    if (branding.choice !== "own") return true;
    if (!files.logo) {
      setLogoError("Add your logo, or choose Use the default look");
      return false;
    }
    return !brandColorProblem(branding.brandColor); // the colour field already says why
  };

  const next = async () => {
    if (!(await form.trigger(STEPS[step]!.fields, { shouldFocus: true }))) return;
    if (step === LOOK && !lookReady()) return;
    setLogoError(undefined);
    go(reachedReview ? REVIEW : step + 1);
  };

  const submit = form.handleSubmit(
    (input) => {
      if (!lookReady()) return go(LOOK);
      send.mutate(
        { input, logo: files.logo, references: files.references },
        {
          // The form showed FREE but the last slot went first: the status page says why the fee is back.
          onSuccess: (view) => router.push(`/get-started/${view.reference}${foundingPromo && !view.quote.foundingPromo ? "?promo=ended" : ""}`),
          // Billing #10: a duplicate name or email is fixed on step 1, under its field.
          onError: (e) =>
            showDuplicate(e, (field, error) => {
              form.setError(field, error);
              go(0, field);
            }),
        },
      );
    },
    (errors) => {
      const path = firstError(errors);
      const at = path ? stepOf(path) : REVIEW;
      if (at !== REVIEW && path) go(at, path as Field);
    },
  );

  const fieldConflict = !!(form.formState.errors.account?.name || form.formState.errors.account?.contactEmail);
  // A refusal that names no field: keyboard and screen-reader users land on it, not at the top of the page.
  useEffect(() => {
    if (send.error && !fieldConflict) refusal.current?.focus();
  }, [send.error, fieldConflict]);
  // Decision 8: shown while slots are left. The server takes the slot at submission and its answer is the real quote.
  const quote = amountDue(prices, tier, choice, foundingPromo);
  const last = step === REVIEW;

  return (
    <FormProvider {...form}>
      <div ref={top} className="scroll-mt-6 space-y-5">
        <StepProgress step={step} />
        <form
          noValidate
          onSubmit={(e) => {
            if (last) return void submit(e);
            e.preventDefault();
            void next();
          }}
        >
          <SectionCard className="space-y-5 sm:p-6">
            <h2 ref={heading} tabIndex={-1} className="font-title text-xl font-semibold outline-none">
              {STEPS[step]!.title}
            </h2>

            {step === 0 && <SignupClinicFields />}
            {step === 1 && (
              <>
                {founding && foundingPromo && <FoundingPromoNotice compact note={foundingPromoNote(prices, founding)} />}
                <SignupPlanFields prices={prices} foundingPromo={foundingPromo} />
                <p className="rounded-lg bg-selected px-4 py-3 text-sm text-ink-muted">
                  Due when you sign up: <span className="font-semibold text-ink tabular-nums">{formatPeso(quote.total)}</span>,{" "}
                  {quote.foundingPromo
                    ? `your first month${quote.designAddOn > 0 ? " and the design" : ""}. Setup is FREE with the ${FOUNDING_PROMO}.`
                    : `the setup fee and your first month${quote.designAddOn > 0 ? ", and the design" : ""}.`}
                </p>
              </>
            )}
            {step === 2 && <SignupBranchFields />}
            {step === 3 && <SignupOwnerFields />}
            {step === 4 && <SignupLookFields prices={prices} files={files} onFilesChange={setFiles} logoError={logoError} />}
            {last && (
              <>
                <p className="-mt-3 text-sm text-ink-muted">Look over your details. Tap Change to fix anything.</p>
                <Review files={files} onChange={(at) => go(at)} />
                <AmountDueSummary quote={quote} />
                <p className="text-sm text-ink-muted">
                  Paid once, upfront: {quote.foundingPromo ? "your first month" : "the setup fee and your first month"}
                  {quote.designAddOn > 0 ? ", and the design" : ""}. You&apos;ll see how to pay on the next page.
                </p>
                <CheckField name="acceptTerms">
                  I&apos;m authorised to act for this clinic and accept the{" "}
                  <Link href="/legal/terms" target="_blank" className="font-semibold text-brand underline underline-offset-2">
                    Terms of Service
                  </Link>{" "}
                  and the{" "}
                  <Link href="/legal/dpa" target="_blank" className="font-semibold text-brand underline underline-offset-2">
                    Data Processing Agreement
                  </Link>
                  .
                </CheckField>
                {send.error && !fieldConflict && (
                  <p ref={refusal} tabIndex={-1} role="alert" className="text-sm text-danger outline-none">
                    {send.error.message}
                  </p>
                )}
              </>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              {step > 0 ? (
                <Button type="button" variant="outline" size="lg" onClick={() => go(step - 1)}>
                  Back
                </Button>
              ) : (
                <span />
              )}
              <Button type="submit" size="lg" disabled={send.isPending}>
                {last ? (send.isPending ? "Sending" : "Send sign-up") : reachedReview ? `Save and back to step ${STEPS.length}` : `Next: ${STEPS[step + 1]!.title}`}
              </Button>
            </div>
          </SectionCard>
        </form>
      </div>
    </FormProvider>
  );
}

/** "Step 2 of 6 · Plan" and one bar segment per step; finished steps are ticked. */
function StepProgress({ step }: { step: number }) {
  return (
    <div className="space-y-2">
      <p className="text-sm text-ink-muted">
        <span className="font-semibold text-ink">
          Step {step + 1} of {STEPS.length}
        </span>{" "}
        · {STEPS[step]!.title}
      </p>
      <ol aria-hidden className="grid grid-cols-6 gap-1.5">
        {STEPS.map((s, i) => (
          <li key={s.title} className={cn("min-w-0 space-y-1.5 text-xs", i === step ? "font-semibold text-ink" : "text-ink-muted")}>
            <span className={cn("block h-1.5 rounded-full transition-colors duration-(--duration-fast)", i <= step ? "bg-brand" : "bg-line")} />
            <span className="hidden items-center gap-1 truncate sm:flex">
              {i < step && <CheckIcon className="size-3 shrink-0 text-brand" />}
              <span className="truncate">{s.title}</span>
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}

/** Check your answers (GOV.UK): every step's answers, each with a way back to that step. */
function Review({ files, onChange }: { files: SignupFiles; onChange: (step: number) => void }) {
  const form = useFormContext<GetStartedInput>();
  useWatch({ control: form.control }); // re-render as answers change
  const v = form.getValues();
  const look = BRANDING_CHOICE_LABEL[v.branding.choice] + (v.branding.choice === "own" && files.logo ? ` · ${files.logo.name}` : "");
  const rows: [number, ReactNode][] = [
    [0, <>{v.account.name}<br />{v.account.contactEmail} · TIN {v.account.tin}</>],
    [1, `${TIER_LABEL[v.account.tier]} plan`],
    [2, <>{v.branch.name}<br />{v.branch.address} · {v.branch.phone}<br />{openingHoursSummary(v.branch.openingHours) ?? "Closed every day"}</>],
    [3, <>{v.owner.fullName}<br />{v.owner.email}{v.owner.role === "dentist" ? " · also treats patients" : ""}</>],
    [LOOK, look],
  ];
  return (
    <dl className="divide-y divide-line-soft border-y border-line-soft text-sm">
      {rows.map(([at, value]) => (
        <div key={at} className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 py-3 sm:grid-cols-[9rem_1fr_auto]">
          <dt className="text-ink-muted">{STEPS[at]!.title}</dt>
          <dd className="col-span-2 row-start-2 min-w-0 wrap-anywhere sm:col-span-1 sm:row-start-1 sm:col-start-2">{value}</dd>
          <button
            type="button"
            onClick={() => onChange(at)}
            className="col-start-2 row-start-1 self-start rounded-sm font-semibold text-brand underline underline-offset-2 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none sm:col-start-3"
          >
            Change<span className="sr-only"> {STEPS[at]!.title}</span>
          </button>
        </div>
      ))}
    </dl>
  );
}

/** A1: how a client comes back to their sign-up, a rejection's reason included. */
function CheckSignup() {
  const router = useRouter();
  const [reference, setReference] = useState("");
  return (
    <div id="check-signup" className="scroll-mt-6">
      <SectionCard title="Already signed up?" description="Enter the reference from your thank-you page to see where your sign-up is.">
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (reference.trim()) router.push(`/get-started/${encodeURIComponent(reference.trim().toUpperCase())}`);
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor="check-reference">Reference</Label>
            <Input id="check-reference" value={reference} onChange={(e) => setReference(e.target.value)} placeholder="PRM-XXXX-XXXX" autoComplete="off" spellCheck={false} className="w-48 font-mono uppercase" />
          </div>
          <Button type="submit" variant="outline">Check sign-up</Button>
        </form>
      </SectionCard>
    </div>
  );
}

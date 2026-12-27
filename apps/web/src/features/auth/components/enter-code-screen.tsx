"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { FormProvider, useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { RESET_CODE, ResetCodeInput, linkPath } from "@pedia/shared";
import { FormField } from "@/components/form-field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ApiError } from "@/lib/api-client";
import { useCheckCode, useRequestReset } from "@/features/portal/api";
import { AuthCard } from "./set-password-screen";

const Form = ResetCodeInput.pick({ code: true });
const linkButton = "h-auto min-h-6 p-0";

/** Whole seconds until a new code can be asked for: the server texts nothing sooner. */
function useSecondsUntil(at: number) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return Math.max(0, Math.ceil((at - now) / 1000));
}

/**
 * The texted 6-digit code, exchanged for the token the set-password page takes. `login` is shown as typed. Nothing here
 * says whether it has an account, nor why a code didn't work.
 */
export function EnterCodeScreen({ login, onBack }: { login: string; onBack: () => void }) {
  const router = useRouter();
  const check = useCheckCode();
  const resend = useRequestReset();
  const [askedAt, setAskedAt] = useState(Date.now);
  const wait = useSecondsUntil(askedAt + RESET_CODE.resendMs);
  // Checked on Continue only: a half-typed code isn't an error yet.
  const form = useForm({ resolver: zodResolver(Form), defaultValues: { code: "" }, reValidateMode: "onSubmit" });

  const submit = form.handleSubmit(({ code }) => {
    if (resend.isError) resend.reset();
    check.mutate({ login, code }, {
      onSuccess: ({ token }) => router.replace(linkPath(token)),
      onError: (error) => {
        if (error instanceof ApiError && error.status === 400) form.setError("code", { message: error.message }, { shouldFocus: true });
      },
    });
  });
  const askAgain = () =>
    resend.mutate({ login }, {
      onSuccess: () => {
        setAskedAt(Date.now());
        check.reset();
        form.clearErrors("code");
        form.setValue("code", "");
        form.setFocus("code");
      },
    });

  const byEmail = login.includes("@");
  // A 400 sits on the field itself.
  const failed = resend.error ?? (check.error instanceof ApiError && check.error.status === 400 ? null : check.error);
  return (
    <AuthCard title="Enter your code">
      <p role="status" className="text-sm text-ink-muted">
        If <span className="break-words">{login}</span> has a portal account, we&apos;ve texted{" "}
        {resend.isSuccess ? "a new code. Use the newest one." : byEmail ? "a 6-digit code to its mobile number." : "it a 6-digit code."} It works for 10 minutes.
      </p>
      <FormProvider {...form}>
        <form noValidate onSubmit={submit} className="space-y-4">
          <FormField name="code" label="6-digit code">
            <Input
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              autoFocus
              className="h-14 text-2xl font-semibold tracking-[0.25em] tabular-nums md:text-2xl"
              {...form.register("code")}
            />
          </FormField>
          {failed && <p role="alert" className="text-sm text-danger">{failed.message}</p>}
          <Button type="submit" className="w-full" disabled={check.isPending || check.isSuccess}>
            {check.isPending ? "Checking" : "Continue"}
          </Button>
        </form>
      </FormProvider>
      {wait > 0 ? (
        <p className="text-sm text-ink-muted">
          No text yet? You can ask for a new code in {Math.floor(wait / 60)}:{String(wait % 60).padStart(2, "0")}.
        </p>
      ) : (
        <Button type="button" variant="link" className={linkButton} disabled={resend.isPending || check.isPending || check.isSuccess} onClick={askAgain}>
          {resend.isPending ? "Sending" : "Text me a new code"}
        </Button>
      )}
      {resend.isSuccess && <p className="text-sm text-ink-muted">Still no text? Ask your clinic&apos;s front desk to show you a reset QR code.</p>}
      <div>
        <Button type="button" variant="link" className={linkButton} onClick={onBack}>Use a different number</Button>
      </div>
    </AuthCard>
  );
}

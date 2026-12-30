"use client";
import Link from "next/link";
import { FormProvider, useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { PasswordResetInput } from "@pedia/shared";
import { FormField } from "@/components/form-field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useRequestReset } from "@/features/portal/api";
import { formatPhone } from "@/lib/format";
import { EnterCodeScreen } from "./enter-code-screen";
import { AuthCard } from "./set-password-screen";

/** Primolar's own number, public on purpose: a locked-out Owner can't sign in to see Contact support. */
const PRIMOLAR_PHONE = "09628446853";

/**
 * A parent asks for a reset code by text (B11 decisions 6, 19), then types it (EnterCodeScreen). The answer is the same whether or not the number has an
 * account, so the page can't be used to learn who is a patient's parent.
 */
export function ForgotPasswordScreen() {
  const reset = useRequestReset();
  const form = useForm<PasswordResetInput>({ resolver: zodResolver(PasswordResetInput), defaultValues: { login: "" } });
  // The value as typed: the submitted one is already rewritten to 639….
  if (reset.isSuccess) return <EnterCodeScreen login={form.getValues("login").trim()} onBack={reset.reset} />;
  return (
    <AuthCard title="Forgot your password?">
      <p className="text-sm text-ink-muted">For parents. We&apos;ll text a 6-digit code to the mobile number your clinic has. Staff: ask your clinic&apos;s Owner.</p>
      <p className="text-sm"><strong>Clinic Owners: call or text Primolar</strong> at <a href={`tel:${PRIMOLAR_PHONE}`} className="whitespace-nowrap font-semibold text-brand tabular-nums underline-offset-2 hover:underline">{formatPhone(PRIMOLAR_PHONE)}</a>. We&apos;ll call you back on the number we have on file.</p>
      <FormProvider {...form}>
        <form noValidate onSubmit={form.handleSubmit((input) => reset.mutate(input))} className="space-y-4">
          <FormField name="login" label="Mobile number or email">
            <Input type="text" inputMode="email" autoComplete="username" autoFocus {...form.register("login")} />
          </FormField>
          {reset.error && <p role="alert" className="text-sm text-danger">{reset.error.message}</p>}
          <Button type="submit" className="w-full" disabled={reset.isPending}>
            {reset.isPending ? "Sending" : "Text me a code"}
          </Button>
        </form>
      </FormProvider>
      <p className="text-sm text-ink-muted">No text? Ask your clinic&apos;s front desk to show you a reset QR code.</p>
      <Link href="/login" className="text-sm font-semibold text-brand underline-offset-2 hover:underline">Back to sign in</Link>
    </AuthCard>
  );
}

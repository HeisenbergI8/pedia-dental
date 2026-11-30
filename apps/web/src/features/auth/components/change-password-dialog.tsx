"use client";
import { FormProvider, useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";
import { ChangePasswordInput } from "@pedia/shared";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useChangePassword } from "../api";
import { PasswordField } from "./password-field";

/**
 * A staff member, the Owner included, changes their own password from the account menu: the same POST /auth/password
 * as "Choose your password" and the parent's page. Every other device signed in as them signs in again; this one stays.
 * A seeded demo login keeps the demo password (the 403 says so), and five wrong current passwords lock the check for a
 * while, as sign-in does (security review #7).
 */
export function ChangePasswordDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const change = useChangePassword();
  const form = useForm<ChangePasswordInput>({ resolver: zodResolver(ChangePasswordInput), defaultValues: { current: "", next: "" } });

  const close = (next: boolean) => {
    if (!next) {
      form.reset();
      change.reset();
    }
    onOpenChange(next);
  };

  const submit = form.handleSubmit((input) =>
    change.mutateAsync(input).then(
      () => {
        toast.success("Password changed. Other devices signed in as you will ask you to sign in again.");
        close(false);
      },
      () => undefined, // shown from change.error below
    ),
  );

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Change password</DialogTitle>
          <DialogDescription>You stay signed in here. Anywhere else you&apos;re signed in, you&apos;ll sign in again with the new password.</DialogDescription>
        </DialogHeader>
        <FormProvider {...form}>
          {/* A new try clears the last server answer first, so it never shows beside a field's own message. */}
          <form
            id="change-password"
            noValidate
            onSubmit={(e) => {
              change.reset();
              void submit(e);
            }}
            className="space-y-4"
          >
            <PasswordField name="current" label="Current password" autoComplete="current-password" register={form.register("current")} />
            <PasswordField name="next" label="New password" hint="At least 8 characters" autoComplete="new-password" register={form.register("next")} />
            {change.error && <p role="alert" className="text-sm text-danger">{change.error.message}</p>}
          </form>
        </FormProvider>
        <DialogFooter>
          <Button variant="outline" onClick={() => close(false)}>
            Cancel
          </Button>
          <Button type="submit" form="change-password" disabled={change.isPending}>
            {change.isPending ? "Saving" : "Change password"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

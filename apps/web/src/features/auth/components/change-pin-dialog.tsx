"use client";
import { FormProvider, useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";
import { ChangePinInput } from "@pedia/shared";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useChangePin } from "../api";
import { PasswordField } from "./password-field";

/**
 * A staff member, the Owner included, sets their own switch-user PIN from the account menu, with their password: someone
 * who forgot the PIN can still change it. Nobody is signed out. Five wrong passwords lock the check, as Change password's.
 */
export function ChangePinDialog({ onClose, onCloseAutoFocus }: { onClose: () => void; onCloseAutoFocus: (e: Event) => void }) {
  const change = useChangePin();
  const form = useForm<ChangePinInput>({ resolver: zodResolver(ChangePinInput), defaultValues: { current: "", pin: "" } });

  const submit = form.handleSubmit((input) =>
    change.mutateAsync(input).then(
      () => {
        toast.success("PIN changed. Use it the next time you switch user.");
        onClose();
      },
      () => undefined, // shown from change.error below
    ),
  );

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent onCloseAutoFocus={onCloseAutoFocus}>
        <DialogHeader>
          <DialogTitle>Change PIN</DialogTitle>
          <DialogDescription>You use it to switch users on a shared computer.</DialogDescription>
        </DialogHeader>
        <FormProvider {...form}>
          {/* A new try clears the last server answer first, so it never shows beside a field's own message. */}
          <form
            id="change-pin"
            noValidate
            onSubmit={(e) => {
              change.reset();
              void submit(e);
            }}
            className="space-y-4"
          >
            <PasswordField name="current" label="Current password" autoComplete="current-password" register={form.register("current")} />
            <PasswordField name="pin" label="New PIN" hint="4 numbers" autoComplete="off" what="PIN" inputMode="numeric" maxLength={4} register={form.register("pin")} />
            {change.error && <p role="alert" className="text-sm text-danger">{change.error.message}</p>}
          </form>
        </FormProvider>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="change-pin" disabled={change.isPending}>
            {change.isPending ? "Saving" : "Change PIN"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

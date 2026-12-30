"use client";
import { useRef, useState } from "react";
import type { AccountOverview, ResetOwnerPasswordResult } from "@pedia/shared";
import { Loading } from "@/components/brand";
import { ErrorState } from "@/components/error-state";
import { TemporaryPassword } from "@/components/temporary-password";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useReturnFocus } from "@/lib/use-return-focus";
import { useOwnerReset, useResetOwnerPassword } from "../api";

/**
 * Primolar resets a clinic Owner's password (feature-password-pin-reset). This hands over a clinic's master login, so the
 * operator first calls a number the clinic has on file and says so; the API refuses it otherwise. The new password shows once.
 */
export function OwnerResetDialog({ clinicId, owner, paused, onClose }: { clinicId: string; owner: NonNullable<AccountOverview["owner"]>; paused: boolean; onClose: () => void }) {
  const returnFocus = useReturnFocus();
  const onFile = useOwnerReset(clinicId);
  const reset = useResetOwnerPassword(clinicId);
  const [result, setResult] = useState<ResetOwnerPasswordResult>();
  const [chosen, setChosen] = useState<string>();
  const [called, setCalled] = useState<string>(); // the number that was ticked: another number unticks the box
  const sent = useRef(false); // one reset per dialog: a fast double-click must not send two
  const phones = onFile.data?.phones ?? [];
  const phone = (phones.find((p) => p.phone === chosen) ?? phones[0])?.phone;
  const ticked = !!phone && called === phone;
  const locked = reset.isPending || !!result; // the password can't be shown again, so no stray Escape or click loses it

  const submit = () => {
    if (!ticked || sent.current) return;
    sent.current = true;
    reset.mutate({ ownerId: owner.staffId, phone, spokeToOwner: true }, { onSuccess: setResult, onError: () => (sent.current = false) });
  };

  return (
    <Dialog open onOpenChange={(o) => !o && !locked && onClose()}>
      <DialogContent showCloseButton={!locked} onCloseAutoFocus={returnFocus}>
        <DialogHeader>
          <DialogTitle className="pr-6 wrap-anywhere">{result ? `${owner.name}'s password is reset` : `Reset ${owner.name}'s password?`}</DialogTitle>
          <DialogDescription>{result ? "Read it to them on the call." : "They are signed out everywhere and must use the new temporary password."}</DialogDescription>
        </DialogHeader>
        {result ? (
          <TemporaryPassword
            email={result.owner.email}
            password={result.temporaryPassword}
            lead="They sign in with this temporary password and choose a new one straight away. Their PIN stays the same."
            onDone={onClose}
          />
        ) : (
          <>
            {paused && <p className="text-sm">This clinic is paused. They may not be able to sign in until it is active again.</p>}
            {onFile.isLoading && <Loading compact label="Loading the clinic's phone number" />}
            {onFile.error && !onFile.data && <ErrorState what="the clinic's phone number" onRetry={() => void onFile.refetch()} />}
            {onFile.data && !phone && <p className="text-sm">This clinic has no phone number on file, so its Owner&apos;s password can&apos;t be reset here.</p>}
            {phones.length > 1 && (
              <div className="min-w-0 space-y-1.5">
                <Label htmlFor="branch-called">Branch you called</Label>
                <Select value={phone} onValueChange={setChosen} disabled={reset.isPending}>
                  <SelectTrigger id="branch-called" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className="max-w-[calc(100vw-2rem)]">
                    {phones.map((p) => (
                      <SelectItem key={p.phone} value={p.phone}>
                        {p.branch} · {p.phone}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
            {phone && (
              <label htmlFor="called-owner" className="flex min-h-11 cursor-pointer items-start gap-3 py-1 text-sm">
                <Checkbox id="called-owner" className="mt-0.5" checked={ticked} disabled={reset.isPending} onCheckedChange={(on) => setCalled(on === true ? phone : undefined)} />
                <span className="min-w-0 wrap-anywhere">
                  I called the clinic on <strong className="whitespace-nowrap">{phone}</strong>, the number on file, and spoke to {owner.name}.
                </span>
              </label>
            )}
            {reset.error && <p role="alert" className="text-sm text-danger">{reset.error.message}</p>}
            <DialogFooter>
              <Button type="button" variant="ghost" disabled={reset.isPending} onClick={onClose}>
                Cancel
              </Button>
              {phone && (
                <Button type="button" variant="strong" disabled={!ticked || reset.isPending} onClick={submit}>
                  {reset.isPending ? "Resetting" : "Reset password"}
                </Button>
              )}
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

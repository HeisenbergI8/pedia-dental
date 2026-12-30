"use client";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { DialogFooter } from "@/components/ui/dialog";

/**
 * Decision #21: the only time a temporary password is ever shown: a new login's, with its PIN, or a reset, without one
 * (the PIN is untouched). Used by the Owner's staff logins and by the console's reset of an Owner.
 */
export function TemporaryPassword({ email, password, pin, lead, onDone }: { email?: string; password: string; pin?: string; lead: string; onDone: () => void }) {
  // "I've passed it on" sits where the confirm button was: the second click of a double-click would land on it and
  // close the only showing of the password, so it stays disabled for a moment.
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setReady(true), 800);
    return () => clearTimeout(t);
  }, []);
  return (
    <div className="space-y-4">
      <p className="text-sm">
        {lead}
        <strong> It is shown only once.</strong>
      </p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 rounded-lg bg-selected p-4 text-sm">
        <dt className="text-ink-muted">Email</dt>
        <dd className="break-all">{email}</dd>
        <dt className="text-ink-muted">Temporary password</dt>
        <dd className="font-mono text-base whitespace-nowrap select-all">{password}</dd>
        {pin && (
          <>
            <dt className="text-ink-muted">Switch-user PIN</dt>
            <dd className="font-mono select-all">{pin}</dd>
          </>
        )}
      </dl>
      <DialogFooter>
        <Button
          variant="outline"
          onClick={() =>
            navigator.clipboard.writeText(password).then(
              () => toast.success("Password copied"),
              () => toast.error("Couldn't copy. Select the password and copy it instead."),
            )
          }
        >
          Copy password
        </Button>
        <Button disabled={!ready} onClick={onDone}>
          I&apos;ve passed it on
        </Button>
      </DialogFooter>
    </div>
  );
}

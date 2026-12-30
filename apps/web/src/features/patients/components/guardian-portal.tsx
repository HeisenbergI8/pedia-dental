"use client";
import { useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { CircleCheckIcon, CircleDashedIcon, CircleOffIcon, ClockIcon, KeyRoundIcon, SendIcon } from "lucide-react";
import { maskedNumber, type GuardianView, type PortalAccess, type PortalResetLink } from "@pedia/shared";
import { Loading } from "@/components/brand";
import { QrCode } from "@/components/qr-code";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { usePortalInvite, usePortalOff, usePortalReset } from "@/features/portal/api";
import { formatDate } from "@/lib/format";

/** Icon and words together: the state never rests on colour (decision 17). */
function status(a: PortalAccess): { icon: typeof ClockIcon; text: string } {
  const on = (iso: string | undefined) => (iso ? formatDate(iso) : "");
  if (a.state === "active") return { icon: CircleCheckIcon, text: `Portal: active since ${on(a.activatedAt)}` };
  if (a.state === "off") return { icon: CircleOffIcon, text: `Portal: turned off on ${on(a.turnedOffAt)}` };
  if (a.state === "invited") {
    const expired = !a.inviteExpiresAt || Date.parse(a.inviteExpiresAt) <= Date.now();
    return { icon: ClockIcon, text: expired ? `Portal: invite expired (made ${on(a.invitedAt)})` : `Portal: invited on ${on(a.invitedAt)} · expires ${on(a.inviteExpiresAt)}` };
  }
  return { icon: CircleDashedIcon, text: "Portal: not invited" };
}

/**
 * One guardian's portal access on the child's Overview (B11 decisions 2, 16–18): the status, then Invite, Resend or
 * Turn off. Rendered only for staff with portal.manage.
 */
export function GuardianPortal({ patientId, childName, guardian, access }: { patientId: string; childName: string; guardian: GuardianView; access: PortalAccess }) {
  const invite = usePortalInvite(patientId);
  const off = usePortalOff(patientId);
  const resetLink = usePortalReset(patientId);
  const [reset, setReset] = useState<PortalResetLink>();
  const [confirming, setConfirming] = useState(false);
  const [inviting, setInviting] = useState(false);
  // Read at the click: the status says "invited" as soon as this invite is made, so a first one would look like a resend.
  const [resend, setResend] = useState(false);
  // A second click lands before isPending re-renders the button disabled: one invite per click.
  const sending = useRef(false);
  const inviteButton = useRef<HTMLButtonElement>(null);
  const busy = invite.isPending || off.isPending;
  const { icon: Icon, text } = status(access);
  const startInvite = () => {
    if (sending.current) return;
    sending.current = true;
    setResend(access.state === "invited");
    setInviting(true);
    invite.mutate(guardian.id, {
      onError: (e) => {
        setInviting(false);
        toast.error(e.message);
      },
      onSettled: () => {
        sending.current = false;
      },
    });
  };
  // Never while an invite is on its way: the server makes it either way, and its link must reach staff. The link stays
  // in `invite.data` until the next click, so the QR doesn't vanish while the dialog fades out.
  const closeInvite = () => {
    if (!sending.current) setInviting(false);
  };
  const showReset = () =>
    resetLink.mutate(guardian.id, {
      onSuccess: setReset,
      onError: (e) => toast.error(e.message),
    });
  const turnOff = () =>
    off.mutate(guardian.id, {
      onSuccess: () => {
        setConfirming(false);
        toast.success(`${guardian.fullName}'s portal access is off`);
      },
      onError: (e) => toast.error(e.message),
    });

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-1">
      <p className="flex items-center gap-1.5 text-sm text-ink-muted">
        <Icon className="size-4 shrink-0" aria-hidden />
        {text}
      </p>
      {access.state !== "active" && access.blocked ? (
        <p className="text-sm text-ink-muted">{access.blocked}</p>
      ) : (
        access.state !== "active" && (
          <Button variant="outline" size="sm" className="min-h-11 sm:min-h-0" ref={inviteButton} disabled={busy} onClick={startInvite}>
            <SendIcon aria-hidden /> {invite.isPending ? "Making the link…" : access.state === "invited" ? "Resend invite" : "Invite to portal"}
          </Button>
        )
      )}
      {access.state === "active" && (
        <Button variant="outline" size="sm" className="min-h-11 sm:min-h-0" disabled={resetLink.isPending} onClick={showReset}>
          <KeyRoundIcon aria-hidden /> Reset password
        </Button>
      )}
      {(access.state === "invited" || access.state === "active") && (
        <Button variant="ghost" size="sm" className="min-h-11 sm:min-h-0" disabled={busy} onClick={() => setConfirming(true)}>
          Turn off access
        </Button>
      )}
      <Dialog open={inviting} onOpenChange={(open) => !open && closeInvite()}>
        <DialogContent
          showCloseButton={!invite.isPending}
          // Focus the dialog itself, which stays while the link replaces the loading state. Back to Invite on close.
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            (e.currentTarget as HTMLElement).focus();
          }}
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            inviteButton.current?.focus();
          }}
        >
          {invite.data ? (
            <LinkQr
              title="Scan to join the parent portal"
              qrTitle={`Portal invite for ${guardian.fullName}`}
              link={invite.data.link}
              inputId={`invite-link-${guardian.id}`}
              phone={guardian.phone}
              hint="Send it by Messenger or Viber to this parent only, not by SMS."
              onDone={closeInvite}
            >
              {guardian.fullName} scans this with their phone camera, then sets a password to see {childName}&apos;s records.
              <strong> It is shown only once</strong> and works once{invite.data.inviteExpiresAt && `, until ${formatDate(invite.data.inviteExpiresAt)}`}.
              {resend && " Any earlier link no longer works."}
            </LinkQr>
          ) : (
            <>
              <DialogHeader>
                <DialogTitle className="pr-6 break-words">Invite {guardian.fullName} to the parent portal</DialogTitle>
                <DialogDescription>Making the QR code and link…</DialogDescription>
              </DialogHeader>
              <Loading label="Making the QR code and link" compact />
            </>
          )}
        </DialogContent>
      </Dialog>
      <Dialog open={!!reset} onOpenChange={(open) => !open && setReset(undefined)}>
        <DialogContent>
          {reset && (
            <LinkQr
              title="Scan to choose a new password"
              qrTitle={`Password reset for ${guardian.fullName}`}
              link={reset.link}
              inputId={`reset-link-${guardian.id}`}
              phone={guardian.phone}
              onDone={() => setReset(undefined)}
            >
              {guardian.fullName} scans this with their phone camera and chooses a new password. <strong>It is shown only once</strong> and works
              once, for 30 minutes. Their current password works until then.
            </LinkQr>
          )}
        </DialogContent>
      </Dialog>
      <Dialog open={confirming} onOpenChange={setConfirming}>
        <DialogContent size="confirm">
          <DialogHeader>
            <DialogTitle>Turn off {guardian.fullName}&apos;s portal access?</DialogTitle>
            <DialogDescription>
              {guardian.fullName} will be signed out and won&apos;t see {childName}&apos;s records until you invite them again.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirming(false)}>
              Keep access
            </Button>
            <Button variant="strong" disabled={busy} onClick={turnOff}>
              Turn off access
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/**
 * A one-time portal link (an invite, or a reset at the desk), shown once: the API keeps only its hash. Showing it again
 * means a new link, which stops this one. `hint`: how to send the copied link on.
 */
function LinkQr({ title, qrTitle, link, inputId, phone, hint, onDone, children }: { title: string; qrTitle: string; link: string; inputId: string; phone: string | undefined; hint?: string; onDone: () => void; children: ReactNode }) {
  return (
    <>
      <DialogHeader>
        <DialogTitle className="pr-6 break-words">{title}</DialogTitle>
        <DialogDescription>{children}</DialogDescription>
      </DialogHeader>
      <QrCode value={link} title={qrTitle} />
      <p className="text-center text-sm text-ink-muted">They&apos;ll sign in with {maskedNumber(phone)}.</p>
      <div className="space-y-1">
        <label htmlFor={inputId} className="text-sm text-ink-muted">
          Or send them this link
        </label>
        <Input id={inputId} readOnly value={link} onFocus={(e) => e.currentTarget.select()} className="font-mono" aria-describedby={hint && `${inputId}-hint`} />
        {hint && (
          <p id={`${inputId}-hint`} className="text-sm text-ink-muted">
            {hint}
          </p>
        )}
      </div>
      <DialogFooter>
        <Button
          variant="outline"
          onClick={() =>
            navigator.clipboard.writeText(link).then(
              () => toast.success("Link copied. Send it only to this parent."),
              () => toast.error("Couldn't copy. Select the link above and copy it instead."),
            )
          }
        >
          Copy link
        </Button>
        <Button onClick={onDone}>Done</Button>
      </DialogFooter>
    </>
  );
}

"use client";
import { useRef, useState } from "react";
import dynamic from "next/dynamic";
import { toast } from "sonner";
import { CircleCheckIcon, CircleDashedIcon, CircleOffIcon, ClockIcon, MessageSquareIcon, QrCodeIcon, SendIcon } from "lucide-react";
import { TRIAL_TEXTS_START, maskedNumber, type GuardianView, type InviteDelivery, type PortalAccess, type PortalInvite } from "@pedia/shared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useCan } from "@/features/auth/access";
import { useSubscription } from "@/features/clinic/api";
import { usePortalAction } from "@/features/portal/api";
import { formatDate } from "@/lib/format";

/** Loaded only when a QR invite is shown, so every other Overview (and every dentist's) skips it. */
const QRCodeSVG = dynamic(() => import("qrcode.react").then((m) => m.QRCodeSVG), { ssr: false, loading: () => <div className="size-52" aria-hidden /> });

/** Icon and words together: the state never rests on colour (decision 17). */
function status(a: PortalAccess): { icon: typeof ClockIcon; text: string } {
  const on = (iso: string | undefined) => (iso ? formatDate(iso) : "");
  if (a.state === "active") return { icon: CircleCheckIcon, text: `Portal: active since ${on(a.activatedAt)}` };
  if (a.state === "off") return { icon: CircleOffIcon, text: `Portal: turned off on ${on(a.turnedOffAt)}` };
  if (a.state === "invited") {
    const expired = !a.inviteExpiresAt || Date.parse(a.inviteExpiresAt) <= Date.now();
    return { icon: ClockIcon, text: expired ? `Portal: invite expired (sent ${on(a.invitedAt)})` : `Portal: invited on ${on(a.invitedAt)} · expires ${on(a.inviteExpiresAt)}` };
  }
  return { icon: CircleDashedIcon, text: "Portal: not invited" };
}

/**
 * One guardian's portal access on the child's Overview (B11 decisions 2, 16–18): the status, then Invite, Resend or
 * Turn off. Rendered only for staff with portal.manage.
 */
export function GuardianPortal({ patientId, childName, guardian, access }: { patientId: string; childName: string; guardian: GuardianView; access: PortalAccess }) {
  const act = usePortalAction(patientId);
  // Trial decision 18: no texts until the clinic pays, so the Owner (who can read the bill) sees why before choosing.
  // Other staff get the server's refusal, which points them to the QR code.
  const owner = useCan()("clinic.manage");
  const onTrial = !!useSubscription(owner).data?.trial;
  const [confirming, setConfirming] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [shown, setShown] = useState<PortalInvite>();
  // A second click lands before isPending re-renders the choices disabled: one invite per open dialog at a time.
  const sending = useRef(false);
  const inviteButton = useRef<HTMLButtonElement>(null);
  const { icon: Icon, text } = status(access);
  const send = (delivery: InviteDelivery) => {
    if (sending.current) return;
    sending.current = true;
    act.mutate(
      { guardianId: guardian.id, action: "invite", delivery },
      {
        onSuccess: (result) => {
          if (delivery === "qr" && result.link) return setShown(result);
          setChoosing(false);
          toast.success(`Invite sent to ${maskedNumber(guardian.phone)}`);
        },
        onError: (e) => toast.error(e.message),
        onSettled: () => {
          sending.current = false;
        },
      },
    );
  };
  const openInvite = () => {
    setShown(undefined);
    act.reset();
    setChoosing(true);
  };
  // Never while an invite is on its way: the server makes it either way, and its link (or toast) must reach staff.
  // `shown` stays until the next open, so the QR doesn't swap back to the choices while the dialog fades out.
  const closeInvite = () => {
    if (!sending.current) setChoosing(false);
  };
  const turnOff = () =>
    act.mutate(
      { guardianId: guardian.id, action: "off" },
      {
        onSuccess: () => {
          setConfirming(false);
          toast.success(`${guardian.fullName}'s portal access is off`);
        },
        onError: (e) => toast.error(e.message),
      },
    );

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
          <Button variant="outline" size="sm" className="min-h-11 sm:min-h-0" ref={inviteButton} disabled={act.isPending} onClick={openInvite}>
            <SendIcon aria-hidden /> {access.state === "invited" ? "Resend invite" : "Invite to portal"}
          </Button>
        )
      )}
      {(access.state === "invited" || access.state === "active") && (
        <Button variant="ghost" size="sm" className="min-h-11 sm:min-h-0" disabled={act.isPending} onClick={() => setConfirming(true)}>
          Turn off access
        </Button>
      )}
      <Dialog open={choosing} onOpenChange={(open) => !open && closeInvite()}>
        <DialogContent
          showCloseButton={!act.isPending}
          // Focus the dialog itself, not the first choice: a stray Enter mustn't send a text. Back to Invite on close.
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            (e.currentTarget as HTMLElement).focus();
          }}
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            inviteButton.current?.focus();
          }}
        >
          {shown?.link ? (
            <InviteQr guardian={guardian} childName={childName} invite={shown} link={shown.link} onDone={closeInvite} />
          ) : (
            <>
              <DialogHeader>
                <DialogTitle className="pr-6 break-words">Invite {guardian.fullName} to the parent portal</DialogTitle>
                <DialogDescription>
                  They get a link to set their password and see {childName}&apos;s records. It works once and expires in 3 days.
                  {access.state === "invited" && " Any earlier link stops working."}
                </DialogDescription>
              </DialogHeader>
              <div className="grid gap-3 sm:grid-cols-2">
                <DeliveryChoice
                  icon={MessageSquareIcon}
                  title="Text the link"
                  detail={onTrial ? `Free trial: ${TRIAL_TEXTS_START}` : `Sent to ${maskedNumber(guardian.phone)}. Uses the clinic's texts.`}
                  disabled={act.isPending || onTrial}
                  onClick={() => send("text")}
                />
                <DeliveryChoice
                  icon={QrCodeIcon}
                  title="Show QR code here"
                  detail="They scan it with their phone now, or you copy the link to them. No text is sent."
                  disabled={act.isPending}
                  onClick={() => send("qr")}
                />
              </div>
              <DialogFooter>
                <Button variant="ghost" disabled={act.isPending} onClick={closeInvite}>
                  Cancel
                </Button>
              </DialogFooter>
            </>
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
            <Button variant="strong" disabled={act.isPending} onClick={turnOff}>
              Turn off access
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** One way to hand the invite over: a large target with what it does in words (44 px and up, chairside tablets). */
function DeliveryChoice({ icon: Icon, title, detail, disabled, onClick }: { icon: typeof SendIcon; title: string; detail: string; disabled: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="flex min-h-11 flex-col items-start gap-1 rounded-lg border border-control-border bg-surface p-4 text-left shadow-xs outline-none transition-colors hover:bg-selected focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50"
    >
      <span className="flex items-center gap-2 font-medium">
        <Icon className="size-4 shrink-0" aria-hidden />
        {title}
      </span>
      <span className="text-sm text-ink-muted">{detail}</span>
    </button>
  );
}

/**
 * The QR invite, shown once (the API keeps only the link's hash). The code sits on white in both themes, since phone
 * cameras read dark-on-light. Showing it again means a new invite, which stops this link.
 */
function InviteQr({ guardian, childName, invite, link, onDone }: { guardian: GuardianView; childName: string; invite: PortalInvite; link: string; onDone: () => void }) {
  const until = invite.inviteExpiresAt ? formatDate(invite.inviteExpiresAt) : undefined;
  return (
    <>
      <DialogHeader>
        <DialogTitle className="pr-6 break-words">Scan to join the parent portal</DialogTitle>
        <DialogDescription>
          {guardian.fullName} scans this with their phone camera, then sets a password to see {childName}&apos;s records.
          <strong> It is shown only once</strong> and works once{until && `, until ${until}`}.
        </DialogDescription>
      </DialogHeader>
      <div className="mx-auto rounded-lg bg-paper p-4">
        <QRCodeSVG value={link} size={208} marginSize={2} title={`Portal invite for ${guardian.fullName}`} />
      </div>
      <p className="text-center text-sm text-ink-muted">They&apos;ll sign in with {maskedNumber(guardian.phone)}.</p>
      <div className="space-y-1">
        <label htmlFor={`invite-link-${guardian.id}`} className="text-sm text-ink-muted">
          Or send them this link
        </label>
        <Input id={`invite-link-${guardian.id}`} readOnly value={link} onFocus={(e) => e.currentTarget.select()} className="font-mono" />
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

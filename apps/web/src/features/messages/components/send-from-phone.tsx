"use client";
import { useState } from "react";
import { toast } from "sonner";
import { CopyIcon, SmartphoneIcon } from "lucide-react";
import { clinicPhoneText, type Message } from "@pedia/shared";
import { QrCode } from "@/components/qr-code";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useCan } from "@/features/auth/access";
import { formatPhone } from "@/lib/format";

/**
 * Texts off (2026-12-21): a text that failed because texts are off can still reach the parent from the clinic's own
 * phone. The QR holds a ready text (SMSTO) that the phone's camera opens; Copy text is for Viber or Messenger. Never for
 * an invite or a reset (clinicPhoneText), and only for staff who may see the number.
 */
export function SendFromPhone({ message }: { message: Message }) {
  const [open, setOpen] = useState(false);
  const can = useCan();
  const sms = clinicPhoneText(message);
  if (!sms || !can("patients.contact")) return null;
  const copy = () =>
    navigator.clipboard.writeText(message.body).then(
      () => toast.success(`Text copied. Paste it in Viber or Messenger to ${message.recipientName}.`),
      () => toast.error("Couldn't copy. Select the text and copy it instead."),
    );
  return (
    <div className="flex flex-wrap gap-2 pt-1">
      <Button variant="outline" size="sm" className="min-h-11 sm:min-h-0" onClick={() => setOpen(true)}>
        <SmartphoneIcon aria-hidden /> Send from clinic phone
      </Button>
      <Button variant="outline" size="sm" className="min-h-11 sm:min-h-0" onClick={copy}>
        <CopyIcon aria-hidden /> Copy text
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Send from the clinic&apos;s phone</DialogTitle>
            <DialogDescription>
              Open the camera on the clinic&apos;s phone and point it at this code. It opens a text to {message.recipientName} at{" "}
              <span className="whitespace-nowrap">{formatPhone(message.to)}</span>, ready to send.
            </DialogDescription>
          </DialogHeader>
          <QrCode value={sms} title={`Text to ${message.recipientName}`} />
          <DialogFooter>
            <Button onClick={() => setOpen(false)}>Done</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

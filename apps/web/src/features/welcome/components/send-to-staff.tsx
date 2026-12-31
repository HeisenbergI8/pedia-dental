"use client";
import { Send } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";

/** The phone's own share sheet (Messenger, Viber, text). Without one, or if it refuses, the link is copied instead. */
export function SendToStaff() {
  /** Set only when neither worked: the link stays on the page to press and copy by hand. */
  const [link, setLink] = useState("");
  const send = async () => {
    const url = `${window.location.origin}/welcome`;
    if (navigator.share) {
      try {
        return await navigator.share({ title: "Primolar", text: "Your Primolar video and guide. Tap who you are.", url });
      } catch (e) {
        // They closed the sheet: nothing went wrong, so nothing to say.
        if (e instanceof DOMException && e.name === "AbortError") return;
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      toast.success("Link copied. Paste it in your clinic’s group chat.");
    } catch {
      setLink(url);
    }
  };
  return (
    <>
      <Button onClick={send} className="h-15 w-full rounded-2xl text-lg"><Send aria-hidden className="size-6" />Send to my staff</Button>
      {link && (
        <p role="status" className="text-lg text-ink-muted">
          Press and hold this link to copy it: <strong className="break-all text-ink select-all">{link}</strong>
        </p>
      )}
    </>
  );
}

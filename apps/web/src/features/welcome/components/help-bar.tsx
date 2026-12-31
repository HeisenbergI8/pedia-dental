import { Phone } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatPhone } from "@/lib/format";
import { PRIMOLAR_PHONE } from "@/lib/primolar-contact";

/**
 * Always on screen, so help is never something to look for, except on a phone held sideways, where it would cover the
 * video. Parents are the clinic's to help, not Primolar's. Wraps rather than cuts off when the reader's text is large.
 */
export function HelpBar({ question = "Need help?", forParent = false }: { question?: string; forParent?: boolean }) {
  return (
    <aside aria-label="Help" className="fixed inset-x-0 bottom-0 z-20 border-t border-line-strong bg-surface-raised pb-safe [@media(max-height:500px)]:static">
      <div className="mx-auto flex min-h-19 max-w-6xl flex-wrap items-center gap-2 px-4 py-3 sm:px-5">
        {forParent ? (
          <p className="text-lg text-ink-muted"><strong className="text-ink">Need help?</strong> Call or message your clinic.</p>
        ) : (
          <>
            <p className="grow-[999] text-base leading-snug text-ink-muted">
              {question} <strong className="block text-lg whitespace-nowrap text-ink tabular-nums sm:inline">{formatPhone(PRIMOLAR_PHONE)}</strong>
            </p>
            <div className="flex grow gap-2 *:flex-1 sm:grow-0">
              <Button asChild variant="outline" className="h-13 rounded-xl px-4 text-lg"><a href={`sms:${PRIMOLAR_PHONE}`}>Text</a></Button>
              <Button asChild className="h-13 rounded-xl px-4 text-lg"><a href={`tel:${PRIMOLAR_PHONE}`}><Phone aria-hidden className="size-5" />Call</a></Button>
            </div>
          </>
        )}
      </div>
    </aside>
  );
}

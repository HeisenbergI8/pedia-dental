import Link from "next/link";
import { ArrowRightIcon } from "lucide-react";
import { FOUNDING_PROMO, slotsOfTotalText } from "@pedia/shared";
import { Button } from "@/components/ui/button";
import type { FoundingPromoNote } from "@/features/plans/plans-content";

const MAX_DOTS = 20; // past this a row of dots stops reading as a count; the text says the number either way

/** The slots as dots, filled = left. Decoration under the text, so hidden from screen readers; scaled past MAX_DOTS. */
function SlotDots({ left, total }: { left: number; total: number }) {
  const dots = Math.min(total, MAX_DOTS);
  const filled = total <= MAX_DOTS ? left : Math.max(1, Math.round((left / total) * MAX_DOTS));
  return (
    <div aria-hidden className="flex flex-wrap gap-2">
      {Array.from({ length: dots }, (_, i) => (
        <span key={i} className={`size-3 rounded-full ${i < filled ? "bg-on-deep sm:bg-brand" : "bg-on-deep/30 sm:bg-line-strong"}`} />
      ))}
    </div>
  );
}

/**
 * Founding Clinic Promo (decision 8), shown only while slots are left (John's approved v4). From 640px a split banner:
 * the offer on a solid brand panel, the count on white beside it. On a phone, one brand card: the offer, a hairline,
 * then the count in white. Three levels inside: the headline and the count, then the terms and "of N founding slots
 * left", then the label. The headline is one display step below the page H1, so the promo leads by its colour and
 * place, not by size. In dark mode the panel turns brand-deep, where the on-deep text keeps its contrast.
 * `compact` is Get started's step: no terms and no button, under the step's own h2.
 */
export function FoundingPromoNotice({ note, compact = false }: { note: FoundingPromoNote; compact?: boolean }) {
  const total = Math.max(note.slotsTotal, note.slotsLeft); // the API keeps left ≤ total; never draw fewer dots than left
  const [count, ...rest] = slotsOfTotalText(note.slotsLeft, total).split(" ");
  const Heading = compact ? "h3" : "h2";
  return (
    <section
      aria-labelledby="founding-promo"
      className={`grid overflow-hidden rounded-2xl bg-brand text-on-deep shadow-banner sm:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)] dark:bg-brand-deep ${
        compact ? "" : "motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-2 motion-safe:duration-500"
      }`}
    >
      <div className={`text-left ${compact ? "px-5 pt-5 sm:py-5" : "px-6 pt-6 sm:px-10 sm:py-8"}`}>
        <p className="flex items-center gap-3 text-xs font-bold tracking-label text-on-deep-label uppercase after:h-px after:max-w-56 after:flex-1 after:bg-on-deep-label/55 after:content-['']">
          {FOUNDING_PROMO}
        </p>
        <Heading
          id="founding-promo"
          className={`font-title font-semibold tracking-tight text-balance ${compact ? "mt-2 text-xl" : "mt-3 text-display-3 sm:text-display-2"}`}
        >
          {note.offer}.
        </Heading>
        {!compact && <p className="mt-3 max-w-lg text-on-deep-muted">{note.terms}</p>}
      </div>
      <div aria-hidden className={`h-px bg-on-deep-label/55 sm:hidden ${compact ? "mx-5 mt-4" : "mx-6 mt-5"}`} />
      <div
        className={`flex flex-col justify-center gap-4 text-left sm:rounded-r-2xl sm:border sm:border-l-0 sm:border-brand-ring sm:bg-surface ${
          compact ? "px-5 pt-4 pb-5 sm:p-5" : "px-6 pt-5 pb-6 sm:px-8 sm:py-7"
        }`}
      >
        <p className="flex flex-wrap items-baseline gap-2 font-semibold sm:text-ink">
          <span className={`font-title leading-none sm:text-brand ${compact ? "text-display-3" : "text-display-2 sm:text-display-1"}`}>{count}</span>{" "}
          <span>{rest.join(" ")}</span>
        </p>
        <SlotDots left={note.slotsLeft} total={total} />
        {!compact && (
          <Button
            asChild
            size="lg"
            className="w-full max-sm:bg-on-deep max-sm:text-brand max-sm:shadow-none max-sm:hover:bg-on-deep/90 dark:max-sm:text-brand-deep"
          >
            <Link href="/get-started">
              Get started <ArrowRightIcon aria-hidden />
            </Link>
          </Button>
        )}
      </div>
    </section>
  );
}

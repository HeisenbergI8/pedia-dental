import type { ReactNode } from "react";
import { FOUNDING_PROMO, slotsLeftText } from "@pedia/shared";
import type { FoundingPromoNote } from "@/features/plans/plans-content";

/**
 * Two half-circles cut where the white part meets the stub, as on a ticket: left and right on a phone (the stub sits
 * below), top and bottom beside it. Page-ground coloured, so only on the Plans page, which sits on ground.
 */
const NOTCHES =
  "before:absolute before:-top-3 before:-left-3 before:size-6 before:rounded-full before:border before:border-brand-ring before:bg-ground before:content-[''] " +
  "after:absolute after:-top-3 after:-right-3 after:size-6 after:rounded-full after:border after:border-brand-ring after:bg-ground after:content-[''] sm:after:top-auto sm:after:right-auto sm:after:-bottom-3 sm:after:-left-3";

/**
 * Founding Clinic Promo (decision 8), shown only while slots are left: a ticket. The white part leads with the money,
 * the stub is one solid block of the brand colour with the count at display size, so the eye lands there first. The
 * Plans page passes `action` and shows the terms; Get started shows the short form above the plan choice. The count
 * reads "3 slots left" as one phrase; colour carries nothing on its own.
 */
export function FoundingPromoNotice({ note, compact = false, action }: { note: FoundingPromoNote; compact?: boolean; action?: ReactNode }) {
  const [count, ...words] = slotsLeftText(note.slotsLeft).split(" ");
  const Heading = compact ? "h3" : "h2"; // inside Get started's step, under its own h2
  return (
    <section
      aria-labelledby="founding-promo"
      className={`grid overflow-hidden rounded-2xl border border-brand-ring bg-surface text-left sm:grid-cols-[minmax(0,1fr)_auto] ${
        compact ? "" : "motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-2 motion-safe:duration-500"
      }`}
    >
      <div className={`space-y-2 self-center ${compact ? "p-4 sm:p-5" : "p-6 sm:p-8"}`}>
        <p className="text-sm font-semibold text-brand">{FOUNDING_PROMO}</p>
        <Heading id="founding-promo" className={`font-title font-semibold tracking-tight text-balance ${compact ? "text-xl" : "text-3xl sm:text-4xl"}`}>
          {note.offer}.
        </Heading>
        {!compact && <p className="max-w-prose text-ink-muted">{note.terms}</p>}
      </div>
      <div
        className={`relative flex items-center justify-between gap-4 bg-brand text-brand-ink sm:flex-col sm:items-start sm:justify-center ${
          compact ? "px-4 py-3 sm:min-w-36 sm:px-6" : `px-6 py-5 sm:min-w-60 sm:p-8 ${NOTCHES}`
        }`}
      >
        <p className="flex items-baseline gap-3 sm:flex-col sm:gap-1">
          <span className={`font-title leading-[0.8] font-semibold tabular-nums ${compact ? "text-5xl" : "text-7xl sm:text-9xl"}`}>{count}</span>{" "}
          <span className="text-base font-semibold">{words.join(" ")}</span>
        </p>
        {action}
      </div>
    </section>
  );
}

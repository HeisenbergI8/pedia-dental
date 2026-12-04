import type { ReactNode } from "react";
import { FOUNDING_PROMO, FOUNDING_PROMO_OFFER, slotsLeftText } from "@pedia/shared";

/**
 * Founding Clinic Promo (decision 8), shown only while slots are left: the offer as a sentence, with the count on a stub
 * cut off by a hairline, like a ticket you keep. The Plans page passes `terms` and `action`; Get started shows the
 * short form above the plan choice. The count reads "3 slots left" as one phrase; colour carries nothing on its own.
 */
/**
 * Two half-circles cut from the card where the line meets its edge, as on a ticket: left and right on a phone
 * (the line runs across), top and bottom beside it. Page-ground coloured, so only on the Plans page, which sits on ground.
 */
const NOTCHES =
  "relative before:absolute before:-top-3 before:-left-3 before:size-6 before:rounded-full before:border before:border-brand-ring before:bg-ground before:content-[''] " +
  "after:absolute after:-top-3 after:-right-3 after:size-6 after:rounded-full after:border after:border-brand-ring after:bg-ground after:content-[''] sm:after:top-auto sm:after:right-auto sm:after:-bottom-3 sm:after:-left-3";

export function FoundingPromoNotice({ slotsLeft, terms, action }: { slotsLeft: number; terms?: string; action?: ReactNode }) {
  const [count, ...words] = slotsLeftText(slotsLeft).split(" ");
  const Heading = terms ? "h2" : "h3"; // inside Get started's step, under its own h2
  return (
    <section
      aria-labelledby="founding-promo"
      className="grid overflow-hidden rounded-2xl border border-brand-ring bg-surface sm:grid-cols-[minmax(0,1fr)_auto]"
    >
      <div className={`space-y-2 ${terms ? "p-6 sm:p-8" : "p-4 sm:p-5"}`}>
        <p className="text-sm font-semibold text-brand">{FOUNDING_PROMO}</p>
        <Heading id="founding-promo" className={`font-title font-semibold text-balance ${terms ? "text-2xl sm:text-3xl" : "text-lg"}`}>
          {FOUNDING_PROMO_OFFER}.
        </Heading>
        {terms && <p className="max-w-prose text-ink-muted">{terms}</p>}
      </div>
      <div
        className={`flex items-center justify-between gap-4 border-t border-brand-ring sm:flex-col sm:items-start sm:justify-center sm:border-t-0 sm:border-l ${
          terms ? `p-6 sm:min-w-52 sm:p-8 ${NOTCHES}` : "px-4 py-3 sm:min-w-32 sm:p-5"
        }`}
      >
        <p className="flex items-baseline gap-2 sm:flex-col sm:gap-1">
          <span className={`font-title leading-none font-semibold text-ink tabular-nums ${terms ? "text-5xl sm:text-6xl" : "text-3xl"}`}>{count}</span>{" "}
          <span className="text-sm font-medium text-ink-muted">{words.join(" ")}</span>
        </p>
        {action}
      </div>
    </section>
  );
}

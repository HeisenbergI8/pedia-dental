import { ChevronDown, ChevronLeft, Download } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { formatPhone } from "@/lib/format";
import { PRIMOLAR_PHONE } from "@/lib/primolar-contact";
import { guideUrl, type Person } from "../content";
import { Face } from "./face";
import { HelpBar } from "./help-bar";
import { LessonVideo } from "./lesson-video";
import { SendToStaff } from "./send-to-staff";

const BIG = "h-15 w-full rounded-2xl text-lg";

/** One person's page, top to bottom: watch, keep the guide, go in. Numbered because the order matters the first time. */
export function PersonScreen({ person }: { person: Person }) {
  const isOwner = person.id === "owner";
  const isParent = person.id === "parent";
  return (
    <div className="min-h-screen bg-surface pb-28">
      <header className={person.tone}>
        <div className="mx-auto flex h-23 max-w-6xl items-center gap-2 overflow-hidden pr-5 pl-2.5">
          <Face id={person.id} className="-mb-2 size-24 shrink-0 self-end" />
          <div>
            <h1 className="text-display-3 font-bold">{person.name}</h1>
            <p className="text-base">Do these {isOwner ? 4 : 3} steps</p>
          </div>
        </div>
      </header>
      <main id="main" className="mx-auto grid max-w-6xl gap-9 px-5 pt-1.5 [&_:is(a,button,summary)]:scroll-mb-28 lg:grid-cols-[1.3fr_1fr] lg:gap-x-14">
        <Link href="/welcome" className="-mb-7 flex min-h-12 items-center gap-1 justify-self-start text-lg font-semibold text-brand underline underline-offset-4 lg:col-span-2">
          <ChevronLeft aria-hidden className="size-6" />Not you? Go back
        </Link>
        <Step n={1} title="Watch the video"><LessonVideo person={person} /></Step>
        <div className="grid content-start gap-9">
          <Step n={2} title="Keep the guide">
            <p className="text-lg text-ink-muted">Every step, with pictures. {person.guidePages} pages to read on your phone or print.</p>
            <Button asChild className={BIG}><a href={guideUrl(person.id)} download={`Primolar guide - ${person.name}.pdf`}><Download aria-hidden className="size-6" />Download the guide</a></Button>
          </Step>
          <Step n={3} title="Open Primolar">
            <p className="text-lg text-ink-muted">{person.signIn}</p>
            <Button asChild className={BIG}><Link href="/login">Open Primolar</Link></Button>
          </Step>
          {isOwner && (
            <Step n={4} title="Send this to your staff">
              <p className="text-lg text-ink-muted">Use Messenger or Viber. Each person taps who they are.</p>
              <SendToStaff />
            </Step>
          )}
          <section>
            <h2 className="mb-2 text-2xl font-bold">Questions</h2>
            <Question title="I forgot my password">
              {isOwner && <p>Call or text Primolar at <strong className="whitespace-nowrap text-ink">{formatPhone(PRIMOLAR_PHONE)}</strong>. We will call you back on the number we have on file.</p>}
              {isParent && <><p>We can text you a code to make a new one. No text? Ask your clinic’s front desk for a reset QR code.</p><Button asChild variant="outline" className={BIG}><Link href="/forgot-password">Get a code by text</Link></Button></>}
              {!isOwner && !isParent && <p>Ask your clinic’s Owner. The Owner can give you a new password.</p>}
            </Question>
            <Question title="How do I put Primolar on my phone screen?">
              <p><strong className="text-ink">iPhone:</strong> open Primolar in Safari. Tap Share, then Add to Home Screen.</p>
              <p><strong className="text-ink">Android:</strong> open Primolar in Chrome. Tap the three dots, then Add to Home screen.</p>
            </Question>
            {isOwner && <Question title="Can Primolar set up my clinic for me?"><p>Yes. Call or text us and we will explain how it works.</p></Question>}
          </section>
        </div>
      </main>
      <HelpBar forParent={isParent} />
    </div>
  );
}

function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <section className="space-y-3.5">
      <h2 className="flex items-center gap-3 text-2xl font-bold">
        <span className="grid size-10 shrink-0 place-items-center rounded-full bg-brand-deep text-xl text-on-deep">{n}</span>
        {title}
      </h2>
      {children}
    </section>
  );
}

function Question({ title, children }: { title: string; children: ReactNode }) {
  return (
    <details className="group border-t border-line-strong last:border-b">
      <summary className="flex min-h-16 cursor-pointer list-none items-center justify-between gap-3 py-2 text-lg leading-snug font-semibold [&::-webkit-details-marker]:hidden">
        {title}
        <ChevronDown aria-hidden className="size-6 shrink-0 text-brand group-open:rotate-180" />
      </summary>
      <div className="space-y-3 pb-5 text-lg text-ink-muted">{children}</div>
    </details>
  );
}

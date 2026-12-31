import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { PrimolarLogo } from "@/components/brand";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { PEOPLE } from "../content";
import { Face } from "./face";
import { HelpBar } from "./help-bar";

/** One question, five big answers. Opened from a chat, on a phone, by someone who may never have used an app like this. */
export function WelcomeScreen() {
  return (
    <div className="min-h-screen bg-surface pb-28">
      <main id="main" className="mx-auto max-w-6xl space-y-4 px-5 pt-5 lg:space-y-6 lg:pt-8">
        <PrimolarLogo className="w-34" />
        <header>
          <p className="text-lg text-ink-muted lg:text-xl">Welcome to Primolar</p>
          <h1 className="text-display-2 font-bold lg:text-display-1">Who are you? Tap one.</h1>
        </header>
        <ul className="grid gap-2.5 lg:grid-cols-5 lg:gap-3.5">
          {PEOPLE.map((person) => (
            <li key={person.id}>
              <Link
                href={`/welcome/${person.id}`}
                className={cn(
                  "flex min-h-22 items-center gap-3 overflow-hidden rounded-2xl pr-3.5 pl-2 outline-none hover:brightness-95 focus-visible:ring-4 focus-visible:ring-ring lg:h-96 lg:flex-col lg:items-stretch lg:gap-0 lg:px-4 lg:pt-5",
                  person.tone,
                )}
              >
                <Face id={person.id} className="-mb-2 size-22 shrink-0 self-end lg:order-last lg:mt-auto lg:h-auto lg:w-full" />
                <span className="flex-1 lg:flex-none">
                  <span className="block font-title text-2xl leading-tight font-bold">{person.name}</span>
                  <span className="mt-0.5 block text-base leading-snug lg:text-lg">{person.line}</span>
                </span>
                <ChevronRight aria-hidden className="size-6 shrink-0 lg:hidden" />
              </Link>
            </li>
          ))}
        </ul>
        <div className="grid gap-2.5 border-t border-line pt-4 lg:flex lg:items-center lg:gap-5 lg:border-0 lg:pt-0">
          <p className="text-lg font-semibold">Already know how to use it?</p>
          <Button asChild variant="outline" className="h-15 rounded-2xl px-8 text-lg"><Link href="/login">Open Primolar</Link></Button>
        </div>
      </main>
      <HelpBar question="Clinic staff help" />
    </div>
  );
}

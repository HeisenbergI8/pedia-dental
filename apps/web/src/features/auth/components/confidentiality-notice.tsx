import { FileTextIcon, KeyRoundIcon, MessageSquareWarningIcon, type LucideIcon } from "lucide-react";
import { CONFIDENTIALITY_NOTICE, type AcknowledgementPrompt } from "@pedia/shared";
import { Button } from "@/components/ui/button";

/** The notice's second sentence, one rule a line. Same words in the same order, less the joining "and": the test holds them to the stored text. */
export const RULES: { icon: LucideIcon; text: string }[] = [
  { icon: FileTextIcon, text: "Open only the records you need for your work." },
  { icon: KeyRoundIcon, text: "Never share your login." },
  { icon: MessageSquareWarningIcon, text: "Tell the clinic's Owner if you think a record was seen by someone who shouldn't have." },
];

type Props = { prompt: AcknowledgementPrompt; pending: boolean; error?: string; onAcknowledge: () => void; onSignOut: () => void };

/**
 * Privacy #21: what every staff login reads once per version, in two halves like the sign-in page. The words are the
 * server's. The rules stand in for its second paragraph only while that paragraph is the one they were split from; any
 * other wording shows as it is written.
 */
export function ConfidentialityNotice({ prompt, pending, error, onAcknowledge, onSignOut }: Props) {
  const [lead, ...rest] = prompt.paragraphs;
  const asRules = rest.length === 1 && rest[0] === CONFIDENTIALITY_NOTICE.more;
  const version = `Version ${prompt.version}`;

  return (
    <main className="flex min-h-dvh flex-col bg-ground lg:grid lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
      <header className="relative flex flex-col gap-6 overflow-hidden bg-brand-deep px-5 pt-6 pb-8 text-on-deep sm:px-8 lg:justify-between lg:gap-12 lg:p-14">
        <Keyhole />
        <p className="relative flex items-center gap-3 font-semibold lg:text-lg">
          <span aria-hidden className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-on-deep font-title text-xl text-brand-deep lg:size-12 lg:text-2xl">
            {prompt.clinicName.charAt(0)}
          </span>
          <span className="min-w-0 wrap-anywhere">{prompt.clinicName}</span>
        </p>
        <div className="relative max-w-md space-y-3 lg:space-y-5">
          <h1 className="text-display-2 font-semibold text-balance wrap-anywhere lg:text-5xl lg:leading-[1.08]">{prompt.title}</h1>
          <p className="leading-relaxed text-balance text-on-deep-muted lg:text-xl">{lead}</p>
        </div>
        <p className="relative hidden text-sm text-on-deep-muted lg:block">{version}</p>
      </header>

      <div className="flex flex-1 flex-col px-5 pt-3 pb-5 sm:px-8 lg:justify-center lg:px-24 lg:py-14">
        <div className="flex w-full max-w-xl flex-1 flex-col justify-between gap-6 sm:flex-none">
          <div className="lg:space-y-6">
            <h2 className="sr-only lg:not-sr-only lg:text-3xl lg:font-semibold">Before you open the app</h2>
            {asRules ? (
              <ul className="divide-y divide-line-strong">
                {RULES.map(({ icon: Icon, text }) => (
                  <li key={text} className="flex items-start gap-4 py-4 lg:py-6">
                    <span className="flex size-11 shrink-0 items-center justify-center rounded-lg bg-brand-subtle text-brand">
                      <Icon className="size-5" aria-hidden />
                    </span>
                    <span className="min-w-0 pt-2.5 leading-snug font-medium lg:pt-2 lg:text-xl lg:leading-snug">{text}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <div className="space-y-4 py-4 leading-relaxed wrap-anywhere lg:text-lg">
                {rest.map((t) => (
                  <p key={t}>{t}</p>
                ))}
              </div>
            )}
          </div>
          <div className="space-y-3">
            {error && <p role="alert" className="text-sm text-danger">{error}</p>}
            <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:gap-4">
              <Button size="lg" className="text-base" disabled={pending} onClick={onAcknowledge}>
                {pending ? "Saving" : "I understand"}
              </Button>
              <Button size="lg" variant="link" className="px-2 text-base" onClick={onSignOut}>
                Sign out
              </Button>
            </div>
            <p className="text-center text-sm text-ink-muted sm:text-left lg:hidden">{version}</p>
          </div>
        </div>
      </div>
    </main>
  );
}

/** A keyhole on the brand panel. Decoration: one flat shape, a step lighter than the panel in either theme. */
function Keyhole() {
  return (
    <svg aria-hidden viewBox="0 0 200 300" className="absolute top-6 -right-6 w-44 fill-brand/40 lg:top-auto lg:-right-16 lg:-bottom-32 lg:w-md dark:fill-on-deep/10">
      <path d="M100 0a88 88 0 0 1 44 164l36 136H20L56 164A88 88 0 0 1 100 0Z" />
    </svg>
  );
}

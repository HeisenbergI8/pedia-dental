"use client";
import { Play } from "lucide-react";
import { useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { lengthInWords, lessonAt, videoUrl, type Person } from "../content";
import { Face } from "./face";

/** One big Watch button, then the phone's own player. Nothing downloads until someone taps (many are on prepaid data). */
export function LessonVideo({ person }: { person: Person }) {
  const video = useRef<HTMLVideoElement>(null);
  /** Where to start once the file has loaded; after a lost signal, where they had got to. */
  const startAt = useRef(0);
  const [started, setStarted] = useState(false);
  const [failed, setFailed] = useState(false);
  const [current, setCurrent] = useState(-1);

  const watchFrom = (seconds: number) => {
    const el = video.current;
    if (!el) return;
    startAt.current = seconds;
    setStarted(true);
    setFailed(false);
    // A video that failed once stays dead until it is loaded again: play() alone does nothing.
    if (el.error) el.load();
    else if (el.readyState >= HTMLMediaElement.HAVE_METADATA) el.currentTime = seconds;
    // Inside the tap, or the phone refuses to play with sound. A refusal leaves the player's own play button.
    el.play().catch(() => undefined);
    el.scrollIntoView({ block: "center", behavior: "smooth" });
  };

  return (
    <div className="space-y-4">
      <div className="relative -mx-5 aspect-video overflow-hidden bg-photo-backdrop sm:mx-0 sm:rounded-2xl">
        {/* The words are written on the picture for the whole video, so there is no separate caption track. */}
        <video
          ref={video}
          src={videoUrl(person.id)}
          preload="none"
          playsInline
          controls={started}
          aria-label={`${person.name} video`}
          className="size-full"
          onLoadedMetadata={(e) => { if (startAt.current > 0) e.currentTarget.currentTime = startAt.current; }}
          onTimeUpdate={(e) => setCurrent(lessonAt(person.lessons, e.currentTarget.currentTime))}
          onEnded={() => { setStarted(false); setCurrent(-1); }}
          onError={(e) => {
            startAt.current = e.currentTarget.currentTime || startAt.current;
            setStarted(false);
            setFailed(true);
            setCurrent(-1);
          }}
        />
        {!started && (
          <button type="button" onClick={() => watchFrom(failed ? startAt.current : 0)} className={cn("group absolute inset-0 w-full overflow-hidden outline-none", person.tone)}>
            <Face id={person.id} className="absolute bottom-14 left-1/2 h-3/4 w-auto -translate-x-1/2" />
            <span className="absolute inset-x-4 bottom-4 mx-auto flex min-h-16 max-w-sm items-center justify-center gap-3 rounded-2xl bg-brand text-xl font-bold text-brand-ink ring-4 ring-surface group-hover:bg-brand-deep group-hover:text-on-deep group-focus-visible:ring-ink">
              <Play aria-hidden className="size-6 fill-current" />
              {failed ? "Try again" : <>Watch <span className="text-base font-medium">{lengthInWords(person.seconds)}</span></>}
            </span>
          </button>
        )}
      </div>
      {failed && <p role="alert" className="text-lg font-semibold text-danger">The video did not load. Check your internet, then tap Try again.</p>}
      <p className="text-lg text-ink-muted">Or tap a part to start there:</p>
      <ol className="divide-y divide-line overflow-hidden rounded-2xl border border-line-strong">
        {person.lessons.map((lesson, i) => (
          <li key={lesson.title}>
            <button
              type="button"
              onClick={() => watchFrom(lesson.at)}
              aria-current={i === current ? "true" : undefined}
              className="flex min-h-15 w-full items-center gap-3.5 px-4 py-2 text-left text-lg leading-snug font-semibold outline-none hover:bg-selected focus-visible:bg-selected focus-visible:ring-3 focus-visible:ring-ring focus-visible:ring-inset aria-[current]:bg-selected"
            >
              <Play aria-hidden className="size-5 shrink-0 fill-current text-brand" />
              <span className="flex-1">{lesson.title}</span>
              {i === current && <span className="text-base font-medium text-ink-muted">Playing</span>}
            </button>
          </li>
        ))}
      </ol>
      {person.note && <p className="text-lg text-ink-muted">{person.note}</p>}
    </div>
  );
}

import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PEOPLE, faceUrl, guideUrl, lengthInWords, lessonAt, personById, videoUrl } from "./content";

const file = (url: string) => join(__dirname, "../../../public", url);
const MB = 1024 * 1024;

describe("the welcome page's content", () => {
  it.each(PEOPLE.map((p) => [p.id, p] as const))("%s has a face, a video and a guide, small enough for phone data", (id) => {
    for (const url of [faceUrl(id), videoUrl(id), guideUrl(id)]) expect(existsSync(file(url)), url).toBe(true);
    expect(statSync(file(videoUrl(id))).size).toBeLessThan(8 * MB);
    expect(statSync(file(guideUrl(id))).size).toBeLessThan(5 * MB);
  });

  it.each(PEOPLE.map((p) => [p.id, p] as const))("%s's lessons run in order, inside the video", (_, person) => {
    const times = person.lessons.map((l) => l.at);
    expect(times).toEqual([...times].sort((a, b) => a - b));
    expect(times.at(-1)).toBeLessThan(person.seconds);
  });

  it("names the lesson that is playing", () => {
    const { lessons } = personById("owner")!;
    expect(lessonAt(lessons, 0)).toBe(-1);
    expect(lessonAt(lessons, lessons[1]!.at)).toBe(1);
    expect(lessonAt(lessons, 500)).toBe(lessons.length - 1);
  });

  it("says a length in words", () => expect(lengthInWords(105)).toBe("1 min 45 sec"));
  it("knows nobody else", () => expect(personById("operator")).toBeUndefined());
});

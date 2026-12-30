import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CONFIDENTIALITY_NOTICE, type AcknowledgementPrompt } from "@pedia/shared";
import { ConfidentialityNotice, RULES } from "./confidentiality-notice";

const prompt: AcknowledgementPrompt = {
  kind: "confidentiality",
  version: CONFIDENTIALITY_NOTICE.version,
  clinicName: "Bulilit Smiles",
  title: "Patient records are confidential",
  paragraphs: [CONFIDENTIALITY_NOTICE.text, CONFIDENTIALITY_NOTICE.more],
};
const show = (over: Partial<AcknowledgementPrompt> = {}, state: { pending?: boolean; error?: string } = {}) =>
  renderToStaticMarkup(h(ConfidentialityNotice, { prompt: { ...prompt, ...over }, pending: false, onAcknowledge: () => {}, onSignOut: () => {}, ...state }))
    .replaceAll("&#x27;", "'");
/** The words alone: no case, commas or full stops. */
const words = (s: string) => s.toLowerCase().replace(/[.,]/g, "").split(/\s+/);

describe("the staff confidentiality notice (privacy #21)", () => {
  it("splits the stored sentence into rules keeping every word but the joining 'and'", () => {
    const [first, second, third] = RULES.map((r) => r.text);
    expect(words(`${first} ${second} and ${third}`)).toEqual(words(CONFIDENTIALITY_NOTICE.more));
  });

  it("shows the title, the first sentence as written, every rule, the clinic and the version", () => {
    const out = show();
    for (const text of [prompt.title, CONFIDENTIALITY_NOTICE.text, ...RULES.map((r) => r.text), prompt.clinicName, "Version 1", "I understand", "Sign out"]) {
      expect(out).toContain(text);
    }
  });

  it.each([
    ["a reworded sentence", ["Records are private.", "A reworded sentence."]],
    ["a paragraph added after today's", [CONFIDENTIALITY_NOTICE.text, CONFIDENTIALITY_NOTICE.more, "One more paragraph."]],
    ["all new wording", ["Records are private.", "A new rule.", "Another new rule."]],
  ])("shows %s exactly as the server sent it, never the old rules", (_, paragraphs) => {
    const out = show({ version: 2, title: "A new title", paragraphs });
    expect(out).toMatch(/<h1[^>]*>A new title</);
    for (const text of [...paragraphs, "Version 2"]) expect(out).toContain(`>${text}<`);
    for (const { text } of RULES) expect(out).not.toContain(`>${text}<`);
  });

  it("holds the button while it saves, and says why when it couldn't", () => {
    expect(show({}, { pending: true })).toMatch(/<button[^>]*disabled=""[^>]*>Saving</);
    expect(show({}, { error: "The notice has changed" })).toMatch(/role="alert"[^>]*>The notice has changed</);
  });

  it("wraps a clinic name with no spaces", () => expect(show({ clinicName: "Maximilian".repeat(6) })).toMatch(/wrap-anywhere[^>]*>(Maximilian){6}</));
});

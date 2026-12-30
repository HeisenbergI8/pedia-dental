import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AcknowledgementPrompt } from "@pedia/shared";
import { AcknowledgeScreen } from "./acknowledge-screen";

let prompt: AcknowledgementPrompt;
vi.mock("../access", () => ({ useSession: () => ({ user: { mustAcknowledge: prompt.kind } }) }));
vi.mock("../api", () => ({
  useAcknowledgementPrompt: () => ({ data: prompt }),
  useAcknowledge: () => ({ mutate: () => {}, isPending: false, error: null }),
  useSignOut: () => () => {},
}));
const show = (kind: AcknowledgementPrompt["kind"]) => {
  prompt = { ...prompt, kind };
  return renderToStaticMarkup(h(AcknowledgeScreen)).replaceAll("&#x27;", "'");
};

describe("which page each login reads first (privacy #9, #20, #21)", () => {
  beforeEach(() => {
    prompt = { kind: "notice", version: 1, clinicName: "Bulilit Smiles", title: "A title", paragraphs: ["First.", "Second."] };
  });

  it("staff read the notice in two halves", () => {
    const out = show("confidentiality");
    expect(out).toContain("Before you open the app");
    expect(out).toContain(">I understand<");
  });

  it.each([["notice", "I've read this"], ["terms", "Accept and continue"]] as const)("the %s page keeps its card", (kind, action) => {
    const out = show(kind);
    expect(out).toContain("<article");
    expect(out).toContain(`>${action}<`);
    expect(out).not.toContain("Before you open the app");
  });
});

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Session } from "@pedia/shared";
import { draftKey, readDraft, writeDraft } from "@/lib/form-draft";
import { useSessionStore } from "./session-store";

// The node test environment has no browser storage or cookies: Map-backed stand-ins with the methods the store uses.
function memoryStorage() {
  const m = new Map<string, string>();
  return {
    get length() {
      return m.size;
    },
    key: (i: number) => [...m.keys()][i] ?? null,
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  };
}

beforeEach(() => {
  vi.stubGlobal("sessionStorage", memoryStorage());
  vi.stubGlobal("document", { cookie: "" });
});
afterEach(() => vi.unstubAllGlobals());

const user = { id: "staff_reyes", name: "Dr. Ana Reyes", role: "dentist", roles: ["dentist"], staffId: "staff_reyes", email: "dentist@gmail.com" } as unknown as Session["user"];
const key = draftKey("clinical-note", user.id);

it("renews the same login on a new token after a password change and keeps the drafts on the page underneath", () => {
  useSessionStore.getState().signIn({ token: "old-token", user });
  useSessionStore.getState().setActiveChild("pt_1");
  writeDraft(key, { body: "Half-written note" });

  useSessionStore.getState().renewSession({ token: "new-token", user });

  expect(useSessionStore.getState()).toMatchObject({ session: { token: "new-token", user: { id: user.id } }, activeChildId: "pt_1" });
  expect(readDraft(key)).toMatchObject({ values: { body: "Half-written note" } });
});

it("still clears drafts when someone signs in, so the next person never sees the last one's typing", () => {
  writeDraft(key, { body: "Half-written note" });
  useSessionStore.getState().signIn({ token: "another-token", user });
  expect(readDraft(key)).toBeUndefined();
});

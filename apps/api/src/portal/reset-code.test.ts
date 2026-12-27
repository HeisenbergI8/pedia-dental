import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { loadScriptEnv } from "../config/env";
import { codeHash, codeKey, newCode, sameHash } from "./reset-code";

describe("a texted reset's code", () => {
  it("is always 6 digits, leading zeros kept", () => {
    const codes = Array.from({ length: 2000 }, newCode);
    for (const code of codes) expect(code).toMatch(/^\d{6}$/);
    expect(codes.some((c) => c.startsWith("0"))).toBe(true); // about 200 of them
  });

  it("is stored keyed by the server's secret and its own link, never as a plain hash", () => {
    const hash = codeHash("EXAMPLE-key", "link_1", "482913");
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).not.toBe(createHash("sha256").update("482913").digest("hex"));
    expect(hash).not.toBe(codeHash("EXAMPLE-key", "link_2", "482913"));
    expect(hash).not.toBe(codeHash("EXAMPLE-key-2", "link_1", "482913"));
    expect([sameHash(hash, codeHash("EXAMPLE-key", "link_1", "482913")), sameHash(hash, codeHash("EXAMPLE-key", "link_1", "482914")), sameHash(hash, "")]).toEqual([true, false, false]);
  });

  it("needs the real secret: none outside local, and never the scripts' placeholder", () => {
    expect(codeKey({ APP_ENV: "local", ORIGIN_SECRET: undefined })).toBe("local");
    expect(codeKey({ APP_ENV: "production", ORIGIN_SECRET: "o".repeat(64) })).toBe("o".repeat(64));
    expect(() => codeKey({ APP_ENV: "production", ORIGIN_SECRET: undefined })).toThrow(/real ORIGIN_SECRET/);
    const task = { DATABASE_URL: "mysql://u:p@h/db", APP_ENV: "production", NODE_ENV: "production" };
    expect(() => codeKey(loadScriptEnv(task, { storage: false }))).toThrow(/real ORIGIN_SECRET/);
  });
});

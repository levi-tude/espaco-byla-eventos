import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { WRAPPED_EXTRA_INVALID, WRAPPED_EXTRA_LIMIT } from "@/lib/reports/wrapped-messages";
import { extrasBeyond, parseExtraRecipients } from "@/lib/reports/wrapped-recipients";

describe("e-mails extras do reenvio", () => {
  it("aceita até 5, ignora repetido e não devolve o endereço no erro", () => {
    expect(parseExtraRecipients("")).toEqual({ ok: true, emails: [] });
    expect(parseExtraRecipients("  Ana@Example.com, ana@example.com\noutro@example.com ")).toEqual({
      ok: true,
      emails: ["Ana@Example.com", "outro@example.com"],
    });
    const invalid = parseExtraRecipients("valido@example.com sem-arroba");
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) {
      expect(invalid.error).toBe(WRAPPED_EXTRA_INVALID);
      expect(invalid.error).not.toContain("sem-arroba");
      expect(invalid.error).not.toContain("@");
    }
    const many = parseExtraRecipients(
      ["a@example.com", "b@example.com", "c@example.com", "d@example.com", "e@example.com", "f@example.com"].join("\n"),
    );
    expect(many).toEqual({ ok: false, error: WRAPPED_EXTRA_LIMIT });
  });

  it("tira quem já é destinatário principal e não guarda a lista tirada", () => {
    expect(extrasBeyond(["Copia@Example.com", "admin@example.com"], ["admin@example.com"])).toEqual(["Copia@Example.com"]);
  });
});

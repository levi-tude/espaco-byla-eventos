import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  ORGANIZER_TERMS_REQUIRED_ADMIN_MESSAGE,
  organizerErrorMessage,
} from "@/lib/organizer/errors";
import { ORGANIZER_TERMS_REQUIRED_MESSAGE } from "@/lib/legal/organizer-terms";

const ROOT = path.resolve(__dirname, "../..");
const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");

describe("auditoria de segurança (bc-8712373c)", () => {
  it("página pública do evento não usa select(*) (anon só lê colunas públicas)", () => {
    const page = read("src/app/eventos/[slug]/page.tsx");
    expect(page).not.toContain('select("*")');
    const columns = page.match(/PUBLIC_EVENT_COLUMNS =\s*"([^"]+)"/)?.[1].split(",").map((c) => c.trim());
    expect(columns).toBeDefined();
    for (const internal of ["approval_note", "approval_decided_by", "approval_decided_at", "submitted_at", "deleted_by"]) {
      expect(columns).not.toContain(internal);
    }
  });

  it("ORG_ESTADO:termos vira a mensagem dos Termos (organizador e equipe)", () => {
    expect(organizerErrorMessage("ORG_ESTADO:termos")).toBe(ORGANIZER_TERMS_REQUIRED_MESSAGE);
    expect(organizerErrorMessage("ORG_ESTADO:termos", { area: "admin" })).toBe(
      ORGANIZER_TERMS_REQUIRED_ADMIN_MESSAGE,
    );
  });

  it("ações que abrem vendas do organizador conferem Termos e PIX", () => {
    const actions = read("src/app/organizador/eventos/actions.ts");
    const helper = actions.match(/async function assertCanOpenSales[\s\S]*?\n}/)?.[0] ?? "";
    expect(helper).toContain("assertOrganizerTermsAccepted");
    expect(helper).toContain("assertOrganizerPixConfigured");
    expect(actions.match(/if \(open\) await assertCanOpenSales\(userId\);/g)).toHaveLength(2);
  });
});

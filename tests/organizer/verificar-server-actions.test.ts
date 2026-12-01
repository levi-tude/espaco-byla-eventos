import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ORGANIZER_PAGE = resolve(__dirname, "../../src/app/organizador/verificar/page.tsx");
const EQUIPE_PAGE = resolve(__dirname, "../../src/app/equipe/verificar/page.tsx");

describe("telas de código de login: ações serializáveis", () => {
  it("organizador/verificar passa a server action e o next como valor, não uma função anônima", () => {
    const source = readFileSync(ORGANIZER_PAGE, "utf8");
    expect(source).not.toMatch(/submit:\s*(async\s*)?\(/);
    expect(source).not.toMatch(/submit:\s*function\b/);
    expect(source).toMatch(/submit:\s*submitOrganizerLoginCodeAction\b/);
    expect(source).toMatch(/resend:\s*resendOrganizerLoginCodeAction\b/);
    expect(source).toMatch(/signOut:\s*signOutOrganizerAction\b/);
    expect(source).toMatch(/nextPath=\{next\}/);
  });

  it("equipe/verificar não cria função anônima para passar ao formulário", () => {
    const source = readFileSync(EQUIPE_PAGE, "utf8");
    expect(source).not.toMatch(/submit:\s*(async\s*)?\(/);
    expect(source).not.toMatch(/actions=\{\{/);
  });
});

import { describe, expect, it } from "vitest";

import {
  applyOrganizerLoginNext,
  safeOrganizerNext,
  withOrganizerNextQuery,
} from "@/lib/auth/safe-next";

const EVENT = "/organizador/eventos/f8009516-1f28-4cc9-a5d8-91121fca9dab";

describe("safeOrganizerNext", () => {
  it("aceita só caminhos internos da área do organizador", () => {
    expect(safeOrganizerNext("/organizador")).toBe("/organizador");
    expect(safeOrganizerNext(EVENT)).toBe(EVENT);
    expect(safeOrganizerNext(`${EVENT}/relatorio`)).toBe(`${EVENT}/relatorio`);
  });

  it("recusa login, verificação e qualquer destino externo ou malicioso", () => {
    expect(safeOrganizerNext("/organizador/entrar")).toBeNull();
    expect(safeOrganizerNext("/organizador/verificar")).toBeNull();
    expect(safeOrganizerNext("/equipe")).toBeNull();
    expect(safeOrganizerNext("https://evil.test/organizador")).toBeNull();
    expect(safeOrganizerNext("//evil.test")).toBeNull();
    expect(safeOrganizerNext("/organizador/eventos/../../entrar")).toBeNull();
    expect(safeOrganizerNext("/organizador-outro")).toBeNull();
    expect(safeOrganizerNext("/organizador?url=https://evil.test")).toBeNull();
    expect(safeOrganizerNext("/organizador/eventos/%2e%2e")).toBeNull();
    expect(safeOrganizerNext("/organizador\\entrar")).toBeNull();
    expect(safeOrganizerNext("")).toBeNull();
    expect(safeOrganizerNext(null)).toBeNull();
  });
});

describe("applyOrganizerLoginNext", () => {
  it("leva o next junto para a tela do código", () => {
    expect(applyOrganizerLoginNext("/organizador/verificar", EVENT)).toBe(
      `/organizador/verificar?next=${encodeURIComponent(EVENT)}`,
    );
  });

  it("depois do login vai direto para o evento", () => {
    expect(applyOrganizerLoginNext("/organizador", EVENT)).toBe(EVENT);
  });

  it("ignora next inválido", () => {
    expect(applyOrganizerLoginNext("/organizador", "https://evil.test")).toBe("/organizador");
    expect(applyOrganizerLoginNext("/organizador/verificar", "/equipe")).toBe("/organizador/verificar");
  });
});

describe("withOrganizerNextQuery", () => {
  it("anexa o next ao login e não anexa a home", () => {
    expect(withOrganizerNextQuery("/organizador/entrar", EVENT)).toBe(
      `/organizador/entrar?next=${encodeURIComponent(EVENT)}`,
    );
    expect(withOrganizerNextQuery("/organizador/entrar", "/organizador")).toBe("/organizador/entrar");
    expect(withOrganizerNextQuery("/organizador/entrar", null)).toBe("/organizador/entrar");
  });
});

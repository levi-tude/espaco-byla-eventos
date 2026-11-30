import { describe, expect, it } from "vitest";

import { type DraftType, type SessionDraft } from "@/components/equipe/session-drafts";
import { draftChecks } from "@/components/equipe/SessionsEditor";

const types: DraftType[] = [
  { key: "preset:inteira", name: "Inteira", kind: "inteira", peoplePerUnit: 1 },
  { key: "preset:meia", name: "Meia-entrada", kind: "meia", peoplePerUnit: 1 },
];

function draft(overrides: Partial<SessionDraft> = {}): SessionDraft {
  return {
    key: "sessao-nova-1",
    id: null,
    name: "",
    startsAt: "2026-12-12T19:00",
    endsAt: "",
    capacity: "70",
    inteiraQuota: "50",
    meiaQuota: "20",
    prices: {
      "preset:inteira": { onSale: true, price: "50,00", maxUnits: "" },
      "preset:meia": { onSale: true, price: "25,00", maxUnits: "" },
    },
    saved: null,
    ...overrides,
  };
}

describe("aviso da cota de meia no formulário", () => {
  it("mostra aviso e não trata como erro quando a meia fica abaixo de 40%", () => {
    const checks = draftChecks(draft(), types, true);
    expect(checks.quotaProblem).toBeNull();
    expect(checks.limitProblem).toBeNull();
    expect(checks.meiaShareWarning).toMatch(
      /o recomendado é pelo menos 28 meias \(hoje: 20\).*Você pode salvar mesmo assim/,
    );
  });

  it("não avisa quando a cota de meia cumpre os 40%", () => {
    const checks = draftChecks(draft({ inteiraQuota: "42", meiaQuota: "28" }), types, true);
    expect(checks.limitProblem).toBeNull();
    expect(checks.meiaShareWarning).toBeNull();
  });

  it("continua bloqueando limite acima do total, separado do aviso de 40%", () => {
    const checks = draftChecks(
      draft({
        capacity: "10",
        inteiraQuota: "",
        meiaQuota: "",
        prices: {
          "preset:inteira": { onSale: true, price: "50,00", maxUnits: "50" },
          "preset:meia": { onSale: true, price: "25,00", maxUnits: "" },
        },
      }),
      types,
      true,
    );
    expect(checks.limitProblem).toMatch(/passa do total da sessão \(10\)/);
    expect(checks.meiaShareWarning).toBeNull();
  });
});

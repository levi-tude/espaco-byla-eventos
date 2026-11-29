import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }) }));
vi.mock("@/app/equipe/eventos/[id]/relatorio/actions", () => ({ addManualEntry: vi.fn() }));

import { ManualEntryButton } from "@/components/reports/ManualEntryButton";

describe("botão de lançar recebimento fora da plataforma", () => {
  it("começa só com o botão (o formulário abre ao clicar) e some na impressão", () => {
    const html = renderToStaticMarkup(
      createElement(ManualEntryButton, { eventId: "00000000-0000-4000-8000-0000000000e1", sessions: [{ id: "s1", label: "17h" }] }),
    );
    expect(html).toContain("Lançar recebimento fora da plataforma");
    expect(html).toContain("no-print");
    expect(html).not.toContain("<dialog");
  });
});

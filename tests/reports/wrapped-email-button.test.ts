import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }) }));
vi.mock("@/app/equipe/eventos/[id]/relatorio/actions", () => ({
  previewWrappedEmail: vi.fn(),
  sendWrappedEmail: vi.fn(),
  resendWrappedEmail: vi.fn(),
}));

import { WrappedEmailButton, WrappedLetterPreview } from "@/components/reports/WrappedEmailButton";

describe("botão de enviar a retrospectiva por e-mail", () => {
  it("começa só com o botão e some na impressão", () => {
    const html = renderToStaticMarkup(
      createElement(WrappedEmailButton, {
        eventId: "63f69529-3866-440a-b440-01bf70d92608",
        status: { ended: true, adminSentAt: null, organizerSentAt: null },
      }),
    );
    expect(html).toContain("Enviar retrospectiva por e-mail");
    expect(html).not.toContain("Reenviar retrospectiva");
    expect(html).toContain("no-print");
    expect(html).not.toContain("<dialog");
  });

  it("quando já foi enviado, oferece o reenvio manual", () => {
    const html = renderToStaticMarkup(
      createElement(WrappedEmailButton, {
        eventId: "63f69529-3866-440a-b440-01bf70d92608",
        status: { ended: true, adminSentAt: "2026-12-01T12:00:00Z", organizerSentAt: "2026-12-01T12:00:00Z" },
      }),
    );
    expect(html).toContain("Reenviar retrospectiva");
    expect(html).toContain("Ver envio da retrospectiva");
    expect(html).not.toContain("<dialog");
  });

  it("a pré-visualização mostra o html exato do e-mail, sem enviar", () => {
    const html = "<p>Total dos ingressos</p>";
    const markup = renderToStaticMarkup(
      createElement(WrappedLetterPreview, {
        letter: {
          role: "organizador",
          toMasked: "o***@example.com",
          subject: "Retrospectiva",
          text: "texto",
          html,
        },
      }),
    );
    expect(markup).toContain("srcDoc=\"&lt;p&gt;Total dos ingressos&lt;/p&gt;\"");
    expect(markup).toContain('sandbox=""');
    expect(markup).not.toContain("Enviar agora");
  });
});

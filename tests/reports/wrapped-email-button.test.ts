import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }) }));
vi.mock("@/app/equipe/eventos/[id]/relatorio/actions", () => ({
  previewWrappedEmail: vi.fn(),
  sendWrappedEmail: vi.fn(),
}));

import { WrappedEmailButton } from "@/components/reports/WrappedEmailButton";

describe("botão de enviar a retrospectiva por e-mail", () => {
  it("começa só com o botão e some na impressão", () => {
    const html = renderToStaticMarkup(
      createElement(WrappedEmailButton, {
        eventId: "63f69529-3866-440a-b440-01bf70d92608",
        status: { ended: true, adminSentAt: null, organizerSentAt: null },
      }),
    );
    expect(html).toContain("Enviar retrospectiva por e-mail");
    expect(html).toContain("no-print");
    expect(html).not.toContain("<dialog");
  });
});

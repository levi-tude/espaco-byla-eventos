import { describe, expect, it } from "vitest";

import { buildWrappedEmail } from "@/lib/email/wrapped-template";
import { formatMoney } from "@/lib/domain/service-fee";
import type { WrappedPayload } from "@/lib/reports/wrapped";

const appUrl = "https://acdheventos.com.br";
const eventId = "63f69529-3866-440a-b440-01bf70d92608";

const payload: WrappedPayload = {
  eventId,
  eventName: 'Cápsulas <b>"A&B"</b>',
  organizerId: "00000000-0000-4000-8000-0000000000aa",
  ended: true,
  due: true,
  clientPaidCents: 301084,
  organizerCents: 283000,
  serviceFeeCents: 18084,
  providerFeeCents: 5350,
  netFeeCents: 12734,
  ticketsValid: 97,
  present: 89,
  refundedOrders: 1,
  payoutDueDate: "2026-12-04",
};

describe("buildWrappedEmail", () => {
  it("o organizador vê o que recebe e o comparecimento, sem taxa nem tarifa", () => {
    const email = buildWrappedEmail("organizador", payload, appUrl);
    expect(email.subject).toBe('Retrospectiva: Cápsulas <b>"A&B"</b>');
    expect(email.text).toContain(`Você recebe: ${formatMoney(283000)}`);
    expect(email.text).toContain("Presentes: 89 de 97");
    expect(email.text).toContain("Comparecimento: 92%");
    expect(email.text).toContain("1 pedido estornado");
    expect(email.text).not.toContain(formatMoney(301084));
    expect(email.text).not.toContain(formatMoney(18084));
    expect(email.text).not.toContain(formatMoney(5350));
    expect(email.text).not.toContain(formatMoney(12734));
    expect(email.text).not.toMatch(/taxa|provedor|tarifa|líquida/i);
    expect(email.html).not.toMatch(/taxa|provedor|tarifa|líquida/i);
    expect(email.html).toContain("Comparecimento");
    expect(email.text).toContain(`${appUrl}/organizador/eventos/${eventId}/relatorio`);
    expect(email.html).toContain(`href="${appUrl}/organizador/eventos/${eventId}/relatorio"`);
    expect(email.text).not.toContain("/equipe/");
  });

  it("o admin vê o resumo completo, inclusive a tarifa do provedor e a taxa líquida", () => {
    const email = buildWrappedEmail("admin", payload, appUrl);
    expect(email.subject).toBe('Retrospectiva completa: Cápsulas <b>"A&B"</b>');
    expect(email.text).toContain(`O cliente pagou: ${formatMoney(301084)}`);
    expect(email.text).toContain(`Organizador: ${formatMoney(283000)}`);
    expect(email.text).toContain(`Taxa de serviço bruta: ${formatMoney(18084)}`);
    expect(email.text).toContain(`Tarifa do provedor: ${formatMoney(5350)}`);
    expect(email.text).toContain(`Taxa líquida: ${formatMoney(12734)}`);
    expect(email.text).toContain("Comparecimento: 92%");
    expect(email.html).toContain("linear-gradient");
    expect(email.text).toContain(`${appUrl}/equipe/eventos/${eventId}/relatorio`);
    expect(email.text).not.toContain("/organizador/");
  });

  it("não leva dado de cliente, conta pix ou link público/tokenizado", () => {
    for (const role of ["admin", "organizador"] as const) {
      const email = buildWrappedEmail(role, payload, appUrl);
      const all = `${email.subject}\n${email.text}\n${email.html}`;
      expect(all).not.toMatch(/buyer_|public_token|Roseane|Luciana|71992750807|destination_account/i);
      expect(all).not.toMatch(/[?&]t=/);
      expect(all).not.toMatch(/\/p\//);
    }
  });

  it("escapa o nome do evento no html e tira quebra de linha do assunto", () => {
    const dirty = { ...payload, eventName: "Festa\r\nBcc: alguem@exemplo.com <script>x</script>" };
    const email = buildWrappedEmail("organizador", dirty, appUrl);
    expect(email.subject).not.toMatch(/[\r\n]/);
    expect(email.html).not.toContain("<script>");
    expect(email.html).toContain("Festa Bcc: alguem@exemplo.com &lt;script&gt;x&lt;/script&gt;");
  });
});

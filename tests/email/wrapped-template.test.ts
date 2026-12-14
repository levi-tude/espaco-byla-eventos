import { describe, expect, it } from "vitest";

import { buildWrappedEmail } from "@/lib/email/wrapped-template";
import { formatMoney } from "@/lib/domain/service-fee";
import { wrappedReportPath, type WrappedPayload } from "@/lib/reports/wrapped";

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
  offPlatformCents: 0,
  offPlatformTickets: 0,
  offPlatformBonusTickets: 0,
  siteBonusTickets: 0,
  siteTypes: [],
  siteMethods: [],
  offMethods: [],
};

describe("buildWrappedEmail", () => {
  it("o organizador vê o que recebe e o comparecimento, sem taxa nem tarifa", () => {
    const email = buildWrappedEmail("organizador", payload, appUrl);
    expect(email.subject).toBe('Retrospectiva: Cápsulas <b>"A&B"</b>');
    expect(email.text).toContain("Ingressos no site");
    expect(email.text).toContain(`Valor: ${formatMoney(283000)}`);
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
    expect(email.text).toContain("Ingressos no site");
    expect(email.text).toContain(`Valor: ${formatMoney(283000)}`);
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

  it("admin_dev recebe o mesmo e-mail completo do admin, no painel da equipe", () => {
    const email = buildWrappedEmail("admin_dev", payload, appUrl);
    expect(email).toEqual(buildWrappedEmail("admin", payload, appUrl));
    expect(email.text).toContain(`${appUrl}/equipe/eventos/${eventId}/relatorio`);
    expect(email.text).toContain("Tarifa do provedor");
    expect(email.text).not.toContain("/organizador/");
  });

  it.each(["novo_papel", "secretaria", "ADMIN", ""])(
    "papel sem modo completo (%j) recebe o e-mail do organizador, sem taxa nem tarifa",
    (role) => {
      const email = buildWrappedEmail(role, payload, appUrl);
      const all = `${email.subject}\n${email.text}\n${email.html}`;
      expect(email).toEqual(buildWrappedEmail("organizador", payload, appUrl));
      expect(all).toContain("Ingressos no site");
      expect(all).toContain(`Valor: ${formatMoney(283000)}`);
      expect(all).not.toContain(formatMoney(301084));
      expect(all).not.toContain(formatMoney(18084));
      expect(all).not.toContain(formatMoney(5350));
      expect(all).not.toContain(formatMoney(12734));
      expect(all).not.toMatch(/taxa|provedor|tarifa|líquida|mercado pago/i);
      expect(email.text).toContain(`${appUrl}/organizador/eventos/${eventId}/relatorio`);
      expect(email.text).not.toContain("/equipe/");
      expect(wrappedReportPath(role, eventId)).toBe(`/organizador/eventos/${eventId}/relatorio`);
    },
  );

  it("junta o site e o fora da plataforma e esconde taxa, tarifa e líquido de quem não é admin", () => {
    const withOff = {
      ...payload,
      organizerCents: 135_000,
      offPlatformCents: 33_000,
      offPlatformTickets: 4,
      offPlatformBonusTickets: 0,
      siteBonusTickets: 0,
      ticketsValid: 10,
    };
    const organizer = buildWrappedEmail("organizador", withOff, appUrl);
    const unknown = buildWrappedEmail("secretaria", withOff, appUrl);
    const admin = buildWrappedEmail("admin", withOff, appUrl);
    const all = `${organizer.subject}\n${organizer.text}\n${organizer.html}`;
    expect(unknown).toEqual(organizer);
    expect(all).toContain(`Valor total: ${formatMoney(168_000)}`);
    expect(all).toContain(`Valor: ${formatMoney(135_000)}`);
    expect(all).toContain(`Valor: ${formatMoney(33_000)}`);
    expect(all).toContain("Ingressos no site");
    expect(all).not.toContain("Ingressos vendidos: 14");
    expect(all).not.toContain(formatMoney(withOff.clientPaidCents));
    expect(all).not.toContain(formatMoney(withOff.serviceFeeCents));
    expect(all).not.toContain(formatMoney(withOff.providerFeeCents));
    expect(all).not.toContain(formatMoney(withOff.netFeeCents));
    expect(all).not.toMatch(/taxa|provedor|tarifa|líquida|mercado pago|destination_account/i);
    expect(organizer.html).toContain("#4080FC");
    expect(organizer.html).toContain("#FFBD38");
    expect(admin.text).toContain(`Valor total: ${formatMoney(168_000)}`);
    expect(admin.text).toContain("Tarifa do provedor");
    expect(admin.text).toContain(formatMoney(withOff.providerFeeCents));
    expect(admin.text).toContain(formatMoney(withOff.netFeeCents));
  });

  it("escapa o nome do evento no html e tira quebra de linha do assunto", () => {
    const dirty = { ...payload, eventName: "Festa\r\nBcc: alguem@exemplo.com <script>x</script>" };
    const email = buildWrappedEmail("organizador", dirty, appUrl);
    expect(email.subject).not.toMatch(/[\r\n]/);
    expect(email.html).not.toContain("<script>");
    expect(email.html).toContain("Festa Bcc: alguem@exemplo.com &lt;script&gt;x&lt;/script&gt;");
  });
});

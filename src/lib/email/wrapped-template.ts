import { formatMoney } from "@/lib/domain/service-fee";
import { wrappedReportPath, type WrappedPayload, type WrappedRole } from "@/lib/reports/wrapped";

export type WrappedEmailContent = {
  subject: string;
  html: string;
  text: string;
};

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function oneLine(value: string): string {
  return value.replace(/[\r\n]+/g, " ").trim();
}

function peopleLine(payload: WrappedPayload): string {
  return `${payload.present} de ${payload.ticketsValid}`;
}

function refundLine(payload: WrappedPayload): string | null {
  if (payload.refundedOrders <= 0) return null;
  return payload.refundedOrders === 1
    ? "1 pedido estornado"
    : `${payload.refundedOrders} pedidos estornados`;
}

function organizerLines(payload: WrappedPayload): { label: string; value: string }[] {
  const lines = [
    { label: "O cliente pagou", value: formatMoney(payload.clientPaidCents) },
    { label: "Taxa de serviço (paga pelo cliente)", value: formatMoney(payload.serviceFeeCents) },
    { label: "Você recebe", value: formatMoney(payload.organizerCents) },
    { label: "Presentes", value: peopleLine(payload) },
  ];
  const refunds = refundLine(payload);
  if (refunds) lines.push({ label: "Estornos", value: refunds });
  return lines;
}

function adminLines(payload: WrappedPayload): { label: string; value: string }[] {
  const lines = [
    { label: "O cliente pagou", value: formatMoney(payload.clientPaidCents) },
    { label: "Organizador", value: formatMoney(payload.organizerCents) },
    { label: "Taxa de serviço bruta", value: formatMoney(payload.serviceFeeCents) },
    { label: "Tarifa do provedor", value: formatMoney(payload.providerFeeCents) },
    { label: "Taxa líquida", value: formatMoney(payload.netFeeCents) },
    { label: "Presentes", value: peopleLine(payload) },
  ];
  const refunds = refundLine(payload);
  if (refunds) lines.push({ label: "Estornos", value: refunds });
  return lines;
}

function reportUrl(appUrl: string, role: WrappedRole, eventId: string): string {
  return `${appUrl.replace(/\/$/, "")}${wrappedReportPath(role, eventId)}`;
}

function layout(input: {
  title: string;
  intro: string;
  lines: { label: string; value: string }[];
  note: string;
  buttonLabel: string;
  link: string;
  footer: string;
}): string {
  const rows = input.lines
    .map(
      (line) => `
                <tr>
                  <td style="padding:8px 0;font-size:15px;color:#555555;">${escapeHtml(line.label)}</td>
                  <td style="padding:8px 0;font-size:15px;font-weight:bold;color:#111111;text-align:right;">${escapeHtml(line.value)}</td>
                </tr>`,
    )
    .join("");
  return `<!doctype html>
<html lang="pt-BR">
  <body style="margin:0;padding:0;background:#f4f5f7;font-family:Arial,Helvetica,sans-serif;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f5f7;padding:24px 12px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:12px;overflow:hidden;">
            <tr>
              <td style="background:#111111;padding:20px 24px;color:#ffffff;font-size:18px;font-weight:bold;">ACDH Eventos</td>
            </tr>
            <tr>
              <td style="padding:28px 24px 8px;">
                <h1 style="margin:0 0 12px;font-size:22px;line-height:28px;color:#111111;">${escapeHtml(input.title)}</h1>
                <p style="margin:0 0 16px;font-size:15px;line-height:22px;color:#333333;">${escapeHtml(input.intro)}</p>
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0">${rows}
                </table>
                <p style="margin:16px 0 0;font-size:14px;line-height:20px;color:#555555;">${escapeHtml(input.note)}</p>
              </td>
            </tr>
            <tr>
              <td style="padding:8px 24px 8px;">
                <a href="${escapeHtml(input.link)}" style="display:inline-block;background:#4080FC;color:#ffffff;text-decoration:none;font-size:15px;font-weight:bold;padding:12px 20px;border-radius:8px;">${escapeHtml(input.buttonLabel)}</a>
              </td>
            </tr>
            <tr>
              <td style="padding:16px 24px 28px;">
                <p style="margin:0;font-size:13px;line-height:18px;color:#888888;">${escapeHtml(input.footer)}</p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}

export function buildWrappedEmail(
  role: WrappedRole,
  payload: WrappedPayload,
  appUrl: string,
): WrappedEmailContent {
  const link = reportUrl(appUrl, role, payload.eventId);
  const eventName = oneLine(payload.eventName);
  const isAdmin = role === "admin";
  const lines = isAdmin ? adminLines(payload) : organizerLines(payload);
  const title = isAdmin ? `Retrospectiva completa: ${eventName}` : `Retrospectiva: ${eventName}`;
  const intro = isAdmin
    ? `O evento ${eventName} chegou ao fim. Este é o resumo completo, com a tarifa do provedor.`
    : `O evento ${eventName} chegou ao fim. Aqui vai o resumo do seu resultado.`;
  const note = isAdmin
    ? "A retrospectiva completa está no painel e só abre com o seu login."
    : "A retrospectiva completa está no site e só abre com o seu login. A taxa de serviço não sai da sua parte. O repasse é por PIX em até 5 dias úteis depois do evento.";
  const buttonLabel = isAdmin ? "Abrir a retrospectiva no painel" : "Ver a retrospectiva";
  const footer = "ACDH Eventos";
  const text = [
    title,
    "",
    intro,
    "",
    ...lines.map((line) => `${line.label}: ${line.value}`),
    "",
    note,
    "",
    `${buttonLabel}: ${link}`,
    "",
    footer,
  ].join("\n");
  return {
    subject: title,
    html: layout({ title, intro, lines, note, buttonLabel, link, footer }),
    text,
  };
}

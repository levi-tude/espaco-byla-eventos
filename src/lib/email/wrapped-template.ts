import { buildWrappedClose } from "@/lib/reports/close-dashboard";
import { wrappedReportPath, type WrappedPayload } from "@/lib/reports/wrapped";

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

function reportUrl(appUrl: string, role: string, eventId: string): string {
  return `${appUrl.replace(/\/$/, "")}${wrappedReportPath(role, eventId)}`;
}

function channelBar(bars: { width: number; color: string }[]): string {
  const visible = bars.filter((bar) => bar.width > 0);
  if (visible.length === 0) return "";
  const cells = visible
    .map(
      (bar) =>
        `<td width="${bar.width}%" style="height:12px;background:${bar.color};font-size:0;line-height:0;">&nbsp;</td>`,
    )
    .join("");
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 6px 12px;border-radius:999px;overflow:hidden;"><tr>${cells}</tr></table>`;
}

function cardsOf(lines: { label: string; value: string }[]): string {
  return lines
    .map(
      (line, index) => `
                <td width="50%" style="padding:6px;vertical-align:top;">
                  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${index % 2 === 0 ? "#f3f7ff" : "#fff8ea"};border-radius:12px;border-left:4px solid ${index % 2 === 0 ? "#4080FC" : "#FFBD38"};">
                    <tr>
                      <td style="padding:12px 14px;">
                        <div style="font-size:12px;line-height:16px;color:#52525b;font-weight:bold;text-transform:uppercase;">${escapeHtml(line.label)}</div>
                        <div style="margin-top:4px;font-size:18px;line-height:24px;font-weight:bold;color:#0a0a0b;">${escapeHtml(line.value)}</div>
                      </td>
                    </tr>
                  </table>
                </td>`,
    )
    .reduce<string[]>((rows, cell, index, all) => {
      if (index % 2 === 0) rows.push(`<tr>${cell}${all[index + 1] ?? "<td></td>"}</tr>`);
      return rows;
    }, [])
    .join("");
}

function layout(input: {
  title: string;
  intro: string;
  sections: { title: string; lines: { label: string; value: string }[] }[];
  bars: { label: string; width: number; color: string }[];
  checkInPercent: number;
  note: string;
  buttonLabel: string;
  link: string;
  footer: string;
}): string {
  const sections = input.sections
    .map(
      (section) => `
                <h2 style="margin:18px 6px 8px;font-size:16px;line-height:22px;color:#0c3974;">${escapeHtml(section.title)}</h2>
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0">${cardsOf(section.lines)}</table>`,
    )
    .join("");
  const width = Math.max(0, Math.min(input.checkInPercent, 100));
  return `<!doctype html>
<html lang="pt-BR">
  <body style="margin:0;padding:0;background:#f4f5f7;font-family:Arial,Helvetica,sans-serif;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f5f7;padding:24px 12px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:16px;overflow:hidden;">
            <tr>
              <td style="background:#0c3974;padding:0;">
                <div style="height:6px;background:#4080FC;background:linear-gradient(90deg,#4080FC 0%,#7EB6FF 55%,#FFBD38 100%);"></div>
                <div style="padding:20px 24px;color:#ffffff;">
                  <div style="font-size:12px;letter-spacing:0.12em;text-transform:uppercase;color:#FFBD38;font-weight:bold;">Fechamento</div>
                  <div style="margin-top:6px;font-size:20px;line-height:26px;font-weight:bold;">ACDH Eventos</div>
                </div>
              </td>
            </tr>
            <tr>
              <td style="padding:28px 18px 8px;">
                <h1 style="margin:0 0 12px;padding:0 6px;font-size:22px;line-height:28px;color:#111111;">${escapeHtml(input.title)}</h1>
                <p style="margin:0 0 12px;padding:0 6px;font-size:15px;line-height:22px;color:#333333;">${escapeHtml(input.intro)}</p>
                ${channelBar(input.bars)}
                ${sections}
                <div style="margin:12px 6px 0;">
                  <div style="font-size:13px;color:#52525b;">Comparecimento</div>
                  <div style="margin-top:6px;height:10px;background:#e4e4e7;border-radius:999px;">
                    <div style="height:10px;width:${width}%;background:#4080FC;border-radius:999px;"></div>
                  </div>
                </div>
                <p style="margin:16px 6px 0;font-size:14px;line-height:20px;color:#555555;">${escapeHtml(input.note)}</p>
              </td>
            </tr>
            <tr>
              <td style="padding:8px 24px 8px;">
                <a href="${escapeHtml(input.link)}" style="display:inline-block;background:#4080FC;color:#ffffff;text-decoration:none;font-size:15px;font-weight:bold;padding:12px 20px;border-radius:999px;">${escapeHtml(input.buttonLabel)}</a>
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

export function buildWrappedEmail(role: string, payload: WrappedPayload, appUrl: string): WrappedEmailContent {
  const link = reportUrl(appUrl, role, payload.eventId);
  const close = buildWrappedClose(role, { ...payload, eventName: oneLine(payload.eventName) });
  const footer = "ACDH Eventos";
  const text = [
    close.title,
    "",
    close.intro,
    "",
    ...close.sections.flatMap((section) => [section.title, ...section.lines.map((line) => `${line.label}: ${line.value}`), ""]),
    close.note,
    "",
    `${close.buttonLabel}: ${link}`,
    "",
    footer,
  ].join("\n");
  return {
    subject: close.title,
    html: layout({
      title: close.title,
      intro: close.intro,
      sections: close.sections,
      bars: close.bars,
      checkInPercent: close.checkInPercent,
      note: close.note,
      buttonLabel: close.buttonLabel,
      link,
      footer,
    }),
    text,
  };
}

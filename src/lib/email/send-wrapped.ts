import "server-only";

import type { WrappedEmailContent } from "@/lib/email/wrapped-template";

export type WrappedEmailConfig = { apiKey: string; from: string; appUrl: string; adminEmail: string | null };

const EMAIL_PATTERN = /^[^\s@<>]{1,64}@[^\s@<>]{1,190}\.[^\s@<>]{2,24}$/;

export function isSendableEmail(value: string | null | undefined): value is string {
  return Boolean(value && EMAIL_PATTERN.test(value));
}

/** Cópia do Admin da retrospectiva, se WRAPPED_ADMIN_EMAIL não estiver no ambiente. */
export const DEFAULT_WRAPPED_ADMIN_EMAIL = "levidavitudesilva@gmail.com";

/** WRAPPED_ADMIN_EMAIL, se válido; senão o endereço padrão do Admin. */
export function wrappedAdminEmail(): string | null {
  const dedicated = process.env.WRAPPED_ADMIN_EMAIL?.trim();
  if (isSendableEmail(dedicated)) return dedicated;
  return isSendableEmail(DEFAULT_WRAPPED_ADMIN_EMAIL) ? DEFAULT_WRAPPED_ADMIN_EMAIL : null;
}

export function wrappedEmailConfig(): WrappedEmailConfig | null {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.RESEND_FROM_EMAIL;
  const appUrl = process.env.NEXT_PUBLIC_APP_URL?.replace(/\/$/, "");
  if (!apiKey || !from || !appUrl) return null;
  return { apiKey, from, appUrl, adminEmail: wrappedAdminEmail() };
}

export type SendWrappedEmailInput = {
  config: WrappedEmailConfig;
  to: string;
  content: WrappedEmailContent;
  idempotencyKey: string;
};

export type SendWrappedEmailResult = "sent" | "failed";

const SEND_TIMEOUT_MS = 8000;

export async function sendWrappedEmail({
  config,
  to,
  content,
  idempotencyKey,
}: SendWrappedEmailInput): Promise<SendWrappedEmailResult> {
  if (!isSendableEmail(to)) {
    console.warn("[retrospectiva] E-mail não enviado: destinatário inválido.");
    return "failed";
  }
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        "Content-Type": "application/json",
        "Idempotency-Key": idempotencyKey,
      },
      body: JSON.stringify({
        from: config.from,
        to: [to],
        subject: content.subject,
        html: content.html,
        text: content.text,
      }),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
    if (!response.ok) {
      console.error(`[retrospectiva] Serviço de e-mail recusou o envio (${response.status}).`);
      return "failed";
    }
    return "sent";
  } catch (error) {
    const kind = error instanceof Error ? error.name : "desconhecido";
    console.error(`[retrospectiva] Falha ao enviar a retrospectiva (${kind}).`);
    return "failed";
  }
}

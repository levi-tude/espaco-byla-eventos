import { isSendableEmail } from "@/lib/email/send-wrapped";
import { WRAPPED_EXTRA_INVALID, WRAPPED_EXTRA_LIMIT } from "@/lib/reports/wrapped-messages";

export const EXTRA_RECIPIENT_LIMIT = 5;

export type ExtraRecipients = { ok: true; emails: string[] } | { ok: false; error: string };

function tokensOf(value: unknown): string[] | null {
  if (value == null) return [];
  if (typeof value === "string") return value.split(/[\s,;]+/).map((part) => part.trim()).filter(Boolean);
  if (Array.isArray(value)) {
    const parts: string[] = [];
    for (const item of value) {
      const nested = tokensOf(item);
      if (!nested) return null;
      parts.push(...nested);
    }
    return parts;
  }
  return null;
}

/**
 * E-mails extras do reenvio. No máximo 5, sem repetir.
 * A mensagem de erro não inclui o endereço.
 */
export function parseExtraRecipients(value: unknown): ExtraRecipients {
  const tokens = tokensOf(value);
  if (!tokens) return { ok: false, error: WRAPPED_EXTRA_INVALID };
  const emails: string[] = [];
  const seen = new Set<string>();
  for (const token of tokens) {
    if (!isSendableEmail(token)) return { ok: false, error: WRAPPED_EXTRA_INVALID };
    const key = token.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    emails.push(token);
  }
  if (emails.length > EXTRA_RECIPIENT_LIMIT) return { ok: false, error: WRAPPED_EXTRA_LIMIT };
  return { ok: true, emails };
}

/** Tira da lista extra quem já recebe como Admin ou organizador. Não registra os endereços. */
export function extrasBeyond(extras: readonly string[], primaries: readonly string[]): string[] {
  const taken = new Set(primaries.map((email) => email.toLowerCase()));
  return extras.filter((email) => !taken.has(email.toLowerCase()));
}

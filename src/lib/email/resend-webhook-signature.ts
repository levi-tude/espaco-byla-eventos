import { createHmac, timingSafeEqual } from "node:crypto";

/** Janela aceita pelo Svix/Resend: 5 minutos. */
export const RESEND_WEBHOOK_TOLERANCE_SECONDS = 300;

/**
 * Confere a assinatura Svix do aviso do Resend (`svix-id`, `svix-timestamp`,
 * `svix-signature`) com o segredo `RESEND_WEBHOOK_SECRET` (`whsec_…`).
 */
export function verifyResendWebhookSignature(
  rawBody: string,
  headers: Headers,
  secret: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): boolean {
  const id = headers.get("svix-id")?.trim();
  const timestamp = headers.get("svix-timestamp")?.trim();
  const signatureHeader = headers.get("svix-signature")?.trim();
  if (!id || !timestamp || !signatureHeader || !secret) return false;

  const ts = Number(timestamp);
  if (
    !Number.isFinite(ts) ||
    Math.abs(nowSeconds - ts) > RESEND_WEBHOOK_TOLERANCE_SECONDS
  ) {
    return false;
  }

  const key = secretKey(secret);
  if (key.length === 0) return false;
  const expected = createHmac("sha256", key)
    .update(`${id}.${timestamp}.${rawBody}`)
    .digest("base64");

  return signatureValues(signatureHeader).some((candidate) =>
    safeEqual(candidate, expected),
  );
}

function secretKey(secret: string): Buffer {
  const value = secret.startsWith("whsec_")
    ? secret.slice("whsec_".length)
    : secret;
  try {
    return Buffer.from(value, "base64");
  } catch {
    return Buffer.alloc(0);
  }
}

function signatureValues(header: string): string[] {
  return header
    .split(/[,\s]/u)
    .map((part) => part.trim())
    .flatMap((part) => {
      if (!part) return [];
      if (part.startsWith("v1,")) return [part.slice(3)];
      if (part.startsWith("v1=")) return [part.slice(3)];
      if (part === "v1") return [];
      return [part];
    });
}

function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && a.length > 0 && timingSafeEqual(a, b);
}

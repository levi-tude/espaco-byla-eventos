import { createHmac } from "node:crypto";

import { describe, expect, it } from "vitest";

import { verifyResendWebhookSignature } from "@/lib/email/resend-webhook-signature";

const SECRET = "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw";
const BODY = '{"test": 2432232314}';
const ID = "msg_p5jXN8AQM9LWM0D4loKWxJek";
const TIMESTAMP = "1614265330";
const NOW = 1_614_265_330;
// Vetor oficial da documentação do Svix.
const OFFICIAL_SIGNATURE = "v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=";

function headers(
  signature = OFFICIAL_SIGNATURE,
  id = ID,
  timestamp = TIMESTAMP,
) {
  return new Headers({
    "svix-id": id,
    "svix-timestamp": timestamp,
    "svix-signature": signature,
  });
}

function sign(body: string, id: string, timestamp: string, secret = SECRET) {
  const key = Buffer.from(secret.slice("whsec_".length), "base64");
  const digest = createHmac("sha256", key)
    .update(`${id}.${timestamp}.${body}`)
    .digest("base64");
  return `v1,${digest}`;
}

describe("assinatura Svix do webhook do Resend", () => {
  it("aceita o vetor oficial do Svix", () => {
    expect(verifyResendWebhookSignature(BODY, headers(), SECRET, NOW)).toBe(
      true,
    );
  });

  it("aceita uma assinatura gerada agora", () => {
    const timestamp = "1732980000";
    const signature = sign('{"type":"email.bounced"}', ID, timestamp);
    expect(
      verifyResendWebhookSignature(
        '{"type":"email.bounced"}',
        headers(signature, ID, timestamp),
        SECRET,
        1_732_980_000,
      ),
    ).toBe(true);
  });

  it("recusa corpo adulterado, assinatura errada ou relógio fora da janela", () => {
    expect(
      verifyResendWebhookSignature('{"test":1}', headers(), SECRET, NOW),
    ).toBe(false);
    expect(
      verifyResendWebhookSignature(BODY, headers("v1,aaaa"), SECRET, NOW),
    ).toBe(false);
    expect(
      verifyResendWebhookSignature(BODY, headers(), SECRET, NOW + 301),
    ).toBe(false);
    expect(verifyResendWebhookSignature(BODY, headers(), "", NOW)).toBe(false);
  });
});

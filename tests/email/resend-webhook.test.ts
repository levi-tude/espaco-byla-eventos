import { createHmac } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  alertTeam: vi.fn(),
  alertTeamSetup: vi.fn(),
  maybeSingle: vi.fn(),
  from: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/alerts/team-alert", () => ({
  alertTeam: mocks.alertTeam,
  alertTeamSetup: mocks.alertTeamSetup,
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({ from: mocks.from }),
}));

import { handleResendWebhook } from "@/lib/email/resend-webhook";

const SECRET = "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw";
const ORDER_ID = "00000000-0000-4000-8000-000000000010";
const NOW = 1_732_980_000;

function sign(body: string, id = "msg_test", timestamp = String(NOW)) {
  const key = Buffer.from(SECRET.slice("whsec_".length), "base64");
  const digest = createHmac("sha256", key)
    .update(`${id}.${timestamp}.${body}`)
    .digest("base64");
  return { id, timestamp, signature: `v1,${digest}` };
}

function request(body: string, signed = true, secretInEnv = true) {
  if (secretInEnv) vi.stubEnv("RESEND_WEBHOOK_SECRET", SECRET);
  else vi.stubEnv("RESEND_WEBHOOK_SECRET", "");
  const { id, timestamp, signature } = sign(body);
  return new Request("https://acdheventos.com.br/api/resend/webhook", {
    method: "POST",
    headers: signed
      ? {
          "svix-id": id,
          "svix-timestamp": timestamp,
          "svix-signature": signature,
        }
      : {
          "svix-id": id,
          "svix-timestamp": timestamp,
          "svix-signature": "v1,invalida",
        },
    body,
  });
}

function bouncePayload(overrides: Record<string, unknown> = {}) {
  return JSON.stringify({
    type: "email.bounced",
    data: {
      to: ["comprador@example.com"],
      subject: "Seus ingressos",
      tags: { kind: "tickets", order_id: ORDER_ID },
      bounce: { message: "caixa inexistente", type: "Permanent" },
      ...overrides,
    },
  });
}

describe("webhook do Resend", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date(NOW * 1000));
    mocks.alertTeam.mockResolvedValue(undefined);
    mocks.alertTeamSetup.mockResolvedValue(undefined);
    mocks.maybeSingle.mockResolvedValue({
      data: { id: ORDER_ID },
      error: null,
    });
    mocks.from.mockImplementation(() => {
      const chain = {
        select: () => chain,
        eq: () => chain,
        in: () => chain,
        order: () => chain,
        limit: () => chain,
        maybeSingle: mocks.maybeSingle,
      };
      return chain;
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it("sem chave secreta recusa com 503 e avisa a equipe", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await handleResendWebhook(
      request(bouncePayload(), true, false),
    );
    expect(result.status).toBe(503);
    expect(mocks.alertTeamSetup).toHaveBeenCalledWith(
      expect.anything(),
      "resend_webhook_sem_chave",
      expect.stringContaining("RESEND_WEBHOOK_SECRET"),
    );
    expect(mocks.alertTeam).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining("RESEND_WEBHOOK_SECRET"),
    );
  });

  it("assinatura inválida é recusada", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const result = await handleResendWebhook(request(bouncePayload(), false));
    expect(result).toEqual({
      status: 401,
      body: { error: "invalid signature" },
    });
    expect(mocks.alertTeam).not.toHaveBeenCalled();
  });

  it("bounce de ingresso avisa a equipe com o pedido", async () => {
    const result = await handleResendWebhook(request(bouncePayload()));
    expect(result).toEqual({
      status: 200,
      body: { received: true, handled: true },
    });
    expect(mocks.alertTeam).toHaveBeenCalledWith(
      expect.anything(),
      "email_ingresso_voltou",
      ORDER_ID,
      expect.stringContaining("caixa inexistente"),
    );
  });

  it("suppressed de ingresso também avisa a equipe", async () => {
    const body = JSON.stringify({
      type: "email.suppressed",
      data: {
        to: ["comprador@example.com"],
        tags: { kind: "tickets", order_id: ORDER_ID },
      },
    });
    const result = await handleResendWebhook(request(body));
    expect(result.status).toBe(200);
    expect(mocks.alertTeam).toHaveBeenCalledWith(
      expect.anything(),
      "email_ingresso_voltou",
      ORDER_ID,
      expect.stringContaining("bloqueado"),
    );
  });

  it("evento que não é bounce é ignorado", async () => {
    const result = await handleResendWebhook(
      request(JSON.stringify({ type: "email.delivered" })),
    );
    expect(result).toEqual({ status: 200, body: { received: true } });
    expect(mocks.alertTeam).not.toHaveBeenCalled();
  });

  it("sem pedido correspondente não alerta a equipe", async () => {
    mocks.maybeSingle.mockResolvedValue({ data: null, error: null });
    const result = await handleResendWebhook(
      request(
        bouncePayload({
          tags: { kind: "tickets" },
          to: ["alguem@example.com"],
        }),
      ),
    );
    expect(result).toEqual({
      status: 200,
      body: { received: true, handled: false },
    });
    expect(mocks.alertTeam).not.toHaveBeenCalled();
  });
});

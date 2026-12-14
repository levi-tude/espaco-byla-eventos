import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { previewEventWrapped, resendEventWrapped, runEventWrappedEmails, sendEventWrapped } from "@/lib/reports/wrapped-process";
import type { WrappedEmailConfig } from "@/lib/email/send-wrapped";

const eventId = "63f69529-3866-440a-b440-01bf70d92608";
const organizerId = "00000000-0000-4000-8000-0000000000aa";
const adminEmail = "equipe@example.com";
const organizerEmail = "dona@example.com";

const payload = {
  event_id: eventId,
  event_name: "Cápsulas do Tempo",
  organizer_id: organizerId,
  ended: true,
  due: true,
  client_paid_cents: 301084,
  organizer_cents: 283000,
  service_fee_cents: 18084,
  provider_fee_cents: 5350,
  net_fee_cents: 12734,
  tickets_valid: 97,
  present: 89,
  refunded_orders: 1,
  payout_due_date: "2026-12-04",
};

const config: WrappedEmailConfig = {
  apiKey: "re_test",
  from: "ACDH Eventos <ingressos@example.com>",
  appUrl: "https://acdheventos.com.br",
  adminEmail,
};

type Rpc = (args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;

function client(handlers: Record<string, Rpc>, bonusCount = 0) {
  const all: Record<string, Rpc> = {
    event_wrapped_off_platform: async () => ({ data: [], error: null }),
    consume_rate_limit: async () => ({ data: true, error: null }),
    ...handlers,
  };
  const filters = {
    select: () => filters,
    eq: () => filters,
    in: async () => ({ count: bonusCount, error: null, data: null }),
    delete: () => filters,
    then: (resolve: (value: { error: null }) => void) => resolve({ error: null }),
  };
  return {
    rpc: vi.fn(async (name: string, args: Record<string, unknown> = {}) => {
      const handle = all[name];
      if (!handle) return { data: null, error: { message: `rpc inesperada: ${name}`, code: "PGRST202" } };
      return handle(args);
    }),
    from: () => filters,
  };
}

describe("envio da retrospectiva", () => {
  const send = vi.fn();
  const lookup = vi.fn(async () => organizerEmail);

  beforeEach(() => {
    vi.clearAllMocks();
    send.mockResolvedValue("sent");
    lookup.mockResolvedValue(organizerEmail);
  });

  it("preview monta os dois textos e não reivindica nem envia", async () => {
    const admin = client({
      event_wrapped_payload: async () => ({ data: payload, error: null }),
    });
    const result = await previewEventWrapped(admin as never, eventId, {
      config,
      send,
      organizerEmail: lookup,
    });
    expect(result).toMatchObject({
      payload: { eventId, eventName: "Cápsulas do Tempo" },
      warning: null,
    });
    if ("status" in result) throw new Error("esperava preview");
    expect(result.letters).toHaveLength(2);
    expect(result.letters[0]?.role).toBe("admin");
    expect(result.letters[0]?.toMasked).toBe("e***@example.com");
    expect(result.letters[0]?.text).toContain("Tarifa do provedor");
    expect(result.letters[1]?.role).toBe("organizador");
    expect(result.letters[1]?.text).not.toContain("Tarifa do provedor");
    expect(send).not.toHaveBeenCalled();
    expect(admin.rpc.mock.calls.map(([name]) => name)).toEqual(["event_wrapped_payload", "event_wrapped_off_platform"]);
    expect(result.letters[1]?.html).toContain("Ingressos no site");
    expect(result.letters[1]?.html).not.toMatch(/taxa|tarifa|provedor|líquida/i);
  });

  it("envia uma vez para cada destinatário e registra o envio", async () => {
    const claimed: string[] = [];
    const marked: string[] = [];
    const admin = client({
      event_wrapped_payload: async () => ({ data: payload, error: null }),
      claim_event_wrapped_email: async (args) => {
        claimed.push(String(args.p_recipient_role));
        return { data: "claimed", error: null };
      },
      mark_event_wrapped_email_sent: async (args) => {
        marked.push(String(args.p_recipient_role));
        return { data: true, error: null };
      },
    });

    const result = await sendEventWrapped(admin as never, eventId, "manual", {
      config,
      send,
      organizerEmail: lookup,
    });
    expect(result).toEqual({ status: "ok", sent: 2, failed: 0, skipped: 0 });
    expect(claimed).toEqual(["admin", "organizador"]);
    expect(marked).toEqual(["admin", "organizador"]);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[0][0]).toMatchObject({
      to: adminEmail,
      idempotencyKey: `retrospectiva/${eventId}/admin`,
    });
    expect(send.mock.calls[1][0]).toMatchObject({
      to: organizerEmail,
      idempotencyKey: `retrospectiva/${eventId}/organizador`,
    });
    expect(send.mock.calls[0][0].content.text).toContain("Tarifa do provedor");
    expect(send.mock.calls[1][0].content.text).not.toContain("Tarifa do provedor");
  });

  it("não envia de novo quando o banco já registrou o envio", async () => {
    const admin = client({
      event_wrapped_payload: async () => ({ data: payload, error: null }),
      claim_event_wrapped_email: async () => ({ data: "already_sent", error: null }),
    });
    const result = await sendEventWrapped(admin as never, eventId, "manual", {
      config,
      send,
      organizerEmail: lookup,
    });
    expect(result).toEqual({ status: "already_sent" });
    expect(send).not.toHaveBeenCalled();
    expect(admin.rpc.mock.calls.some(([name]) => name === "mark_event_wrapped_email_sent")).toBe(false);
  });

  it("se o e-mail falha, libera a reivindicação para nova tentativa", async () => {
    send.mockResolvedValue("failed");
    const released: string[] = [];
    const admin = client({
      event_wrapped_payload: async () => ({ data: payload, error: null }),
      claim_event_wrapped_email: async () => ({ data: "claimed", error: null }),
      release_event_wrapped_email: async (args) => {
        released.push(String(args.p_recipient_role));
        return { data: true, error: null };
      },
    });
    const result = await sendEventWrapped(admin as never, eventId, "manual", {
      config,
      send,
      organizerEmail: lookup,
    });
    expect(result).toEqual({ status: "ok", sent: 0, failed: 2, skipped: 0 });
    expect(released).toEqual(["admin", "organizador"]);
    expect(admin.rpc.mock.calls.some(([name]) => name === "mark_event_wrapped_email_sent")).toBe(false);
  });

  it("envio manual recusa evento que ainda não terminou; o cron espera o D+1", async () => {
    const admin = client({
      event_wrapped_payload: async () => ({ data: { ...payload, ended: false, due: false }, error: null }),
    });
    expect(await sendEventWrapped(admin as never, eventId, "manual", { config, send, organizerEmail: lookup })).toEqual({
      status: "not_ended",
    });
    expect(await sendEventWrapped(admin as never, eventId, "cron", { config, send, organizerEmail: lookup })).toEqual({
      status: "not_ended",
    });
    expect(send).not.toHaveBeenCalled();

    const almost = client({
      event_wrapped_payload: async () => ({ data: { ...payload, ended: true, due: false }, error: null }),
      claim_event_wrapped_email: async () => ({ data: "claimed", error: null }),
      mark_event_wrapped_email_sent: async () => ({ data: true, error: null }),
    });
    expect(await sendEventWrapped(almost as never, eventId, "cron", { config, send, organizerEmail: lookup })).toEqual({
      status: "not_ended",
    });
    expect(send).not.toHaveBeenCalled();
    expect(await sendEventWrapped(almost as never, eventId, "manual", { config, send, organizerEmail: lookup })).toEqual({
      status: "ok",
      sent: 2,
      failed: 0,
      skipped: 0,
    });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("o cron percorre só a fila de eventos devidos", async () => {
    const admin = client({
      list_due_event_wrapped: async () => ({ data: [{ event_id: eventId, organizer_id: organizerId }], error: null }),
      event_wrapped_payload: async () => ({ data: payload, error: null }),
      claim_event_wrapped_email: async () => ({ data: "claimed", error: null }),
      mark_event_wrapped_email_sent: async () => ({ data: true, error: null }),
    });
    const result = await runEventWrappedEmails(admin as never, { config, send, organizerEmail: lookup });
    expect(result).toEqual({ status: "ok", events: 1, sent: 2, failed: 0, skipped: 0 });
  });

  it("o reenvio manual não apaga o envio automático e extras recebem só o resumo do organizador", async () => {
    const actorId = "00000000-0000-4000-8000-0000000000bb";
    const extra = "copia@example.com";
    const secret = "conta-destino-secreta";
    const admin = client({
      event_wrapped_payload: async () => ({ data: payload, error: null }),
      event_wrapped_off_platform: async () => ({
        data: [
          {
            kind: "inteira_fora",
            description: `2 inteiras ${secret}`,
            amount_cents: 33_000,
            destination_account: secret,
            note: secret,
          },
        ],
        error: null,
      }),
      event_wrapped_status: async () => ({
        data: {
          event_id: eventId,
          ended: true,
          due: true,
          admin_sent_at: "2026-12-02T12:00:00Z",
          organizador_sent_at: null,
        },
        error: null,
      }),
      log_audit: async () => ({ data: null, error: null }),
    });
    const nonce = "00000000-0000-4000-8000-0000000000cc";
    const result = await resendEventWrapped(
      admin as never,
      eventId,
      ` ${extra}, ${extra}; ${organizerEmail} `,
      actorId,
      { confirmed: true, nonce },
      { config, send, organizerEmail: lookup },
    );
    expect(result).toEqual({ status: "ok", sent: 3, failed: 0, extra: 1 });
    expect(admin.rpc.mock.calls.some(([name]) => name === "claim_event_wrapped_email")).toBe(false);
    expect(admin.rpc.mock.calls.some(([name]) => name === "mark_event_wrapped_email_sent")).toBe(false);
    expect(admin.rpc.mock.calls.some(([name]) => name === "release_event_wrapped_email")).toBe(false);
    const audit = admin.rpc.mock.calls.find(([name]) => name === "log_audit");
    expect(audit?.[1]).toMatchObject({
      p_actor: actorId,
      p_action: "retrospectiva_reenviada",
      p_event_id: eventId,
      p_details: { extra_count: 1 },
    });
    expect(JSON.stringify(audit?.[1])).not.toContain(extra);
    expect(JSON.stringify(audit?.[1])).not.toContain(secret);
    const contents = send.mock.calls.map((call) => call[0]);
    expect(contents.map((item) => item.to)).toEqual([adminEmail, organizerEmail, extra]);
    const extraMail = contents[2];
    expect(extraMail.content.text).toContain("Ingressos pagos fora do site");
    expect(extraMail.content.text).toContain("R$");
    expect(extraMail.content.text).not.toMatch(/taxa|tarifa|provedor|líquida/i);
    expect(extraMail.content.html).not.toContain(secret);
    expect(extraMail.content.text).not.toContain(secret);
    expect(extraMail.idempotencyKey).not.toContain(extra);
    expect(extraMail.idempotencyKey).toMatch(/\/extra\/0$/);
    expect(contents[0].content.text).toContain("Tarifa do provedor");
    expect(contents[0].idempotencyKey).toBe(`retrospectiva/${eventId}/reenvio/${nonce}/admin`);
  });

  it("mais de 5 e-mails extras não envia nem audita", async () => {
    const actorId = "00000000-0000-4000-8000-0000000000bb";
    const admin = client({
      event_wrapped_payload: async () => ({ data: payload, error: null }),
      log_audit: async () => ({ data: null, error: null }),
    });
    const many = ["a@example.com", "b@example.com", "c@example.com", "d@example.com", "e@example.com", "f@example.com"];
    const result = await resendEventWrapped(
      admin as never,
      eventId,
      many,
      actorId,
      { confirmed: true, nonce: "00000000-0000-4000-8000-0000000000cc" },
      { config, send, organizerEmail: lookup },
    );
    expect(result.status).toBe("invalid_extras");
    if (result.status === "invalid_extras") expect(result.error).not.toMatch(/@/);
    expect(send).not.toHaveBeenCalled();
    expect(admin.rpc.mock.calls.some(([name]) => name === "log_audit")).toBe(false);
  });

  it("sem confirmação no servidor o reenvio não sai", async () => {
    const actorId = "00000000-0000-4000-8000-0000000000bb";
    const admin = client({});
    const result = await resendEventWrapped(admin as never, eventId, "", actorId, {
      confirmed: false,
      nonce: "00000000-0000-4000-8000-0000000000cc",
    });
    expect(result).toEqual({ status: "not_confirmed" });
    expect(send).not.toHaveBeenCalled();
    expect(admin.rpc).not.toHaveBeenCalled();
  });

  it("não reenvia se a retrospectiva ainda não foi enviada", async () => {
    const actorId = "00000000-0000-4000-8000-0000000000bb";
    const admin = client({
      event_wrapped_status: async () => ({
        data: { event_id: eventId, ended: true, due: true, admin_sent_at: null, organizador_sent_at: null },
        error: null,
      }),
    });
    const result = await resendEventWrapped(
      admin as never,
      eventId,
      "",
      actorId,
      { confirmed: true, nonce: "00000000-0000-4000-8000-0000000000cc" },
      { config, send, organizerEmail: lookup },
    );
    expect(result).toEqual({ status: "not_sent" });
    expect(send).not.toHaveBeenCalled();
  });

  it("um segundo reenvio do mesmo evento, logo em seguida, não envia de novo", async () => {
    const actorId = "00000000-0000-4000-8000-0000000000bb";
    const admin = client({
      event_wrapped_status: async () => ({
        data: { event_id: eventId, ended: true, due: true, admin_sent_at: "2026-12-02T12:00:00Z", organizador_sent_at: null },
        error: null,
      }),
      event_wrapped_payload: async () => ({ data: payload, error: null }),
      consume_rate_limit: async () => ({ data: false, error: null }),
    });
    const result = await resendEventWrapped(
      admin as never,
      eventId,
      "",
      actorId,
      { confirmed: true, nonce: "00000000-0000-4000-8000-0000000000cd" },
      { config, send, organizerEmail: lookup },
    );
    expect(result).toEqual({ status: "too_soon" });
    expect(send).not.toHaveBeenCalled();
    expect(admin.rpc.mock.calls.some(([name]) => name === "log_audit")).toBe(false);
  });

  it("sem configuração de e-mail não envia", async () => {
    const admin = client({});
    expect(await sendEventWrapped(admin as never, eventId, "manual", { config: null, send, organizerEmail: lookup })).toEqual({
      status: "not_configured",
    });
    expect(send).not.toHaveBeenCalled();
  });
});

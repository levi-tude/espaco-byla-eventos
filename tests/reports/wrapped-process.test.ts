import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { previewEventWrapped, runEventWrappedEmails, sendEventWrapped } from "@/lib/reports/wrapped-process";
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

function client(handlers: Record<string, (args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>>) {
  return {
    rpc: vi.fn(async (name: string, args: Record<string, unknown> = {}) => {
      const handle = handlers[name];
      if (!handle) return { data: null, error: { message: `rpc inesperada: ${name}`, code: "PGRST202" } };
      return handle(args);
    }),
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
    expect(admin.rpc.mock.calls.map(([name]) => name)).toEqual(["event_wrapped_payload"]);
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

  it("sem configuração de e-mail não envia", async () => {
    const admin = client({});
    expect(await sendEventWrapped(admin as never, eventId, "manual", { config: null, send, organizerEmail: lookup })).toEqual({
      status: "not_configured",
    });
    expect(send).not.toHaveBeenCalled();
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ runEventWrappedEmails: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/reports/wrapped-process", () => ({ runEventWrappedEmails: mocks.runEventWrappedEmails }));

import { POST } from "@/app/api/cron/event-wrapped/route";

const secret = "c".repeat(48);

function cronRequest(authorization?: string) {
  return new Request("https://eventos.exemplo/api/cron/event-wrapped", {
    method: "POST",
    headers: authorization ? { authorization } : {},
    body: "{}",
  });
}

describe("POST /api/cron/event-wrapped", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("CRON_SECRET", secret);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("sem CRON_SECRET recusa sempre e não envia nada", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("CRON_SECRET", "");
    for (const auth of [undefined, "Bearer ", "Bearer undefined", `Bearer ${secret}`]) {
      expect((await POST(cronRequest(auth))).status).toBe(401);
    }
    expect(mocks.runEventWrappedEmails).not.toHaveBeenCalled();
  });

  it("segredo ausente ou errado é recusado", async () => {
    for (const auth of [undefined, secret, `Bearer ${secret}x`, `Basic ${secret}`]) {
      expect((await POST(cronRequest(auth))).status).toBe(401);
    }
    expect(mocks.runEventWrappedEmails).not.toHaveBeenCalled();
  });

  it("segredo certo roda os envios e devolve só contagens", async () => {
    mocks.runEventWrappedEmails.mockResolvedValue({ status: "ok", events: 1, sent: 2, failed: 0, skipped: 0 });
    const response = await POST(cronRequest(`Bearer ${secret}`));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true, events: 1, sent: 2, failed: 0, skipped: 0 });
    expect(mocks.runEventWrappedEmails).toHaveBeenCalledTimes(1);
  });

  it("e-mail não configurado responde 503 e falha do banco 500", async () => {
    mocks.runEventWrappedEmails.mockResolvedValueOnce({ status: "not_configured" });
    expect((await POST(cronRequest(`Bearer ${secret}`))).status).toBe(503);
    mocks.runEventWrappedEmails.mockResolvedValueOnce({ status: "error" });
    expect((await POST(cronRequest(`Bearer ${secret}`))).status).toBe(500);
  });
});

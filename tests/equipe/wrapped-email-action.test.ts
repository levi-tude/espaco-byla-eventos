import { readFileSync } from "node:fs";
import path from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  serverRpc: vi.fn(),
  adminRpc: vi.fn(),
  financeRole: vi.fn(),
  preview: vi.fn(),
  send: vi.fn(),
  resend: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("@/lib/supabase/server", () => ({
  createServerClient: async () => ({ auth: { getUser: mocks.getUser }, rpc: mocks.serverRpc }),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({ rpc: mocks.adminRpc }),
}));
vi.mock("@/lib/reports/wrapped-process", () => ({
  previewEventWrapped: mocks.preview,
  sendEventWrapped: mocks.send,
  resendEventWrapped: mocks.resend,
}));

import { previewWrappedEmail, resendWrappedEmail, sendWrappedEmail } from "@/app/equipe/eventos/[id]/relatorio/actions";
import { WRAPPED_ALREADY_SENT, WRAPPED_NOT_ENDED, WRAPPED_RESEND_CONFIRM, WRAPPED_SENT_BOTH } from "@/lib/reports/wrapped-messages";

const eventId = "63f69529-3866-440a-b440-01bf70d92608";
const staffUserId = "00000000-0000-4000-8000-0000000000ff";
const ADMIN_ONLY = "Acesso restrito ao Admin do Espaço.";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getUser.mockResolvedValue({ data: { user: { id: staffUserId } }, error: null });
  mocks.financeRole.mockResolvedValue({ data: "admin", error: null });
  mocks.adminRpc.mockImplementation(async (name: string, args: unknown) =>
    name === "staff_finance_role" ? mocks.financeRole(args) : { data: null, error: { message: "rpc inesperada" } },
  );
  mocks.serverRpc.mockImplementation(async (name: string) =>
    name === "is_staff" ? { data: true, error: null } : { data: null, error: null },
  );
  mocks.preview.mockResolvedValue({
    payload: { ended: true },
    letters: [{ role: "admin", toMasked: "e***@example.com", subject: "Retrospectiva", text: "texto" }],
    warning: null,
  });
  mocks.send.mockResolvedValue({ status: "ok", sent: 2, failed: 0, skipped: 0 });
});

describe("ações da retrospectiva por e-mail", () => {
  it("o arquivo use server não exporta constantes", () => {
    const source = readFileSync(
      path.resolve(__dirname, "../../src/app/equipe/eventos/[id]/relatorio/actions.ts"),
      "utf8",
    );
    expect(source.startsWith('"use server";')).toBe(true);
    expect(source).not.toMatch(/^export const /m);
  });

  it("Admin e a conta do desenvolvedor podem ver o texto e enviar", async () => {
    for (const role of ["admin", "admin_dev"]) {
      mocks.financeRole.mockResolvedValue({ data: role, error: null });
      expect(await previewWrappedEmail(eventId)).toMatchObject({ ok: true });
      expect(await sendWrappedEmail(eventId)).toEqual({
        ok: true,
        data: { sent: 2, failed: 0, skipped: 0, message: WRAPPED_SENT_BOTH },
      });
    }
    expect(mocks.send).toHaveBeenCalledTimes(2);
    expect(mocks.revalidatePath).toHaveBeenCalledWith(`/equipe/eventos/${eventId}/relatorio`);
  });

  it("secretaria não vê o texto nem envia", async () => {
    mocks.financeRole.mockResolvedValue({ data: "secretaria", error: null });
    expect(await previewWrappedEmail(eventId)).toEqual({ ok: false, error: ADMIN_ONLY });
    expect(await sendWrappedEmail(eventId)).toEqual({ ok: false, error: ADMIN_ONLY });
    expect(mocks.preview).not.toHaveBeenCalled();
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("organizador (fora da equipe) e visitante sem login não enviam", async () => {
    mocks.serverRpc.mockImplementation(async (name: string) =>
      name === "is_staff" ? { data: false, error: null } : { data: null, error: null },
    );
    expect((await sendWrappedEmail(eventId)).ok).toBe(false);
    expect(mocks.send).not.toHaveBeenCalled();

    mocks.getUser.mockResolvedValue({ data: { user: null }, error: null });
    expect((await previewWrappedEmail(eventId)).ok).toBe(false);
    expect(mocks.preview).not.toHaveBeenCalled();
  });

  it("evento ainda em curso e reenvio já registrado voltam mensagem clara, sem passar do ponto", async () => {
    mocks.send.mockResolvedValueOnce({ status: "not_ended" });
    expect(await sendWrappedEmail(eventId)).toEqual({ ok: false, error: WRAPPED_NOT_ENDED });
    mocks.send.mockResolvedValueOnce({ status: "already_sent" });
    expect(await sendWrappedEmail(eventId)).toEqual({ ok: false, error: WRAPPED_ALREADY_SENT });
  });

  it("id inválido não chega no processo", async () => {
    expect((await sendWrappedEmail("nao-e-uuid")).ok).toBe(false);
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("reenvio é só admin e admin_dev, e sem confirmação o servidor não chama o envio", async () => {
    const nonce = "00000000-0000-4000-8000-0000000000cc";
    mocks.resend.mockResolvedValue({ status: "ok", sent: 2, failed: 0, extra: 1 });
    for (const role of ["admin", "admin_dev"]) {
      mocks.financeRole.mockResolvedValue({ data: role, error: null });
      const result = await resendWrappedEmail(eventId, "copia@example.com", true, nonce);
      expect(result.ok).toBe(true);
    }
    expect(mocks.send).not.toHaveBeenCalled();
    expect(mocks.resend).toHaveBeenCalledTimes(2);
    expect(mocks.resend).toHaveBeenCalledWith(expect.anything(), eventId, "copia@example.com", staffUserId, {
      confirmed: true,
      nonce,
    });

    mocks.resend.mockClear();
    mocks.financeRole.mockResolvedValue({ data: "admin", error: null });
    expect(await resendWrappedEmail(eventId, "", false, nonce)).toEqual({ ok: false, error: WRAPPED_RESEND_CONFIRM });
    expect(await resendWrappedEmail(eventId, "", true, "nao-e-uuid")).toEqual({ ok: false, error: WRAPPED_RESEND_CONFIRM });
    expect(mocks.resend).not.toHaveBeenCalled();

    mocks.financeRole.mockResolvedValue({ data: "secretaria", error: null });
    expect((await resendWrappedEmail(eventId, "copia@example.com", true, nonce)).ok).toBe(false);
    expect(mocks.resend).not.toHaveBeenCalled();
  });
});

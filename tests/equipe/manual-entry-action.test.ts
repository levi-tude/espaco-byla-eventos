import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  serverRpc: vi.fn(),
  adminRpc: vi.fn(),
  financeRole: vi.fn(),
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

import { addManualEntry } from "@/app/equipe/eventos/[id]/relatorio/actions";

const eventId = "00000000-0000-4000-8000-000000000001";
const sessionId = "00000000-0000-4000-8000-0000000000a1";
const staffUserId = "00000000-0000-4000-8000-0000000000ff";

const ADMIN_ONLY = "Acesso restrito ao Admin do Espaço.";
const DEVELOPER = "A conta do desenvolvedor não pode registrar repasses, ajustes ou contestações.";

const valid = () => ({
  eventId,
  sessionId,
  kind: "meia_fora",
  description: "1 meia na porta",
  amountCents: 2500,
  account: "Pix da conta de teste",
  note: null,
});

function recordCalls() {
  return mocks.serverRpc.mock.calls.filter(([name]) => name === "record_event_manual_entry");
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getUser.mockResolvedValue({ data: { user: { id: staffUserId } }, error: null });
  mocks.financeRole.mockResolvedValue({ data: "admin", error: null });
  mocks.adminRpc.mockImplementation(async (name: string, args: unknown) =>
    name === "staff_finance_role" ? mocks.financeRole(args) : { data: null, error: { message: "rpc inesperada" } },
  );
  mocks.serverRpc.mockImplementation(async (name: string) => {
    if (name === "is_staff") return { data: true, error: null };
    return { data: "00000000-0000-4000-8000-0000000000b1", error: null };
  });
});

describe("addManualEntry", () => {
  it("Admin lança com a sessão dele (nunca service_role) e atualiza as telas do relatório", async () => {
    const result = await addManualEntry(valid());
    expect(result).toEqual({ ok: true, data: undefined });
    expect(recordCalls()).toEqual([
      [
        "record_event_manual_entry",
        {
          p_actor: staffUserId,
          p_event_id: eventId,
          p_session_id: sessionId,
          p_kind: "meia_fora",
          p_description: "1 meia na porta",
          p_amount_cents: 2500,
          p_account: "Pix da conta de teste",
          p_note: null,
        },
      ],
    ]);
    expect(mocks.adminRpc.mock.calls.every(([name]) => name === "staff_finance_role")).toBe(true);
    expect(mocks.revalidatePath).toHaveBeenCalledWith(`/equipe/eventos/${eventId}/relatorio`);
    expect(mocks.revalidatePath).toHaveBeenCalledWith(`/organizador/eventos/${eventId}/relatorio`);
  });

  it("secretaria não lança e nada chega ao banco", async () => {
    mocks.financeRole.mockResolvedValue({ data: "secretaria", error: null });
    expect(await addManualEntry(valid())).toEqual({ ok: false, error: ADMIN_ONLY });
    expect(recordCalls()).toHaveLength(0);
  });

  it("organizador (fora da equipe) não lança", async () => {
    mocks.serverRpc.mockImplementation(async (name: string) => (name === "is_staff" ? { data: false, error: null } : { data: null, error: null }));
    const result = await addManualEntry(valid());
    expect(result.ok).toBe(false);
    expect(recordCalls()).toHaveLength(0);
  });

  it("sem login não lança", async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null }, error: null });
    const result = await addManualEntry(valid());
    expect(result.ok).toBe(false);
    expect(recordCalls()).toHaveLength(0);
  });

  it("a conta do desenvolvedor só lê: não lança", async () => {
    mocks.financeRole.mockResolvedValue({ data: "admin_dev", error: null });
    expect(await addManualEntry(valid())).toEqual({ ok: false, error: DEVELOPER });
    expect(recordCalls()).toHaveLength(0);
  });

  it("dados inválidos voltam com a mensagem e não chamam o banco", async () => {
    const result = await addManualEntry({ ...valid(), amountCents: 0 });
    expect(result).toEqual({ ok: false, error: "Informe um valor válido." });
    expect((await addManualEntry({ ...valid(), kind: "inventado" })).ok).toBe(false);
    expect((await addManualEntry({ ...valid(), eventId: "x" })).ok).toBe(false);
    expect((await addManualEntry("lixo")).ok).toBe(false);
    expect(recordCalls()).toHaveLength(0);
  });

  it("recusa conhecida do banco vira mensagem clara", async () => {
    mocks.serverRpc.mockImplementation(async (name: string) =>
      name === "is_staff"
        ? { data: true, error: null }
        : { data: null, error: { message: "MANUAL_DADOS: Sessão não encontrada neste evento.", code: "P0001" } },
    );
    expect(await addManualEntry(valid())).toEqual({ ok: false, error: "Sessão não encontrada neste evento." });
  });

  it("acesso negado no banco vira mensagem genérica de acesso", async () => {
    mocks.serverRpc.mockImplementation(async (name: string) =>
      name === "is_staff"
        ? { data: true, error: null }
        : { data: null, error: { message: "RELATORIO_ACESSO: Acesso não autorizado.", code: "P0001" } },
    );
    expect(await addManualEntry(valid())).toEqual({ ok: false, error: "Acesso não autorizado." });
  });

  it("erro inesperado do banco não vaza detalhe", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.serverRpc.mockImplementation(async (name: string) =>
      name === "is_staff"
        ? { data: true, error: null }
        : { data: null, error: { message: "relation public.xyz does not exist (detalhe interno)", code: "42P01" } },
    );
    const result = await addManualEntry(valid());
    expect(result).toEqual({ ok: false, error: "Não foi possível lançar o recebimento." });
    expect(JSON.stringify(spy.mock.calls)).not.toContain("detalhe interno");
    spy.mockRestore();
  });
});

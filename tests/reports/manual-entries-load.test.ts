import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { loadEventManualEntries } from "@/lib/reports/load";

const actor = "00000000-0000-4000-8000-0000000000aa";
const eventId = "00000000-0000-4000-8000-0000000000e1";

function client(result: { data: unknown; error: { code?: string; message?: string } | null }) {
  const rpc = vi.fn(async () => result);
  return { rpc, supabase: { rpc } as never };
}

describe("loadEventManualEntries", () => {
  it("chama a função do banco com quem está logado e o evento (sessão do usuário, sem service_role)", async () => {
    const { rpc, supabase } = client({
      data: { full: true, total_cents: 2500, entries: [{ id: "1", kind: "meia_fora", description: "1 meia", amount_cents: 2500, destination_account: "Pix", session_id: null, note: null }] },
      error: null,
    });
    const loaded = await loadEventManualEntries(supabase, actor, eventId);
    expect(rpc).toHaveBeenCalledWith("event_manual_entries_report", { p_actor: actor, p_event_id: eventId });
    expect(loaded?.totalCents).toBe(2500);
    expect(loaded?.entries[0]?.account).toBe("Pix");
  });

  it("sem permissão (secretaria, outro organizador) volta nulo e a seção some", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { supabase } = client({ data: null, error: { code: "P0001", message: "RELATORIO_ACESSO: Acesso não autorizado." } });
    expect(await loadEventManualEntries(supabase, actor, eventId)).toBeNull();
    spy.mockRestore();
  });

  it("migration ainda não aplicada: nulo, sem barulho no log", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { supabase } = client({
      data: null,
      error: { code: "PGRST202", message: "Could not find the function public.event_manual_entries_report in the schema cache" },
    });
    expect(await loadEventManualEntries(supabase, actor, eventId)).toBeNull();
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it("resposta fora do formato: nulo", async () => {
    const { supabase } = client({ data: { qualquer: "coisa" }, error: null });
    expect(await loadEventManualEntries(supabase, actor, eventId)).toBeNull();
  });
});

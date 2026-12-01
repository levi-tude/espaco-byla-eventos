import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { assertOrganizerPixConfigured, readOrganizerPixStatus } from "@/lib/organizer/pix-gate";

const USER_ID = "00000000-0000-4000-8000-0000000000aa";

function session(result: { data: unknown; error: unknown } | Error) {
  const calls: [string, unknown[]][] = [];
  const chain = {
    select: (...args: unknown[]) => (calls.push(["select", args]), chain),
    eq: (...args: unknown[]) => (calls.push(["eq", args]), chain),
    maybeSingle: async () => {
      if (result instanceof Error) throw result;
      return result;
    },
  };
  const client = { from: (table: string) => (calls.push(["from", [table]]), chain) };
  return { client: client as never, calls };
}

describe("pix-gate", () => {
  it("lê só o tipo da chave do próprio perfil, com a sessão do organizador", async () => {
    const { client, calls } = session({ data: { pix_key_type: "cpf" }, error: null });
    expect(await readOrganizerPixStatus(client, USER_ID)).toBe("configurado");
    expect(calls).toEqual([
      ["from", ["organizer_profiles"]],
      ["select", ["pix_key_type"]],
      ["eq", ["user_id", USER_ID]],
    ]);
  });

  it("PIX pendente bloqueia com a mensagem de cadastrar a chave", async () => {
    const { client } = session({ data: { pix_key_type: null }, error: null });
    expect(await readOrganizerPixStatus(client, USER_ID)).toBe("pendente");
    await expect(assertOrganizerPixConfigured(client, USER_ID)).rejects.toThrow(
      "Cadastre sua chave PIX em “Minha conta” antes de enviar o evento para aprovação ou abrir as vendas.",
    );
  });

  it.each([
    ["erro do banco", { data: null, error: { code: "500" } }],
    ["sem perfil", { data: null, error: null }],
    ["exceção", new Error("rede")],
  ])("%s: falha fechada", async (_name, result) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { client } = session(result as never);
    expect(await readOrganizerPixStatus(client, USER_ID)).toBe("desconhecido");
    await expect(assertOrganizerPixConfigured(client, USER_ID)).rejects.toThrow(
      "Não foi possível conferir sua chave PIX agora. Tente de novo.",
    );
  });

  it("PIX cadastrado passa", async () => {
    const { client } = session({ data: { pix_key_type: "aleatoria" }, error: null });
    await expect(assertOrganizerPixConfigured(client, USER_ID)).resolves.toBeUndefined();
  });
});

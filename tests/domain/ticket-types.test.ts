import { describe, expect, it } from "vitest";

import {
  isReservedTypeName,
  normalizeTicketTypes,
  orderItemName,
  ticketTypeLabel,
  ticketTypesErrorMessage,
  unitContentsLabel,
} from "@/lib/domain/ticket-types";

const CUSTOM_ID = "30000000-0000-4000-8000-000000000001";

function custom(overrides: Record<string, unknown> = {}) {
  return {
    preset: null,
    id: null,
    name: "Camarote",
    peoplePerUnit: 1,
    priceCents: 12000,
    maxUnits: null,
    unlockCodeOp: "clear",
    ...overrides,
  };
}

describe("nome do tipo nos ingressos", () => {
  it("pacote mostra o tipo e a categoria", () => {
    expect(ticketTypeLabel("Casadinha", "inteira")).toBe("Casadinha — Inteira");
    expect(ticketTypeLabel("Pacote família", "inteira")).toBe("Pacote família — Inteira");
  });

  it("quando o nome é a própria categoria, mostra só a categoria", () => {
    expect(ticketTypeLabel("Inteira", "inteira")).toBe("Inteira");
    expect(ticketTypeLabel("Meia-entrada", "meia")).toBe("Meia-entrada");
  });

  it("ingresso antigo, sem item de pedido, continua com a categoria", () => {
    expect(ticketTypeLabel(null, "cortesia")).toBe("Bônus");
    expect(ticketTypeLabel(orderItemName(null), "meia")).toBe("Meia-entrada");
  });

  it("cortesia gravada como Cortesia no pedido aparece só como Bônus", () => {
    expect(ticketTypeLabel("Cortesia", "cortesia")).toBe("Bônus");
    expect(ticketTypeLabel("Bônus", "cortesia")).toBe("Bônus");
    expect(unitContentsLabel(1, "cortesia")).toBe("1 ingresso bônus");
  });

  it("lê o nome do item vindo como objeto ou lista", () => {
    expect(orderItemName({ name: "Casadinha" })).toBe("Casadinha");
    expect(orderItemName([{ name: "Casadinha" }])).toBe("Casadinha");
    expect(orderItemName([])).toBeNull();
  });

  it("explica o conteúdo do pacote", () => {
    expect(unitContentsLabel(2, "inteira")).toBe("2 ingressos inteira");
    expect(unitContentsLabel(1, "meia")).toBe("1 ingresso meia-entrada");
  });
});

describe("validação dos tipos do evento", () => {
  it("tipos prontos levam só preço e limite; nome e pessoas vêm do banco", () => {
    expect(
      normalizeTicketTypes([
        { preset: "inteira", priceCents: 5000, maxUnits: null },
        { preset: "casadinha", priceCents: 9000, maxUnits: 20, name: "Outro", peoplePerUnit: 9 },
      ]),
    ).toEqual({
      ok: true,
      items: [
        { preset: "inteira", price_cents: 5000, max_units: null },
        { preset: "casadinha", price_cents: 9000, max_units: 20 },
      ],
    });
  });

  it("tipo novo leva nome, pessoas, preço e limite", () => {
    expect(
      normalizeTicketTypes([custom({ id: CUSTOM_ID, name: "  Mesa  ", peoplePerUnit: 6, maxUnits: 5 })]),
    ).toEqual({
      ok: true,
      items: [
        {
          id: CUSTOM_ID,
          name: "Mesa",
          people_per_unit: 6,
          price_cents: 12000,
          max_units: 5,
          unlock_code_op: "clear",
        },
      ],
    });
  });

  it("código de acesso: set exige hash; keep/clear passam sem hash", () => {
    const hash = "a".repeat(64);
    expect(
      normalizeTicketTypes([
        custom({ unlockCodeOp: "set", unlockCodeHash: hash, unlockCode: "bolsista2026" }),
      ]),
    ).toEqual({
      ok: true,
      items: [
        {
          id: null,
          name: "Camarote",
          people_per_unit: 1,
          price_cents: 12000,
          max_units: null,
          unlock_code_op: "set",
          unlock_code_hash: hash,
        },
      ],
    });
    expect(normalizeTicketTypes([custom({ unlockCodeOp: "set", unlockCode: "ab" })])).toEqual({
      ok: false,
      error: "Informe um código de 6 a 64 caracteres para “Camarote”.",
    });
    expect(normalizeTicketTypes([custom({ unlockCodeOp: "keep" })])).toMatchObject({
      ok: true,
      items: [{ unlock_code_op: "keep" }],
    });
  });

  it("exige pelo menos um tipo marcado", () => {
    expect(normalizeTicketTypes([])).toEqual({
      ok: false,
      error: "Marque pelo menos um tipo de ingresso para vender.",
    });
    expect(normalizeTicketTypes(null)).toMatchObject({ ok: false });
  });

  it("tipo marcado precisa de preço válido", () => {
    for (const priceCents of [0, -100, 10.5, "5000", null]) {
      expect(normalizeTicketTypes([{ preset: "familia", priceCents, maxUnits: null }])).toEqual({
        ok: false,
        error: "Informe um preço válido para “Pacote família”.",
      });
    }
  });

  it("limite é opcional, mas quando informado precisa ser inteiro positivo", () => {
    expect(normalizeTicketTypes([custom({ maxUnits: 0 })])).toEqual({
      ok: false,
      error: "Informe um limite válido para “Camarote” ou deixe em branco.",
    });
    expect(normalizeTicketTypes([custom({ maxUnits: undefined })])).toMatchObject({ ok: true });
  });

  it("tipo novo vale de 1 a 10 pessoas", () => {
    expect(normalizeTicketTypes([custom({ peoplePerUnit: 11 })])).toEqual({
      ok: false,
      error: "Informe de 1 a 10 pessoas para “Camarote”.",
    });
    expect(normalizeTicketTypes([custom({ peoplePerUnit: 0 })])).toMatchObject({ ok: false });
  });

  const allPresets = ["inteira", "meia", "casadinha", "familia"].map((preset) => ({
    preset,
    priceCents: 5000,
    maxUnits: null,
  }));

  it.each(["Inteira", "meia-entrada", "CASADINHA", "Pacote familia", "Pacote Família"])(
    "nome “%s” de tipo pronto à venda não vale para tipo novo",
    (name) => {
      expect(normalizeTicketTypes([custom({ name }), ...allPresets])).toEqual({
        ok: false,
        error: `O nome “${name}” é de um tipo pronto que está à venda. Desmarque o tipo pronto ou use outro nome para o tipo novo.`,
      });
    },
  );

  it.each(["Cortesia", "Bônus", "Bonus"])("nome “%s” nunca vale para tipo novo", (name) => {
    expect(normalizeTicketTypes([custom({ name })])).toMatchObject({ ok: false });
  });

  it("Pacote Família de 5 pessoas vale quando o pronto (4 pessoas) está desmarcado", () => {
    const types = [
      { preset: "inteira", priceCents: 6000, maxUnits: null },
      { preset: "meia", priceCents: 3000, maxUnits: 20 },
      { preset: "casadinha", priceCents: 10000, maxUnits: null },
      custom({ name: "Pacote Família", peoplePerUnit: 5, priceCents: 22500 }),
    ];
    const result = normalizeTicketTypes(types);
    expect(result).toMatchObject({ ok: true });
    expect(result.ok && result.items[3]).toMatchObject({
      name: "Pacote Família",
      people_per_unit: 5,
      price_cents: 22500,
    });
    // Ordem não importa: com o pronto marcado depois, recusa.
    expect(
      normalizeTicketTypes([...types, { preset: "familia", priceCents: 20000, maxUnits: null }]),
    ).toMatchObject({ ok: false });
  });

  it("isReservedTypeName só libera o nome do tipo pronto desmarcado", () => {
    expect(isReservedTypeName("pacote família", ["inteira"])).toBe(false);
    expect(isReservedTypeName("Inteira", ["inteira"])).toBe(true);
    expect(isReservedTypeName("Meia entrada", ["inteira"])).toBe(false);
    expect(isReservedTypeName("Bônus", [])).toBe(true);
    expect(isReservedTypeName("Pacote família")).toBe(true);
    expect(isReservedTypeName("Camarote", [])).toBe(false);
  });

  it("recusa tipo pronto repetido, preset desconhecido, nome repetido e id adulterado", () => {
    const inteira = { preset: "inteira", priceCents: 5000, maxUnits: null };
    expect(normalizeTicketTypes([inteira, inteira])).toMatchObject({ ok: false });
    expect(normalizeTicketTypes([{ ...inteira, preset: "vip" }])).toMatchObject({ ok: false });
    expect(normalizeTicketTypes([custom(), custom({ name: "camarote" })])).toEqual({
      ok: false,
      error: "Há dois tipos com o nome “camarote”.",
    });
    expect(normalizeTicketTypes([custom({ id: "1; drop table" })])).toMatchObject({ ok: false });
    expect(
      normalizeTicketTypes([custom({ id: CUSTOM_ID }), custom({ id: CUSTOM_ID, name: "Mesa" })]),
    ).toMatchObject({ ok: false });
  });

  it("no máximo 20 tipos", () => {
    const many = Array.from({ length: 21 }, (_, i) => custom({ name: `Tipo ${i}` }));
    expect(normalizeTicketTypes(many)).toEqual({
      ok: false,
      error: "Cadastre no máximo 20 tipos de ingresso.",
    });
  });
});

describe("erros do banco ao salvar tipos", () => {
  it("traduz cada recusa para a equipe", () => {
    expect(ticketTypesErrorMessage("TIPOS_PESSOAS_COM_VENDAS:Mesa")).toBe(
      "“Mesa” já tem vendas, então o número de pessoas não pode mudar. Crie um tipo novo se precisar.",
    );
    expect(ticketTypesErrorMessage("TIPOS_LIMITE_MENOR:7:Casadinha")).toBe(
      "O limite de “Casadinha” não pode ser menor que 7 (já vendidos ou reservados).",
    );
    expect(ticketTypesErrorMessage("TIPOS_CODIGO_COM_VENDAS:Projeto capacitação")).toContain(
      "“Projeto capacitação” já tem vendas, então não dá para ligar ou desligar o código",
    );
    expect(ticketTypesErrorMessage("TIPOS_CODIGO_SEM_LIMITE:Bolsista")).toContain(
      "Informe o limite de “Bolsista” em cada sessão",
    );
    expect(ticketTypesErrorMessage("TIPOS_NOME_RESERVADO:Inteira")).toBe(
      "O nome “Inteira” é de um tipo pronto que está à venda. Desmarque o tipo pronto ou use outro nome para o tipo novo.",
    );
    expect(ticketTypesErrorMessage("TIPOS_NOME_RESERVADO:Cortesia")).toContain("é reservado");
    expect(ticketTypesErrorMessage("TIPOS_DESATUALIZADO")).toContain("Recarregue a página");
    expect(ticketTypesErrorMessage("TIPOS_OUTRO")).toBe(
      "Confira os tipos de ingresso e tente de novo.",
    );
  });

  it("ignora erros que não são do editor de tipos", () => {
    expect(ticketTypesErrorMessage("CAPACIDADE_MENOR:10")).toBeNull();
    expect(ticketTypesErrorMessage(undefined)).toBeNull();
  });
});

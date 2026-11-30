import { describe, expect, it } from "vitest";

import type { SessionDraft } from "@/components/equipe/session-drafts";
import type { TicketTypesState } from "@/components/equipe/TicketTypesEditor";
import {
  clearEventFormDraft,
  EVENT_FORM_DRAFT_TTL_MS,
  eventFormDraftKey,
  type EventFormDraftFields,
  mergeDraftSessionsWithSaved,
  parseEventFormDraft,
  readEventFormDraft,
  rekeyRestoredDraft,
  writeEventFormDraft,
} from "@/lib/events/form-draft";

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
  };
}

const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const EVENT_ID = "00000000-0000-4000-8000-000000000001";
const SESSION_ID = "11111111-1111-4111-8111-111111111111";
const NOW = Date.parse("2026-11-30T15:00:00Z");

function ticketTypes(unlockCodeDraft = ""): TicketTypesState {
  return {
    presets: {
      inteira: { checked: true },
      meia: { checked: true },
      casadinha: { checked: false },
      familia: { checked: false },
    },
    customs: [
      {
        key: "novo-1",
        id: null,
        name: "Aluno",
        peoplePerUnit: 1,
        requiresCode: true,
        hasUnlockCode: false,
        unlockCodeDraft,
      },
    ],
  };
}

function session(overrides: Partial<SessionDraft> = {}): SessionDraft {
  return {
    key: "sessao-nova-1",
    id: null,
    name: "",
    startsAt: "2026-12-12T19:00",
    endsAt: "",
    capacity: "120",
    inteiraQuota: "",
    meiaQuota: "",
    prices: {
      "preset:inteira": { onSale: true, price: "60,00", maxUnits: "" },
      "preset:meia": { onSale: true, price: "30,00", maxUnits: "" },
      "custom:novo-1": { onSale: true, price: "20,00", maxUnits: "10" },
    },
    saved: null,
    ...overrides,
  };
}

function fields(overrides: Partial<EventFormDraftFields> = {}): EventFormDraftFields {
  return {
    name: "A Loja Mágica de Brinquedos",
    venue: "Espaço Byla",
    description: "Toda criança acredita...\n\nSegundo parágrafo.",
    ticketTypes: ticketTypes(),
    sessions: [session(), session({ key: "sessao-nova-2", startsAt: "2026-12-12T21:00" })],
    coverImageUrl: "https://proj.supabase.co/storage/v1/object/public/event-media/covers/capa.webp",
    coverNeedsReselect: false,
    accessCodeNeedsReselect: false,
    ...overrides,
  };
}

describe("rascunho do formulário de evento", () => {
  it("grava e lê de volta todos os campos, sessões e tipos", () => {
    const storage = memoryStorage();
    writeEventFormDraft(storage, USER_A, "new", fields(), NOW);
    const draft = readEventFormDraft(storage, USER_A, "new", NOW + 1000);
    expect(draft).not.toBeNull();
    expect(draft).toMatchObject({
      name: "A Loja Mágica de Brinquedos",
      venue: "Espaço Byla",
      description: "Toda criança acredita...\n\nSegundo parágrafo.",
      coverImageUrl: fields().coverImageUrl,
      savedAt: NOW,
    });
    expect(draft!.sessions).toHaveLength(2);
    expect(draft!.sessions[1].startsAt).toBe("2026-12-12T21:00");
    expect(draft!.sessions[0].prices["custom:novo-1"]).toEqual({ onSale: true, price: "20,00", maxUnits: "10" });
    expect(draft!.ticketTypes.customs[0]).toMatchObject({ name: "Aluno", requiresCode: true });
  });

  it("separa por usuário: outra conta no mesmo navegador não vê o rascunho", () => {
    const storage = memoryStorage();
    writeEventFormDraft(storage, USER_A, "new", fields(), NOW);
    expect(readEventFormDraft(storage, USER_B, "new", NOW)).toBeNull();
    expect(eventFormDraftKey(USER_A, "new")).not.toBe(eventFormDraftKey(USER_B, "new"));
  });

  it("separa evento novo de cada evento editado", () => {
    const storage = memoryStorage();
    writeEventFormDraft(storage, USER_A, EVENT_ID, fields({ name: "Editado" }), NOW);
    expect(readEventFormDraft(storage, USER_A, "new", NOW)).toBeNull();
    expect(readEventFormDraft(storage, USER_A, EVENT_ID, NOW)?.name).toBe("Editado");
  });

  it("sem usuário válido não grava nada", () => {
    const storage = memoryStorage();
    writeEventFormDraft(storage, "", "new", fields(), NOW);
    writeEventFormDraft(storage, "nao-e-uuid", "new", fields(), NOW);
    writeEventFormDraft(storage, USER_A, "../outro", fields(), NOW);
    expect(storage.data.size).toBe(0);
  });

  it("nunca guarda o código de acesso digitado e avisa para digitar de novo", () => {
    const storage = memoryStorage();
    writeEventFormDraft(storage, USER_A, "new", fields({ ticketTypes: ticketTypes("segredo123") }), NOW);
    const raw = [...storage.data.values()].join("");
    expect(raw).not.toContain("segredo123");
    const draft = readEventFormDraft(storage, USER_A, "new", NOW);
    expect(draft!.ticketTypes.customs[0].unlockCodeDraft).toBe("");
    expect(draft!.accessCodeNeedsReselect).toBe(true);
  });

  it("descarta rascunho com mais de 7 dias e apaga do navegador", () => {
    const storage = memoryStorage();
    writeEventFormDraft(storage, USER_A, "new", fields(), NOW);
    expect(readEventFormDraft(storage, USER_A, "new", NOW + EVENT_FORM_DRAFT_TTL_MS - 1)).not.toBeNull();
    expect(readEventFormDraft(storage, USER_A, "new", NOW + EVENT_FORM_DRAFT_TTL_MS + 1)).toBeNull();
    expect(storage.data.size).toBe(0);
  });

  it("ignora conteúdo inválido, versão errada e capa que não é http(s)", () => {
    expect(parseEventFormDraft("{quebrado", NOW)).toBeNull();
    expect(parseEventFormDraft(JSON.stringify({ version: 99, savedAt: NOW }), NOW)).toBeNull();
    const raw = JSON.stringify({ version: 1, savedAt: NOW, ...fields({ coverImageUrl: "javascript:alert(1)" }) });
    expect(parseEventFormDraft(raw, NOW)?.coverImageUrl).toBe("");
  });

  it("guarda o aviso de capa que precisa ser escolhida de novo", () => {
    const storage = memoryStorage();
    writeEventFormDraft(storage, USER_A, "new", fields({ coverImageUrl: "", coverNeedsReselect: true }), NOW);
    expect(readEventFormDraft(storage, USER_A, "new", NOW)?.coverNeedsReselect).toBe(true);
  });

  it("limpar apaga só o rascunho daquela conta e modo", () => {
    const storage = memoryStorage();
    writeEventFormDraft(storage, USER_A, "new", fields(), NOW);
    writeEventFormDraft(storage, USER_B, "new", fields(), NOW);
    clearEventFormDraft(storage, USER_A, "new");
    expect(readEventFormDraft(storage, USER_A, "new", NOW)).toBeNull();
    expect(readEventFormDraft(storage, USER_B, "new", NOW)).not.toBeNull();
  });

  it("ao restaurar, troca chaves novas sem perder o preço do tipo personalizado", () => {
    let seq = 0;
    const result = rekeyRestoredDraft(fields(), (prefix) => `${prefix}-${++seq}`);
    const newKey = result.ticketTypes.customs[0].key;
    expect(newKey).not.toBe("novo-1");
    expect(result.sessions[0].key).not.toBe("sessao-nova-1");
    expect(result.sessions[0].prices[`custom:${newKey}`]?.price).toBe("20,00");
    expect(result.sessions[0].prices["custom:novo-1"]).toBeUndefined();
  });

  it("na edição, vendas e travas vêm do banco, não do rascunho", () => {
    const fromDb = session({
      key: SESSION_ID,
      id: SESSION_ID,
      saved: { sold: 5, occupied: 5, hasOrders: true, liveOrders: true, paidOrders: 3, startsAt: "x", endsAt: "" },
      locked: { fields: ["horario"], capacity: 120, onSaleKeys: [] },
    });
    const fromDraft = session({ key: SESSION_ID, id: SESSION_ID, capacity: "150", saved: null, locked: undefined });
    const gone = session({ key: "22222222-2222-4222-8222-222222222222", id: "22222222-2222-4222-8222-222222222222" });
    const merged = mergeDraftSessionsWithSaved([fromDraft, gone], [fromDb]);
    expect(merged[0]).toMatchObject({ capacity: "150", saved: fromDb.saved, locked: fromDb.locked });
    expect(merged[1]).toMatchObject({ id: null, saved: null });
  });
});

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({
  default: ({ children, href }: { children: unknown; href: string }) => createElement("a", { href }, children as never),
}));

import { EventReportScreen } from "@/components/reports/EventReportScreen";
import { formatMoney } from "@/lib/domain/service-fee";
import { buildEventReportCsv } from "@/lib/reports/csv";
import {
  MANUAL_KIND_LABEL,
  MANUAL_KINDS,
  buildManualView,
  normalizeManualInput,
  parseManualEntries,
  type ManualEntries,
} from "@/lib/reports/manual-entries";
import {
  buildReportView,
  type AdminFinance,
  type EventReport,
  type OrganizerFinance,
  type ReportSession,
} from "@/lib/reports/model";

const ACCOUNT = "Pix da conta de teste";
const EVENT = "11111111-1111-4111-8111-111111111111";
const S17 = "22222222-2222-4222-8222-222222222217";
const S19 = "22222222-2222-4222-8222-222222222219";

function session(id: string, startsAt: string): ReportSession {
  return {
    id,
    name: null,
    startsAt,
    endsAt: "2026-11-28T23:00:00Z",
    status: "ativa",
    capacity: 70,
    occupied: 10,
    training: 0,
    present: 5,
    presentTraining: 0,
    noShow: null,
    noShowTraining: null,
    buckets: { inteira: 10, casadinha: 0, familia: 0, meia: 0, bonus: 0, capacitacao: 0 },
    casadinhaUnits: 0,
    familiaUnits: 0,
    heldTickets: 0,
    pendingActiveOrders: 0,
    pendingExpiredOrders: 0,
    pendingExpiredTickets: 0,
    cancelledTickets: 0,
    refundedTickets: 0,
    refundsOpen: 0,
    refundsDone: 0,
    meia: { ok: 0, diff: 0, refused: 0, unmarked: 0 },
    payments: { pix: 5, card: 5, other: 0, bonus: 0 },
    daily: [],
    arrival: [],
  };
}

const report: EventReport = {
  generatedAt: "2026-11-28T15:30:00Z",
  live: false,
  sessions: [session(S17, "2026-11-28T20:00:00Z"), session(S19, "2026-11-28T22:00:00Z")],
};

const admin: AdminFinance = {
  clientPaidCents: 249_971,
  organizerCents: 235_000,
  grossFeeCents: 14_971,
  providerFeeCents: 4_406,
  netFeeCents: 10_565,
  feesPendingOrders: 0,
  organizerSoldCents: 237_500,
  organizerRefundedCents: 2_500,
  refundedOrders: 1,
  refundedClientCents: 2_639,
  refundedFeeCents: 139,
  providerFeeOnRefundsCents: 26,
  refundsChecked: 1,
  contestedOrders: 0,
  contestedCents: 0,
  payingOrders: 43,
  payingPeople: 73,
  organizerPaidOutCents: 0,
  organizerBalanceCents: 235_000,
  feePaidOutCents: 0,
  feeBalanceCents: 10_565,
  payoutDueDate: "2026-12-04",
  feeDueDate: "2026-11-29",
  sessions: [
    { id: S17, ticketCents: 127_500, pendingActiveCents: 0, pendingExpiredCents: 0 },
    { id: S19, ticketCents: 107_500, pendingActiveCents: 0, pendingExpiredCents: 0 },
  ],
  daily: [{ day: "2026-11-28", ticketCents: 235_000 }],
};

const organizer: OrganizerFinance = {
  ticketsSoldCents: 237_500,
  refundedCents: 2_500,
  refundedOrders: 1,
  youReceiveCents: 235_000,
  serviceFeeCents: 14_971,
  clientPaidCents: 249_971,
  paidOutCents: 0,
  balanceCents: 235_000,
  payoutDueDate: "2026-12-04",
  contestedOrders: 0,
  contestedCents: 0,
  sessions: [
    { id: S17, ticketCents: 127_500 },
    { id: S19, ticketCents: 107_500 },
  ],
  daily: [{ day: "2026-11-28", ticketCents: 235_000 }],
};

const labels = new Map([
  [S17, "17h"],
  [S19, "19h"],
]);

/** Como a função do banco devolve (JSON). `full` só para Admin. */
function dbJson(full: boolean) {
  const row = (n: number, kind: string, sessionId: string | null, description: string, cents: number, note: string | null) => ({
    id: `00000000-0000-4000-8000-00000000000${n}`,
    session_id: sessionId,
    kind,
    description,
    amount_cents: cents,
    note,
    created_at: `2026-11-28T21:0${n}:00Z`,
    ...(full ? { destination_account: ACCOUNT } : {}),
  });
  return {
    full,
    total_cents: 15_000,
    entries: [
      row(1, "diferenca_meia", S17, "Cliente A, diferença da meia", 2500, "Pagou a diferença na porta."),
      row(2, "meia_fora", S17, "Cliente B, 1 meia para o filho", 2500, null),
      row(3, "meia_fora", S17, "1 meia (nome não informado)", 2500, "Sem ingresso no site."),
      row(4, "meia_fora", S19, "1 meia (nome não informado)", 2500, null),
      row(5, "meia_fora", S19, "1 meia (nome não informado)", 2500, null),
      row(6, "meia_fora", null, "1 meia (nome não informado)", 2500, null),
    ],
  };
}

function render(view: ReturnType<typeof buildReportView>, extra: { printMode?: boolean; manualAction?: unknown } = {}) {
  return renderToStaticMarkup(
    createElement(EventReportScreen, {
      eventName: "Cápsulas do Tempo",
      whenLabel: "Sábado, 28 de novembro",
      view,
      updatedLabel: "12h30",
      sessionLinks: [],
      csvHref: "/csv",
      printHref: "/imprimir",
      backHref: "/voltar",
      backLabel: "Voltar",
      ...extra,
    } as never),
  );
}

const adminManual = parseManualEntries(dbJson(true)) as ManualEntries;
const ownerManual = parseManualEntries(dbJson(false)) as ManualEntries;

describe("leitura do recebido fora da plataforma", () => {
  it("lê as linhas do banco e soma o total", () => {
    expect(adminManual.entries).toHaveLength(6);
    expect(adminManual.totalCents).toBe(15_000);
    expect(adminManual.full).toBe(true);
    expect(adminManual.entries[0]?.account).toBe(ACCOUNT);
  });

  it("o parser não copia a conta de destino quando a função não é do Admin, nem se ela aparecer", () => {
    const leaked = parseManualEntries({
      ...dbJson(false),
      entries: dbJson(true).entries,
    });
    expect(leaked?.full).toBe(false);
    expect(leaked?.entries.every((entry) => entry.account === null)).toBe(true);
    expect(JSON.stringify(leaked)).not.toContain(ACCOUNT);
  });

  it("descarta linhas inválidas e dado que não é da função", () => {
    expect(parseManualEntries(null)).toBeNull();
    expect(parseManualEntries({ full: true })).toBeNull();
    const parsed = parseManualEntries({
      full: true,
      entries: [{ id: "x", kind: "inventado", description: "a b c", amount_cents: 100 }, "lixo", null],
    });
    expect(parsed?.entries).toEqual([]);
  });
});

describe("seção no relatório, por papel", () => {
  it("Admin vê as 6 linhas com a conta de destino, o total e o total geral separados", () => {
    const view = buildReportView({ money: "full", report, admin, organizer: null, sessionId: null, sessionLabels: labels, manual: adminManual });
    expect(view.manual?.rows).toHaveLength(6);
    expect(view.manual?.showAccount).toBe(true);
    expect(view.manual?.rows[0]?.account).toBe(ACCOUNT);
    expect(view.manual?.total).toBe(formatMoney(15_000));
    expect(view.manual?.platform).toBe(formatMoney(249_971));
    expect(view.manual?.grand).toBe(formatMoney(249_971 + 15_000));
    expect(view.manual?.rows.map((row) => row.sessionLabel)).toEqual([
      "17h",
      "17h",
      "17h",
      "19h",
      "19h",
      "Sessão não informada",
    ]);
    expect(view.manual?.rows[0]?.kindLabel).toBe("Diferença de meia");
    expect(view.manual?.rows[1]?.kindLabel).toBe("Meia vendida fora");
  });

  it("não mexe no financeiro da plataforma: repasse, taxa e tarifa ficam como estavam", () => {
    const before = buildReportView({ money: "full", report, admin, organizer: null, sessionId: null, sessionLabels: labels });
    const after = buildReportView({ money: "full", report, admin, organizer: null, sessionId: null, sessionLabels: labels, manual: adminManual });
    expect(after.split).toEqual(before.split);
    expect(after.cards).toEqual(before.cards);
    expect(after.refundRows).toEqual(before.refundRows);
    expect(after.simpleLines).toEqual(before.simpleLines);
    expect(after.daily).toEqual(before.daily);
    expect(after.split?.organizerCents).toBe(235_000);
    expect(after.split?.netCents).toBe(10_565);
    expect(after.split?.providerCents).toBe(4_406);
  });

  it("dono do evento vê linhas e totais, sem a conta de destino", () => {
    const view = buildReportView({ money: "simple", report, admin: null, organizer, sessionId: null, sessionLabels: labels, manual: ownerManual });
    expect(view.manual?.rows).toHaveLength(6);
    expect(view.manual?.showAccount).toBe(false);
    expect(view.manual?.rows.every((row) => row.account === null)).toBe(true);
    expect(view.manual?.total).toBe(formatMoney(15_000));
    expect(JSON.stringify(view.manual)).not.toContain(ACCOUNT);
    const html = render(view);
    expect(html).toContain("Recebido fora da plataforma");
    expect(html).not.toContain(ACCOUNT);
    expect(html).not.toContain("Conta de destino");
    expect(html).not.toMatch(/tarifa|taxa líquida/i);
  });

  it("mesmo que a função devolvesse a conta para o dono, a tela do dono não mostra", () => {
    const view = buildReportView({
      money: "simple",
      report,
      admin: null,
      organizer,
      sessionId: null,
      sessionLabels: labels,
      manual: { ...adminManual, full: true },
    });
    expect(view.manual?.showAccount).toBe(false);
    expect(view.manual?.rows.every((row) => row.account === null)).toBe(true);
    expect(render(view)).not.toContain(ACCOUNT);
    expect(buildEventReportCsv(view, "Evento")).not.toContain(ACCOUNT);
  });

  it("secretaria (sem dinheiro) não vê a seção, mesmo que o dado chegasse", () => {
    const view = buildReportView({ money: "none", report, admin: null, organizer: null, sessionId: null, sessionLabels: labels, manual: adminManual });
    expect(view.manual).toBeNull();
    const html = render(view);
    expect(html).not.toContain("Recebido fora da plataforma");
    expect(html).not.toContain(ACCOUNT);
    expect(buildEventReportCsv(view, "Evento")).not.toMatch(/fora da plataforma|Conta de destino/);
  });

  it("sem lançamentos: o Admin vê a seção vazia (é onde lança); o dono não vê nada", () => {
    const empty: ManualEntries = { full: true, totalCents: 0, entries: [] };
    const forAdmin = buildReportView({ money: "full", report, admin, organizer: null, sessionId: null, sessionLabels: labels, manual: empty });
    expect(forAdmin.manual?.rows).toEqual([]);
    expect(render(forAdmin)).toContain("Nenhum recebimento fora da plataforma lançado");
    const forOwner = buildReportView({ money: "simple", report, admin: null, organizer, sessionId: null, sessionLabels: labels, manual: { ...empty, full: false } });
    expect(forOwner.manual).toBeNull();
  });

  it("sem a função no banco (manual nulo) o relatório segue igual", () => {
    const view = buildReportView({ money: "full", report, admin, organizer: null, sessionId: null, sessionLabels: labels, manual: null });
    expect(view.manual).toBeNull();
    expect(render(view)).not.toContain("Recebido fora da plataforma");
  });

  it("se o financeiro da plataforma não carregou, mostra o total de fora sem inventar o total geral", () => {
    const view = buildManualView({ manual: adminManual, allowAccount: true, platformCents: null, sessionLabels: labels });
    expect(view.platform).toBeNull();
    expect(view.grand).toBeNull();
    expect(view.total).toBe(formatMoney(15_000));
  });

  it("filtrar por sessão não muda o recebido fora (é do evento todo)", () => {
    const view = buildReportView({ money: "full", report, admin, organizer: null, sessionId: S17, sessionLabels: labels, manual: adminManual });
    expect(view.manual?.rows).toHaveLength(6);
    expect(view.scopedNote).toMatch(/financeiro detalhado continua o do evento inteiro/);
  });
});

describe("tela e impressão", () => {
  const view = buildReportView({ money: "full", report, admin, organizer: null, sessionId: null, sessionLabels: labels, manual: adminManual });

  it("mostra a explicação, a tabela, o total e o total geral", () => {
    const html = render(view);
    expect(html).toContain("Recebido fora da plataforma");
    expect(html).toContain("não passou pelo Mercado Pago");
    expect(html).toContain("não entra no repasse nem na taxa de serviço");
    expect(html).toContain("Conta de destino");
    expect(html).toContain(ACCOUNT);
    expect(html).toContain("Total recebido fora da plataforma");
    expect(html).toContain("Recebido na plataforma (Mercado Pago)");
    expect(html).toContain("Total geral do evento");
    expect(html).toContain(formatMoney(15_000));
    expect(html).toContain("Sessão não informada");
  });

  it("o botão de lançar aparece na tela e some na impressão", () => {
    const button = createElement("button", { id: "lancar" }, "Lançar recebimento");
    expect(render(view, { manualAction: button })).toContain('id="lancar"');
    expect(render(view, { manualAction: button, printMode: true })).not.toContain('id="lancar"');
  });
});

describe("planilha", () => {
  it("do Admin: bloco com a conta de destino, total, plataforma e total geral", () => {
    const view = buildReportView({ money: "full", report, admin, organizer: null, sessionId: null, sessionLabels: labels, manual: adminManual });
    const csv = buildEventReportCsv(view, "Cápsulas do Tempo");
    expect(csv).toContain("Recebido fora da plataforma");
    expect(csv).toContain("Descrição;Sessão;Tipo;Valor (R$);Conta de destino;Observação");
    expect(csv).toContain(`Cliente A, diferença da meia;17h;Diferença de meia;25,00;${ACCOUNT};Pagou a diferença na porta.`);
    expect(csv).toContain("Total recebido fora da plataforma (R$);150,00");
    expect(csv).toContain("Recebido na plataforma (R$);2499,71");
    expect(csv).toContain("Total geral (R$);2649,71");
    expect(csv).toContain("Sessão não informada");
  });

  it("do dono: sem a coluna e sem o valor da conta de destino", () => {
    const view = buildReportView({ money: "simple", report, admin: null, organizer, sessionId: null, sessionLabels: labels, manual: ownerManual });
    const csv = buildEventReportCsv(view, "Cápsulas do Tempo");
    expect(csv).toContain("Descrição;Sessão;Tipo;Valor (R$);Observação");
    expect(csv).not.toContain("Conta de destino");
    expect(csv).not.toContain(ACCOUNT);
    expect(csv).toContain("Total recebido fora da plataforma (R$);150,00");
    expect(csv).not.toMatch(/tarifa|líquida|e-mail|telefone|@/i);
  });

  it("texto que começa com sinal de fórmula não vira fórmula no Excel", () => {
    const manual: ManualEntries = {
      full: true,
      totalCents: 100,
      entries: [{ id: "1", sessionId: null, kind: "meia_fora", description: "=SOMA(A1)", amountCents: 100, account: "+55 conta", note: "-1", quantity: null, paymentMethod: null }],
    };
    const view = buildReportView({ money: "full", report, admin, organizer: null, sessionId: null, sessionLabels: labels, manual });
    const csv = buildEventReportCsv(view, "Evento");
    expect(csv).toContain("'=SOMA(A1)");
    expect(csv).toContain("'+55 conta");
    expect(csv).toContain("'-1");
  });
});

describe("validação do lançamento (mesmas regras do banco)", () => {
  const base = {
    eventId: EVENT,
    sessionId: S17,
    kind: "meia_fora",
    description: "1 meia na porta",
    amountCents: 2500,
    account: "Pix da conta de teste",
    note: null,
  };

  it("o formulário oferece Inteira vendida fora ao lado de Meia vendida fora", () => {
    expect(MANUAL_KINDS).toEqual(["diferenca_meia", "meia_fora", "inteira_fora", "correcao"]);
    expect(MANUAL_KIND_LABEL.meia_fora).toBe("Meia vendida fora");
    expect(MANUAL_KIND_LABEL.inteira_fora).toBe("Inteira vendida fora");
    const form = readFileSync(join(__dirname, "..", "..", "src/components/reports/ManualEntryButton.tsx"), "utf8");
    expect(form).toContain("MANUAL_KINDS.map");
    expect(form).toContain("MANUAL_KIND_LABEL[option]");
  });

  it("aceita inteira vendida fora com as mesmas regras de valor", () => {
    const parsed = normalizeManualInput({ ...base, kind: "inteira_fora", description: "1 inteira na porta" });
    expect(parsed).toMatchObject({ ok: true, value: { kind: "inteira_fora", description: "1 inteira na porta" } });
  });

  it("aceita o lançamento normal e limpa os espaços", () => {
    const parsed = normalizeManualInput({ ...base, description: "  1 meia na porta  ", note: "  ok  " });
    expect(parsed).toEqual({
      ok: true,
      value: { ...base, description: "1 meia na porta", note: "ok" },
    });
  });

  it("sessão vazia vira 'não informada'", () => {
    expect(normalizeManualInput({ ...base, sessionId: "" })).toMatchObject({ ok: true, value: { sessionId: null } });
  });

  it("recusa valor zero, negativo fora da correção, texto e valor gigante", () => {
    for (const amountCents of [0, -100, 1.5, "25", Number.NaN, 10_000_001]) {
      expect(normalizeManualInput({ ...base, amountCents })).toMatchObject({ ok: false });
    }
  });

  it("correção aceita valor negativo, mas exige motivo", () => {
    expect(normalizeManualInput({ ...base, kind: "correcao", amountCents: -2500, note: null })).toMatchObject({ ok: false });
    expect(normalizeManualInput({ ...base, kind: "correcao", amountCents: -2500, note: "abc" })).toMatchObject({ ok: false });
    expect(normalizeManualInput({ ...base, kind: "correcao", amountCents: -2500, note: "lançado em duplicidade" })).toMatchObject({ ok: true });
    expect(normalizeManualInput({ ...base, kind: "correcao", amountCents: 0, note: "lançado em duplicidade" })).toMatchObject({ ok: false });
  });

  it("recusa tipo, evento, sessão, descrição e conta inválidos", () => {
    expect(normalizeManualInput({ ...base, kind: "inventado" })).toMatchObject({ ok: false });
    expect(normalizeManualInput({ ...base, eventId: "x" })).toMatchObject({ ok: false });
    expect(normalizeManualInput({ ...base, sessionId: "x" })).toMatchObject({ ok: false });
    expect(normalizeManualInput({ ...base, description: "ab" })).toMatchObject({ ok: false });
    expect(normalizeManualInput({ ...base, description: "a\nb c" })).toMatchObject({ ok: false });
    expect(normalizeManualInput({ ...base, description: "x".repeat(141) })).toMatchObject({ ok: false });
    expect(normalizeManualInput({ ...base, account: "" })).toMatchObject({ ok: false });
    expect(normalizeManualInput({ ...base, account: "y".repeat(61) })).toMatchObject({ ok: false });
    expect(normalizeManualInput({ ...base, note: "z".repeat(301) })).toMatchObject({ ok: false });
    expect(normalizeManualInput(null)).toMatchObject({ ok: false });
  });
});

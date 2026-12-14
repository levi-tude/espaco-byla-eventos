import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { formatMoney } from "@/lib/domain/service-fee";
import { buildCloseModel, buildWrappedClose, firstNameOnly, summarizeOffPlatform } from "@/lib/reports/close-dashboard";
import type { ManualEntries } from "@/lib/reports/manual-entries";
import { buildReportView, type AdminFinance, type EventReport, type OrganizerFinance, type ReportSession } from "@/lib/reports/model";

const FEE = 14_971;
const CLIENT_PAID = 249_971;
const PROVIDER = 4_406;
const NET = 10_565;
const RECEIVE = 235_000;
const PHONE = "71992750807";
const EMAIL = "ana.souza@example.com";
const ACCOUNT = "pix ana.souza@example.com";

function session(partial: Partial<ReportSession> & Pick<ReportSession, "id">): ReportSession {
  return {
    name: null,
    startsAt: "2026-11-28T20:00:00Z",
    endsAt: "2026-11-28T22:00:00Z",
    status: "ativa",
    capacity: 70,
    occupied: 42,
    training: 1,
    present: 30,
    presentTraining: 0,
    noShow: 12,
    noShowTraining: 1,
    buckets: { inteira: 7, casadinha: 10, familia: 0, meia: 20, bonus: 5, capacitacao: 1 },
    casadinhaUnits: 5,
    familiaUnits: 0,
    heldTickets: 0,
    pendingActiveOrders: 0,
    pendingExpiredOrders: 0,
    pendingExpiredTickets: 0,
    cancelledTickets: 0,
    refundedTickets: 0,
    refundsOpen: 0,
    refundsDone: 0,
    meia: { ok: 18, diff: 1, refused: 0, unmarked: 0 },
    payments: { pix: 20, card: 2, other: 0, bonus: 5 },
    daily: [],
    arrival: [],
    ...partial,
  };
}

const report: EventReport = {
  generatedAt: "2026-11-28T15:30:00Z",
  live: false,
  sessions: [
    session({ id: "s17" }),
    session({
      id: "s19",
      startsAt: "2026-11-28T22:00:00Z",
      occupied: 36,
      present: 20,
      buckets: { inteira: 2, casadinha: 10, familia: 0, meia: 20, bonus: 4, capacitacao: 3 },
    }),
  ],
};

const admin: AdminFinance = {
  clientPaidCents: CLIENT_PAID,
  organizerCents: RECEIVE,
  grossFeeCents: FEE,
  providerFeeCents: PROVIDER,
  netFeeCents: NET,
  feesPendingOrders: 0,
  organizerSoldCents: 237_500,
  organizerRefundedCents: 2_500,
  refundedOrders: 1,
  refundedClientCents: 2_500,
  refundedFeeCents: 0,
  providerFeeOnRefundsCents: 0,
  refundsChecked: 1,
  contestedOrders: 0,
  contestedCents: 0,
  payingOrders: 40,
  payingPeople: 70,
  organizerPaidOutCents: 0,
  organizerBalanceCents: RECEIVE,
  feePaidOutCents: 0,
  feeBalanceCents: NET,
  payoutDueDate: null,
  feeDueDate: null,
  sessions: [
    { id: "s17", ticketCents: 127_500, pendingActiveCents: 0, pendingExpiredCents: 0 },
    { id: "s19", ticketCents: 107_500, pendingActiveCents: 0, pendingExpiredCents: 0 },
  ],
  daily: [],
};

const organizer: OrganizerFinance = {
  ticketsSoldCents: 237_500,
  refundedCents: 2_500,
  refundedOrders: 1,
  youReceiveCents: RECEIVE,
  serviceFeeCents: FEE,
  clientPaidCents: CLIENT_PAID,
  paidOutCents: 0,
  balanceCents: RECEIVE,
  payoutDueDate: null,
  contestedOrders: 0,
  contestedCents: 0,
  sessions: [
    { id: "s17", ticketCents: 127_500 },
    { id: "s19", ticketCents: 107_500 },
  ],
  daily: [],
};

const labels = new Map([
  ["s17", "17h"],
  ["s19", "19h"],
]);

const manual: ManualEntries = {
  full: true,
  totalCents: 7_500,
  entries: [
    {
      id: "e1",
      sessionId: "s17",
      kind: "meia_fora",
      description: `Ana Souza ${PHONE} ${EMAIL} 2 inteiras maquininha`,
      amountCents: 5_000,
      account: ACCOUNT,
      note: "public_token abc",
      quantity: null,
      paymentMethod: null,
    },
    {
      id: "e2",
      sessionId: "s19",
      kind: "meia_fora",
      description: "Bruno pix na porta",
      amountCents: 2_500,
      account: "chave pix secreta",
      note: null,
      quantity: null,
      paymentMethod: null,
    },
  ],
};

function viewFor(money: "full" | "simple" | "none", sessionId: string | null = null) {
  return buildReportView({
    money,
    report,
    admin: money === "full" ? admin : null,
    organizer: money === "simple" ? organizer : null,
    sessionId,
    sessionLabels: labels,
    manual: money === "none" ? manual : { ...manual, full: money === "full" },
  });
}

function blob(value: unknown): string {
  return JSON.stringify(value);
}

describe("fechamento por papel", () => {
  it("admin vê taxa, tarifa e o fora da plataforma, sem e-mail, telefone ou conta", () => {
    const model = buildCloseModel(viewFor("full"));
    const text = blob(model);
    expect(model.audience).toBe("admin");
    expect(model.kpis.find((item) => item.id === "fora")?.value).toBe(formatMoney(7_500));
    expect(model.kpis.find((item) => item.id === "vendidos")?.value).toBe("69");
    expect(model.kpis.find((item) => item.id === "fora_qtd")?.value).toBe("3");
    expect(model.kpis.find((item) => item.id === "bonus")?.value).toBe("6");
    expect(model.kpis.map((item) => item.label)).toEqual(
      expect.arrayContaining(["Total dos ingressos", "Receita no site", "Taxa de serviço", "Tarifa do provedor", "Taxa líquida"]),
    );
    expect(text).toContain(formatMoney(PROVIDER));
    expect(text).toContain(formatMoney(NET));
    expect(model.payments).toHaveLength(2);
    expect(model.payments[0]?.firstName).toBe("Ana");
    expect(model.payments[0]?.method).toBe("maquininha");
    expect(model.payments[0]?.detail).toMatch(/Inteira/);
    expect(text).not.toContain(EMAIL);
    expect(text).not.toContain(PHONE);
    expect(text).not.toContain(ACCOUNT);
    expect(text).not.toContain("chave pix secreta");
    expect(text).not.toMatch(/public_token|@|qr/i);
    expect(model.insights.map((item) => item.title)).toEqual(["O que funcionou", "O que melhorar", "Sugestões"]);
  });

  it("organizador vê ingressos e o fora da plataforma, sem taxa, tarifa ou total com taxa", () => {
    const model = buildCloseModel(viewFor("simple"));
    const text = blob(model);
    expect(model.audience).toBe("organizer");
    expect(model.showOffPlatform).toBe(true);
    expect(text).toContain(formatMoney(RECEIVE));
    expect(text).toContain("Receita no site");
    expect(text).not.toContain(formatMoney(FEE));
    expect(text).not.toContain(formatMoney(CLIENT_PAID));
    expect(text).not.toContain(formatMoney(PROVIDER));
    expect(text).not.toContain(formatMoney(NET));
    expect(text).not.toMatch(/taxa|tarifa|provedor|líquida/i);
    expect(text).not.toContain(EMAIL);
    expect(text).not.toContain(PHONE);
    expect(text).not.toContain(ACCOUNT);
    expect(model.kpis.find((item) => item.id === "site")?.value).toBe(formatMoney(RECEIVE));
  });

  it("equipe vê quantidades e não vê dinheiro nem o fora da plataforma, mesmo se o dado chegar", () => {
    const model = buildCloseModel(viewFor("none"));
    const text = blob(model);
    expect(model.audience).toBe("staff");
    expect(model.showOffPlatform).toBe(false);
    expect(model.payments).toEqual([]);
    expect(model.channel).toEqual([]);
    expect(text).not.toMatch(/R\$/);
    expect(text).not.toMatch(/taxa|tarifa|provedor/i);
    expect(text).not.toContain("Ana");
    expect(text).not.toContain(EMAIL);
    expect(text).not.toContain(PHONE);
    expect(model.kpis.map((item) => item.id)).toEqual(
      expect.arrayContaining(["vendidos", "bonus", "presentes", "comparecimento", "lotacao"]),
    );
    expect(model.kpis.find((item) => item.id === "vendidos")?.value).toBe(String(7 + 20 + 10 + 2 + 20 + 10));
  });

  it("a sessão muda receita, ingressos e os cartões de fora", () => {
    const all = buildCloseModel(viewFor("full"));
    const one = buildCloseModel(viewFor("full", "s17"));
    expect(all.kpis.find((item) => item.id === "site")?.value).toBe(formatMoney(RECEIVE));
    expect(one.kpis.find((item) => item.id === "site")?.value).toBe(formatMoney(127_500));
    expect(one.payments).toHaveLength(1);
    expect(one.payments[0]?.firstName).toBe("Ana");
    expect(one.sessions).toHaveLength(1);
    expect(one.gauges).toHaveLength(1);
    expect(one.types.find((item) => item.label === "Inteira")?.value).toBe(7);
    expect(one.offPlatformNote).toMatch(/conta como inteira/);
  });

  it("inteira_fora conta como inteira e o primeiro nome ignora o resto", () => {
    expect(firstNameOnly(`João Pedro ${EMAIL}`)).toBe("João");
    expect(firstNameOnly("1 meia (nome não informado)")).toBe("Pessoa");
    const extra = buildReportView({
      money: "simple",
      report,
      admin: null,
      organizer,
      sessionId: null,
      sessionLabels: labels,
      manual: {
        full: false,
        totalCents: 4_000,
        entries: [
          {
            id: "e3",
            sessionId: "s17",
            kind: "inteira_fora",
            description: "Carla inteira",
            amountCents: 4_000,
            account: null,
            note: null,
            quantity: null,
            paymentMethod: null,
          },
        ],
      },
    });
    const model = buildCloseModel(extra);
    expect(model.payments[0]?.detail).toMatch(/^Inteira/);
    expect(model.payments[0]?.firstName).toBe("Carla");
    expect(model.offPlatformNote).toBeNull();
  });
});

describe("e-mail da retrospectiva segue o mesmo recorte", () => {
  const payload = {
    eventId: "63f69529-3866-440a-b440-01bf70d92608",
    eventName: "A Loja",
    organizerId: null,
    ended: true,
    due: true,
    clientPaidCents: CLIENT_PAID,
    organizerCents: RECEIVE,
    serviceFeeCents: FEE,
    providerFeeCents: PROVIDER,
    netFeeCents: NET,
    ticketsValid: 10,
    present: 8,
    refundedOrders: 0,
    payoutDueDate: null,
    offPlatformCents: 0,
    offPlatformTickets: 0,
    offPlatformBonusTickets: 0,
    siteBonusTickets: 0,
    siteTypes: [],
    siteMethods: [],
    offMethods: [],
  };

  it("o do organizador não leva taxa", () => {
    const close = buildWrappedClose("organizador", payload);
    const text = blob(close);
    expect(text).toContain(formatMoney(RECEIVE));
    expect(text).not.toContain(formatMoney(FEE));
    expect(text).not.toContain(formatMoney(CLIENT_PAID));
    expect(text).not.toMatch(/taxa|tarifa|provedor/i);
  });

  it("o do admin leva a tarifa e a taxa líquida", () => {
    const close = buildWrappedClose("admin", payload);
    const text = blob(close);
    expect(text).toContain("Tarifa do provedor");
    expect(text).toContain(formatMoney(PROVIDER));
    expect(text).toContain(formatMoney(NET));
  });

  it("admin_dev vê o mesmo resumo completo do admin", () => {
    expect(buildWrappedClose("admin_dev", payload)).toEqual(buildWrappedClose("admin", payload));
  });

  it("o total do organizador junta site e fora, sem taxa nem tarifa", () => {
    const close = buildWrappedClose("organizador", {
      ...payload,
      organizerCents: 135_000,
      offPlatformCents: 33_000,
      offPlatformTickets: 4,
      offPlatformBonusTickets: 0,
      siteBonusTickets: 0,
      ticketsValid: 10,
    });
    const text = blob(close);
    expect(text).toContain(formatMoney(168_000));
    expect(text).toContain(formatMoney(135_000));
    expect(text).toContain(formatMoney(33_000));
    expect(text).toContain("Ingressos no site");
    expect(text).not.toContain(formatMoney(FEE));
    expect(text).not.toContain(formatMoney(PROVIDER));
    expect(text).not.toContain(formatMoney(NET));
    expect(text).not.toContain(formatMoney(CLIENT_PAID));
    expect(text).not.toMatch(/taxa|tarifa|provedor|líquida|mercado pago/i);
    expect(close).toEqual(
      buildWrappedClose("novo_papel", {
        ...payload,
        organizerCents: 135_000,
        offPlatformCents: 33_000,
        offPlatformTickets: 4,
        offPlatformBonusTickets: 0,
        siteBonusTickets: 0,
        ticketsValid: 10,
      }),
    );
  });

  it("conta fora da plataforma igual ao fechamento: inteira, meia, e ignora correção e bônus", () => {
    const summary = summarizeOffPlatform([
      { kind: "meia_fora", description: "2 inteiras na porta", amountCents: 20_000 },
      { kind: "inteira_fora", description: "inteira", amountCents: 13_000 },
      { kind: "diferenca_meia", description: "diferença de meia", amountCents: 3_000 },
      { kind: "correcao", description: "ajuste", amountCents: -3_000 },
      { kind: "meia_fora", description: "bônus na porta", amountCents: 0 },
      { kind: "outro", description: "não entra", amountCents: 9_999 },
    ]);
    expect(summary.amountCents).toBe(33_000);
    expect(summary.tickets).toBe(3);
    expect(summary.bonus).toBe(1);
    expect(summary.reclassified).toBe(1);
  });

  it("soma cada quantidade da descrição e não conta bônus como vendido", () => {
    const summary = summarizeOffPlatform([
      {
        kind: "meia_fora",
        description: "Exceção: Danielle Pires — ingresso 17h pago por fora (cartão de crédito, presencial)",
        amountCents: 4_500,
      },
      {
        kind: "meia_fora",
        description: "Exceção: Cinthia Moreira — ingresso 17h pago por fora (Pix, outra conta)",
        amountCents: 4_500,
      },
      {
        kind: "meia_fora",
        description: "Joyce — 1 inteira + 1 meia 17h pagas por fora (Pix, outra conta)",
        amountCents: 9_000,
      },
      {
        kind: "meia_fora",
        description: "Julia Gabrielle — 2 meias 17h pagas por fora (Pix, outra conta)",
        amountCents: 6_000,
      },
      {
        kind: "meia_fora",
        description: "Venda na porta — 1 meia 17h paga por fora (Pix, outra conta), 17h09",
        amountCents: 3_000,
      },
      {
        kind: "meia_fora",
        description: "Venda na porta — 1 inteira 17h paga por fora (Pix, outra conta), 16h37",
        amountCents: 6_000,
      },
    ]);
    expect(summary.amountCents).toBe(33_000);
    expect(summary.tickets).toBe(8);
    expect(summary.bonus).toBe(0);
    expect(summary.methods).toEqual([
      { label: "Cartão presencial", count: 1, cents: 4_500 },
      { label: "Pix", count: 7, cents: 28_500 },
    ]);
  });

  it("coluna quantity e payment_method vencem a descrição", () => {
    const summary = summarizeOffPlatform([
      {
        kind: "meia_fora",
        description: "1 meia no pix",
        amountCents: 1_000,
        quantity: 2,
        paymentMethod: "cartao",
      },
    ]);
    expect(summary.tickets).toBe(2);
    expect(summary.methods).toEqual([{ label: "Cartão presencial", count: 2, cents: 1_000 }]);
  });

  it("o e-mail separa vendidos e bônus e mantém o comparecimento do site", () => {
    const close = buildWrappedClose("organizador", {
      ...payload,
      organizerCents: 135_000,
      offPlatformCents: 33_000,
      offPlatformTickets: 8,
      offPlatformBonusTickets: 0,
      siteBonusTickets: 23,
      ticketsValid: 59,
      present: 48,
    });
    const section = (title: string) => close.sections.find((item) => item.title === title);
    expect(section("Ingressos no site")?.lines[0]).toEqual({ label: "Quantidade", value: "36" });
    expect(section("Ingressos pagos fora do site")?.lines[0]).toEqual({ label: "Quantidade", value: "8" });
    expect(section("Bônus e cortesias")?.lines).toEqual([{ label: "Quantidade", value: "15" }]);
    expect(section("Totais")?.lines).toEqual(
      expect.arrayContaining([
        { label: "Ingressos emitidos", value: "59" },
        { label: "Valor total", value: formatMoney(168_000) },
        { label: "Presentes", value: "48 de 59" },
        { label: "Comparecimento", value: "81%" },
      ]),
    );
    expect(section("Financeiro da plataforma")).toBeUndefined();
    expect(36 + 8 + 15).toBe(59);
    const text = blob(close);
    expect(text).toContain(formatMoney(168_000));
    expect(text).toContain(formatMoney(135_000));
    expect(text).toContain(formatMoney(33_000));
    expect(text).not.toContain(`"value":"23"`);
    expect(text).not.toContain(`"value":"44"`);
    expect(text).not.toMatch(/taxa|tarifa|provedor|líquida/i);
  });

  it.each(["novo_papel", "secretaria", "ADMIN", " admin", ""])(
    "papel sem modo completo (%j) fica no recorte do organizador",
    (role) => {
      const close = buildWrappedClose(role, payload);
      const text = blob(close);
      expect(close).toEqual(buildWrappedClose("organizador", payload));
      expect(text).toContain(formatMoney(RECEIVE));
      expect(text).not.toContain(formatMoney(FEE));
      expect(text).not.toContain(formatMoney(PROVIDER));
      expect(text).not.toContain(formatMoney(NET));
      expect(text).not.toContain(formatMoney(CLIENT_PAID));
      expect(text).not.toMatch(/taxa|tarifa|provedor|líquida|mercado pago/i);
    },
  );
});

describe("migração da inteira fora", () => {
  const sql = readFileSync(
    join(__dirname, "..", "..", "supabase", "migrations", "20261214120000_event_manual_entry_inteira_fora.sql"),
    "utf8",
  );

  it("só alarga o tipo e não apaga dado nem abre a tabela", () => {
    expect(sql).toContain("inteira_fora");
    expect(sql).toContain("Aplicada em 14/12/2026");
    expect(sql).not.toMatch(/PENDENTE|não aplicar/i);
    expect(sql).toContain("check (kind in ('diferenca_meia', 'meia_fora', 'inteira_fora', 'correcao'))");
    expect(sql).not.toMatch(/drop table|drop column|delete from/i);
    expect(sql).not.toMatch(/grant[^;]*to[^;]*\b(anon|service_role)\b/i);
    expect(sql).toContain("grant execute on function public.record_event_manual_entry");
    expect(sql).toContain("to authenticated");
    expect(sql).toContain("security definer");
    expect(sql).toContain("auth.uid()");
    expect(sql).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
  });
});

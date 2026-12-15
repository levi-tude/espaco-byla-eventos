import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const pageMocks = vi.hoisted(() => ({
  getFinanceAccess: vi.fn(),
  loadOverview: vi.fn(),
}));

vi.mock("@/app/equipe/repasses/actions", () => ({
  loadPayoutDetails: vi.fn(),
  loadPayoutPixKey: vi.fn(),
  markOrganizerPaid: vi.fn(),
  addOrganizerAdjustment: vi.fn(),
  markRefundReceived: vi.fn(),
  loadPendingFees: vi.fn(),
  setManualFee: vi.fn(),
  setEventFeeTotal: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/finance-admin", () => ({ getFinanceAccess: pageMocks.getFinanceAccess }));
vi.mock("@/lib/organizer/load-finance", () => ({ loadPayoutsOverview: pageMocks.loadOverview }));

import { OrganizerPixKeyDialog } from "@/components/equipe/OrganizerPayoutDialog";
import { EventOrganizerPayout } from "@/components/equipe/EventOrganizerPayout";
import type { PayoutDetails } from "@/app/equipe/repasses/actions";
import RepassesPage from "@/app/equipe/repasses/page";
import { type OrganizerEventFinance, overviewSituation, PIX_RECENT_CHANGE_WARNING, type PayoutsOverview, type PayoutsOverviewEvent } from "@/lib/organizer/finance";

const finance = (o: Partial<OrganizerEventFinance> = {}): OrganizerEventFinance => ({
  viewer: "admin",
  eventId: "e1",
  eventName: "Show",
  organizerPublicName: "Produtora",
  today: "2026-10-26",
  startDate: "2026-10-24",
  dueDate: "2026-10-30",
  calendarUntil: 2030,
  soldCents: 50000,
  soldOrders: 10,
  refundedCents: 5000,
  refundedOrders: 1,
  contestedCents: 0,
  contestedOrders: 0,
  bankFeeCents: 1095,
  pendingFeeOrders: 0,
  pendingCents: 0,
  shareCents: 45000,
  paidOutCents: 0,
  balanceCents: 45000,
  decisionOrders: 0,
  serviceFeeCents: 2250,
  flag: null,
  history: [],
  lateChanges: [],
  pix: {
    type: "email",
    masked: "•••@exemplo.com",
    holderName: "Titular Teste",
    documentMasked: "•••.982.247-••",
    changedAt: null,
    changePending: false,
  },
  team: { organizerId: "o1", releaseUntil: null, pixChangedRecently: false },
  ...o,
});

const html = (f: OrganizerEventFinance | null, canWrite = true) =>
  renderToStaticMarkup(
    createElement(EventOrganizerPayout, { id: "organizador", eventName: "Show", finance: f, canWrite }),
  )
    .replace(/\u00a0/g, " ")
    .replace(/<[^>]+>/g, "|");

describe("bloco Organizador na página do evento", () => {
  it("mostra a situação, os valores e o botão de repasse para o Admin do Espaço", () => {
    const text = html(finance());
    expect(text).toContain("A pagar até 30/10");
    expect(text).toContain("Parte do organizador||R$ 450,00");
    expect(text).toContain("Tarifa do banco (sai da taxa de serviço)");
    expect(text).toContain("Marcar repasse");
    expect(text).toContain("Lançar ajuste");
    expect(text).not.toContain("Lançar tarifa do extrato");
  });

  it("conta do desenvolvedor vê a chave e não registra", () => {
    const text = html(finance(), false);
    expect(text).toContain("A pagar até 30/10");
    expect(text).toContain("Ver chave PIX");
    expect(text).not.toContain("Marcar repasse");
    expect(text).not.toContain("Lançar ajuste");
    expect(text).not.toContain("Registrar repasse");
  });

  it("troca pendente esconde a chave também para o desenvolvedor", () => {
    const text = html(finance({ pix: { ...finance().pix, changePending: true } }), false);
    expect(text).toContain("Troca de chave PIX aguardando decisão");
    expect(text).not.toContain("Ver chave PIX");
  });

  it("aviso de chave recente continua visível para o desenvolvedor", () => {
    const text = html(finance({ team: { organizerId: "o1", releaseUntil: null, pixChangedRecently: true } }), false);
    expect(text).toContain(PIX_RECENT_CHANGE_WARNING);
    expect(text).toContain("Ver chave PIX");
  });

  it("Admin do Espaço não ganha o botão de só leitura", () => {
    expect(html(finance(), true)).not.toContain("Ver chave PIX");
  });

  it("evento em andamento não mostra a chave ao desenvolvedor", () => {
    const text = html(finance({ today: "2026-10-20" }), false);
    expect(text).not.toContain("Ver chave PIX");
    expect(text).not.toContain("Marcar repasse");
  });

  it("troca de chave pendente esconde o botão de repasse", () => {
    const text = html(finance({ pix: { ...finance().pix, changePending: true } }));
    expect(text).toContain("Troca de chave PIX aguardando decisão");
    expect(text).not.toContain("Marcar repasse");
  });

  it("tarifa pendente não segura o repasse e ainda oferece o lançamento do extrato", () => {
    const waiting = html(finance({ pendingFeeOrders: 2 }));
    expect(waiting).toContain("A pagar até 30/10");
    expect(waiting).toContain("Falta a tarifa do banco de 2 pedidos. Isso não muda a parte do organizador.");
    expect(waiting).toContain("Lançar tarifa do extrato");
    expect(waiting).toContain("Marcar repasse");

    const empty = html(finance({ pendingFeeOrders: 2, balanceCents: 0, shareCents: 0 }));
    expect(empty).toContain("Sem valor a repassar");
    expect(empty).toContain("Lançar tarifa do extrato");
    expect(empty).not.toContain("Marcar repasse");
  });

  it("evento em andamento não tem ações", () => {
    const text = html(finance({ today: "2026-10-20" }));
    expect(text).not.toContain("Marcar repasse");
    expect(text).not.toContain("Lançar ajuste");
  });

  it("falha ao carregar mostra aviso", () => {
    expect(html(null)).toContain("Não foi possível carregar o repasse do organizador");
  });

  it("nunca mostra a chave nem o documento completos", () => {
    const text = html(finance());
    expect(text).not.toContain("52998224725");
    expect(text).not.toContain("@exemplo.com");
  });
});

const PIX_KEY = "52998224725";

function payoutDetails(o: Partial<PayoutDetails> = {}): PayoutDetails {
  return {
    pixKeyType: "cpf",
    pixKey: PIX_KEY,
    holderName: "Titular Teste",
    holderDocument: PIX_KEY,
    expectedAmountCents: 45000,
    kind: "repasse",
    balanceCents: 45000,
    pendingFeeOrders: 0,
    discounts: [],
    releaseUntil: null,
    pixChangedRecently: false,
    ...o,
  };
}

const dialogText = (details: PayoutDetails) =>
  renderToStaticMarkup(
    createElement(OrganizerPixKeyDialog, {
      details,
      eventId: "e1",
      eventName: "Show",
      onClose: () => undefined,
    }),
  ).replace(/\u00a0/g, " ");

describe("diálogo Ver chave PIX", () => {
  it("mostra tipo, chave, titular e cópia, sem registrar", () => {
    const text = dialogText(payoutDetails());
    expect(text).toContain("CPF");
    expect(text).toContain(PIX_KEY);
    expect(text).toContain("Titular: Titular Teste");
    expect(text).toContain("Copiar chave");
    expect(text).toContain("Fechar");
    expect(text).toContain("Esta tela não registra o repasse.");
    expect(text).not.toContain("Registrar repasse");
    expect(text).not.toContain("Registrar acerto");
    expect(text).not.toContain("Confirmo que o PIX");
    expect(text).not.toContain("Data do PIX");
  });

  it("chave recente mantém o aviso do titular", () => {
    expect(dialogText(payoutDetails({ pixChangedRecently: true }))).toContain(PIX_RECENT_CHANGE_WARNING);
  });

  it("acerto sem PIX não mostra a chave", () => {
    const text = dialogText(payoutDetails({ kind: "compensacao", expectedAmountCents: 0 }));
    expect(text).toContain("não há PIX a fazer");
    expect(text).not.toContain(PIX_KEY);
    expect(text).not.toContain("Copiar chave");
  });

  it("sem chave cadastrada não oferece cópia", () => {
    const text = dialogText(payoutDetails({ pixKey: null, pixKeyType: null, holderName: null, holderDocument: null }));
    expect(text).toContain("O organizador não tem chave PIX cadastrada.");
    expect(text).not.toContain("Copiar chave");
    expect(text).not.toContain(PIX_KEY);
  });
});

function overviewEvent(o: Partial<PayoutsOverviewEvent> = {}): PayoutsOverviewEvent {
  return {
    eventId: "e1",
    eventName: "Show",
    organizerId: "o1",
    organizerPublicName: "Produtora",
    organizerStatus: "ativo",
    startDate: "2026-10-24",
    dueDate: "2026-10-30",
    soldCents: 50000,
    soldOrders: 10,
    refundedCents: 0,
    refundedOrders: 0,
    contestedCents: 0,
    contestedOrders: 0,
    bankFeeCents: 0,
    pendingFeeOrders: 0,
    pendingCents: 0,
    shareCents: 45000,
    paidOutCents: 0,
    balanceCents: 45000,
    decisionOrders: 0,
    serviceFeeCents: 0,
    status: "a_pagar",
    lastPayoutAt: null,
    flag: null,
    pixChangePending: false,
    ...o,
  };
}

function overview(event: PayoutsOverviewEvent): PayoutsOverview {
  return { today: "2026-10-26", calendarUntil: 2030, events: [event], organizersOwing: [], payouts: [] };
}

const pageText = async (developer: boolean, event: PayoutsOverviewEvent = overviewEvent()) => {
  pageMocks.getFinanceAccess.mockResolvedValue({
    userId: "00000000-0000-4000-8000-0000000000ff",
    isDeveloper: developer,
  });
  pageMocks.loadOverview.mockResolvedValue(overview(event));
  const html = renderToStaticMarkup(
    await RepassesPage({ params: Promise.resolve({}), searchParams: Promise.resolve({}) }),
  );
  return html.replace(/\u00a0/g, " ").replace(/<[^>]+>/g, "|");
};

describe("página de repasses", () => {
  it("desenvolvedor vê a chave do evento a pagar e não registra", async () => {
    const text = await pageText(true);
    expect(text).toContain("Ver chave PIX");
    expect(text).toContain("dá para ver a chave PIX");
    expect(text).not.toContain("Marcar repasse");
    expect(text).not.toContain("Lançar ajuste");
    expect(text).not.toContain(PIX_KEY);
  });

  it("troca pendente esconde a chave na lista", async () => {
    const text = await pageText(true, overviewEvent({ pixChangePending: true }));
    expect(text).toContain("Troca de chave PIX aguardando decisão");
    expect(text).not.toContain("Ver chave PIX");
  });

  it("Admin registra e não usa o botão de só leitura", async () => {
    const text = await pageText(false);
    expect(text).toContain("Marcar repasse");
    expect(text).not.toContain("Ver chave PIX");
  });
});

describe("overviewSituation", () => {
  const row = (o: Partial<PayoutsOverviewEvent> = {}): PayoutsOverviewEvent => {
    const omit = new Set(["viewer", "history", "lateChanges", "pix", "team", "today", "calendarUntil"]);
    const rest = Object.fromEntries(Object.entries(finance()).filter(([key]) => !omit.has(key)));
    return {
      ...(rest as Omit<PayoutsOverviewEvent, "organizerId" | "organizerStatus" | "status" | "lastPayoutAt" | "pixChangePending">),
      organizerId: "o1",
      organizerStatus: "ativo",
      status: "a_pagar",
      lastPayoutAt: null,
      pixChangePending: false,
      ...o,
    };
  };

  it("usa a data do último repasse para 'Pago'", () => {
    expect(overviewSituation(row({ balanceCents: 0, paidOutCents: 43905, lastPayoutAt: "2026-10-28" }), "2026-10-29"))
      .toEqual({ kind: "pago", paidAt: "2026-10-28", paidCents: 43905 });
  });

  it("atrasado depois do prazo", () => {
    expect(overviewSituation(row(), "2026-10-31").kind).toBe("atrasado");
  });
});

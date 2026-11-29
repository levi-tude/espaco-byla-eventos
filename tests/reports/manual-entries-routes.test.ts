import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireStaffUser: vi.fn(),
  getFinanceAccess: vi.fn(),
  getActor: vi.fn(),
  requireEventAccess: vi.fn(),
  loadEventReport: vi.fn(),
  loadEventReportFinance: vi.fn(),
  loadEventReportOrganizer: vi.fn(),
  loadEventManualEntries: vi.fn(),
  logEventReportExport: vi.fn(),
  eventRow: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/staff-user", () => ({ requireStaffUser: mocks.requireStaffUser }));
vi.mock("@/lib/auth/finance-admin", () => ({ getFinanceAccess: mocks.getFinanceAccess }));
vi.mock("@/lib/auth/actor", () => ({ getActor: mocks.getActor, requireEventAccess: mocks.requireEventAccess }));
vi.mock("@/lib/reports/load", () => ({
  loadEventReport: mocks.loadEventReport,
  loadEventReportFinance: mocks.loadEventReportFinance,
  loadEventReportOrganizer: mocks.loadEventReportOrganizer,
  loadEventManualEntries: mocks.loadEventManualEntries,
  logEventReportExport: mocks.logEventReportExport,
}));
vi.mock("@/lib/supabase/server", () => ({
  createServerClient: async () => ({
    from: () => {
      const chain = { select: () => chain, eq: () => chain, maybeSingle: mocks.eventRow };
      return chain;
    },
  }),
}));

import { GET as equipeCsv } from "@/app/equipe/eventos/[id]/relatorio/csv/route";
import { GET as organizerCsv } from "@/app/organizador/eventos/[id]/relatorio/csv/route";
import { parseManualEntries } from "@/lib/reports/manual-entries";
import type { AdminFinance, EventReport, OrganizerFinance } from "@/lib/reports/model";

const eventId = "00000000-0000-4000-8000-0000000000e1";
const userId = "00000000-0000-4000-8000-0000000000aa";
const ACCOUNT = "Pix da conta de teste";

const report: EventReport = {
  generatedAt: "2026-11-28T15:30:00Z",
  live: false,
  sessions: [],
};

const admin = {
  clientPaidCents: 10_000,
  organizerCents: 9_000,
  grossFeeCents: 1_000,
  providerFeeCents: 300,
  netFeeCents: 700,
  feesPendingOrders: 0,
  organizerSoldCents: 9_000,
  organizerRefundedCents: 0,
  refundedOrders: 0,
  refundedClientCents: 0,
  refundedFeeCents: 0,
  providerFeeOnRefundsCents: 0,
  refundsChecked: 0,
  contestedOrders: 0,
  contestedCents: 0,
  payingOrders: 1,
  payingPeople: 1,
  organizerPaidOutCents: 0,
  organizerBalanceCents: 9_000,
  feePaidOutCents: 0,
  feeBalanceCents: 700,
  payoutDueDate: null,
  feeDueDate: null,
  sessions: [],
  daily: [],
} satisfies AdminFinance;

const organizer = {
  ticketsSoldCents: 9_000,
  refundedCents: 0,
  refundedOrders: 0,
  youReceiveCents: 9_000,
  serviceFeeCents: 1_000,
  clientPaidCents: 10_000,
  paidOutCents: 0,
  balanceCents: 9_000,
  payoutDueDate: null,
  contestedOrders: 0,
  contestedCents: 0,
  sessions: [],
  daily: [],
} satisfies OrganizerFinance;

const rows = (full: boolean) => ({
  full,
  total_cents: 2_500,
  entries: [
    {
      id: "x1",
      kind: "meia_fora",
      description: "1 meia na porta",
      amount_cents: 2_500,
      session_id: null,
      note: null,
      ...(full ? { destination_account: ACCOUNT } : {}),
    },
  ],
});

const request = (path: string) => new Request(`https://site.example${path}`);
const ctx = { params: Promise.resolve({ id: eventId }) };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireStaffUser.mockResolvedValue({ userId });
  mocks.getFinanceAccess.mockResolvedValue(null);
  mocks.loadEventReport.mockResolvedValue({ available: true, report });
  mocks.loadEventReportFinance.mockResolvedValue(admin);
  mocks.loadEventReportOrganizer.mockResolvedValue(organizer);
  mocks.loadEventManualEntries.mockResolvedValue(null);
  mocks.logEventReportExport.mockResolvedValue(true);
  mocks.eventRow.mockResolvedValue({ data: { id: eventId, name: "Evento", organizer_id: userId, deleted_at: null }, error: null });
  mocks.getActor.mockResolvedValue({ kind: "organizador", userId });
  mocks.requireEventAccess.mockResolvedValue({ access: "dono" });
});

describe("planilha da equipe", () => {
  it("Admin recebe o bloco, com a conta de destino", async () => {
    mocks.getFinanceAccess.mockResolvedValue({ userId, isDeveloper: false });
    mocks.loadEventManualEntries.mockResolvedValue(parseManualEntries(rows(true)));
    const csv = await (await equipeCsv(request("/x/csv"), ctx)).text();
    expect(mocks.loadEventManualEntries).toHaveBeenCalledWith(expect.anything(), userId, eventId);
    expect(csv).toContain("Recebido fora da plataforma");
    expect(csv).toContain(ACCOUNT);
    expect(csv).toContain("Total geral (R$);125,00");
  });

  it("conta do desenvolvedor (admin_dev, o login do dono) também lê, com a conta de destino", async () => {
    mocks.getFinanceAccess.mockResolvedValue({ userId, isDeveloper: true });
    mocks.loadEventManualEntries.mockResolvedValue(parseManualEntries(rows(true)));
    const csv = await (await equipeCsv(request("/x/csv"), ctx)).text();
    expect(mocks.loadEventManualEntries).toHaveBeenCalledWith(expect.anything(), userId, eventId);
    expect(csv).toContain("Recebido fora da plataforma");
    expect(csv).toContain(ACCOUNT);
  });

  it("secretaria nem pede o recebido fora e a planilha não tem o bloco", async () => {
    const csv = await (await equipeCsv(request("/x/csv"), ctx)).text();
    expect(mocks.loadEventManualEntries).not.toHaveBeenCalled();
    expect(csv).not.toContain("fora da plataforma");
    expect(csv).not.toContain(ACCOUNT);
  });

  it("se o banco recusar (nulo), a planilha sai sem o bloco", async () => {
    mocks.getFinanceAccess.mockResolvedValue({ userId, isDeveloper: false });
    const csv = await (await equipeCsv(request("/x/csv"), ctx)).text();
    expect(csv).not.toContain("fora da plataforma");
    expect(csv).toContain("Financeiro do evento");
  });
});

describe("planilha do organizador", () => {
  it("dono recebe linhas e totais, sem a conta de destino", async () => {
    mocks.loadEventManualEntries.mockResolvedValue(parseManualEntries(rows(false)));
    const csv = await (await organizerCsv(request("/x/csv"), ctx)).text();
    expect(mocks.loadEventManualEntries).toHaveBeenCalledWith(expect.anything(), userId, eventId);
    expect(csv).toContain("Recebido fora da plataforma");
    expect(csv).toContain("1 meia na porta");
    expect(csv).not.toContain("Conta de destino");
    expect(csv).not.toContain(ACCOUNT);
  });

  it("quem não é dono do evento recebe 404 e nada é lido", async () => {
    mocks.requireEventAccess.mockResolvedValue({ access: "equipe" });
    const response = await organizerCsv(request("/x/csv"), ctx);
    expect(response.status).toBe(404);
    expect(mocks.loadEventManualEntries).not.toHaveBeenCalled();
  });

  it("organizador de outro evento (evento com outro dono) recebe 404 e nada é lido", async () => {
    mocks.eventRow.mockResolvedValue({
      data: { id: eventId, name: "Evento", organizer_id: "00000000-0000-4000-8000-0000000000bb", deleted_at: null },
      error: null,
    });
    const response = await organizerCsv(request("/x/csv"), ctx);
    expect(response.status).toBe(404);
    expect(mocks.loadEventManualEntries).not.toHaveBeenCalled();
  });

  it("sem ser organizador: 404", async () => {
    mocks.getActor.mockResolvedValue({ kind: "equipe", userId });
    expect((await organizerCsv(request("/x/csv"), ctx)).status).toBe(404);
    expect(mocks.loadEventManualEntries).not.toHaveBeenCalled();
  });
});

import { formatMoney } from "@/lib/domain/service-fee";

export type FigureLine = { label: string; value: string };
export type FigureSection = { title: string; lines: FigureLine[] };

/**
 * Cortesias válidas no site incluem quem pagou fora: o ingresso sai de graça
 * e o dinheiro fica no lançamento manual. Não há vínculo entre as duas tabelas.
 * Bônus de verdade = cortesias − ingressos pagos fora. Não fica negativo.
 * Um bônus lançado só fora da plataforma soma em seguida.
 */
export function realBonusTickets(siteCortesia: number, offPaidTickets: number, offBonusTickets = 0): number {
  const cortesia = Math.max(0, Math.trunc(siteCortesia) || 0);
  const offPaid = Math.max(0, Math.trunc(offPaidTickets) || 0);
  const offBonus = Math.max(0, Math.trunc(offBonusTickets) || 0);
  return Math.max(0, cortesia - offPaid) + offBonus;
}

export type SiteTicketSlice = {
  kind: string;
  typeName: string;
  priceCents: number;
  paymentMethod: string | null;
};

export type CountMoney = { label: string; count: number; cents: number };

export function summarizeSiteTickets(rows: readonly SiteTicketSlice[]): {
  paidTickets: number;
  bonusTickets: number;
  paidCents: number;
  types: { label: string; count: number }[];
  methods: CountMoney[];
} {
  let paidTickets = 0;
  let bonusTickets = 0;
  let paidCents = 0;
  const types = new Map<string, number>();
  const methods = new Map<string, { count: number; cents: number }>();
  for (const row of rows) {
    if (row.kind === "cortesia") {
      bonusTickets += 1;
      continue;
    }
    paidTickets += 1;
    const cents = Math.trunc(row.priceCents) || 0;
    paidCents += cents;
    const typeLabel = row.typeName.trim() || "Outro";
    types.set(typeLabel, (types.get(typeLabel) ?? 0) + 1);
    const method = siteMethodLabel(row.paymentMethod);
    const current = methods.get(method) ?? { count: 0, cents: 0 };
    methods.set(method, { count: current.count + 1, cents: current.cents + cents });
  }
  return {
    paidTickets,
    bonusTickets,
    paidCents,
    types: [...types.entries()].map(([label, count]) => ({ label, count })),
    methods: [...methods.entries()].map(([label, value]) => ({ label, ...value })),
  };
}

function siteMethodLabel(method: string | null): string {
  if (method === "pix") return "Pix";
  if (method === "card") return "Cartão";
  return "Outro";
}

export type RetrospectiveInput = {
  sitePaidTickets: number;
  sitePaidCents: number;
  siteTypes: { label: string; count: number }[];
  siteMethods: CountMoney[];
  offTickets: number;
  offCents: number;
  offMethods: CountMoney[];
  siteCortesiaTickets: number;
  offBonusTickets: number;
  ticketsIssued: number;
  present: number;
  checkInPercent: number;
  refundLabel: string | null;
  fullMoney: boolean;
  clientPaidCents: number;
  serviceFeeCents: number;
  providerFeeCents: number;
  netFeeCents: number;
};

/** Seções do e-mail. Bônus não inclui quem já entrou em "pagos fora do site". */
export function retrospectiveSections(input: RetrospectiveInput): FigureSection[] {
  const bonus = realBonusTickets(input.siteCortesiaTickets, input.offTickets, input.offBonusTickets);
  const site: FigureLine[] = [
    { label: "Quantidade", value: String(input.sitePaidTickets) },
    { label: "Valor", value: formatMoney(input.sitePaidCents) },
    ...input.siteTypes.map((type) => ({ label: type.label, value: String(type.count) })),
    ...input.siteMethods.map((method) => ({
      label: method.label,
      value: `${method.count} · ${formatMoney(method.cents)}`,
    })),
  ];
  const off: FigureLine[] = [
    { label: "Quantidade", value: String(input.offTickets) },
    { label: "Valor", value: formatMoney(input.offCents) },
    ...input.offMethods.map((method) => ({
      label: method.label,
      value: `${method.count} · ${formatMoney(method.cents)}`,
    })),
  ];
  const totals: FigureLine[] = [
    { label: "Ingressos emitidos", value: String(input.ticketsIssued) },
    { label: "Valor total", value: formatMoney(input.sitePaidCents + input.offCents) },
    { label: "Presentes", value: `${input.present} de ${input.ticketsIssued}` },
    { label: "Comparecimento", value: `${input.checkInPercent}%` },
  ];
  if (input.refundLabel) totals.push({ label: "Estornos", value: input.refundLabel });
  const sections: FigureSection[] = [
    { title: "Ingressos no site", lines: site },
    { title: "Ingressos pagos fora do site", lines: off },
    { title: "Bônus e cortesias", lines: [{ label: "Quantidade", value: String(bonus) }] },
    { title: "Totais", lines: totals },
  ];
  if (input.fullMoney) {
    sections.push({
      title: "Financeiro da plataforma",
      lines: [
        { label: "O cliente pagou", value: formatMoney(input.clientPaidCents) },
        { label: "Taxa de serviço bruta", value: formatMoney(input.serviceFeeCents) },
        { label: "Tarifa do provedor", value: formatMoney(input.providerFeeCents) },
        { label: "Taxa líquida", value: formatMoney(input.netFeeCents) },
      ],
    });
  }
  return sections;
}

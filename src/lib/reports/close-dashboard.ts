/**
 * Fechamento visual do evento. Só reorganiza o que o relatório já liberou
 * para o papel: não busca dado novo e não devolve conta, e-mail, telefone ou token.
 */

import { BUCKET_COLOR, type ReportBucket } from "@/lib/domain/event-report";
import { formatMoney } from "@/lib/domain/service-fee";
import { isManualKind, type ManualKind, type ManualRowView } from "@/lib/reports/manual-entries";
import type { ReportView } from "@/lib/reports/model";
import { showsFullCloseMoney, type WrappedPayload } from "@/lib/reports/wrapped";

export type CloseAudience = "admin" | "organizer" | "staff";

export type CloseKpi = {
  id: string;
  label: string;
  value: string;
  hint: string | null;
  tone: "default" | "money" | "good" | "accent";
};

export type CloseBar = {
  label: string;
  value: number;
  display: string;
  color: string;
};

export type CloseGauge = {
  id: string;
  label: string;
  occupied: number;
  capacity: number;
  percent: number;
  cancelled: boolean;
};

export type OffPlatformMethod = "maquininha" | "pix" | "outro";

export type ClosePayment = {
  firstName: string;
  detail: string;
  amount: string;
  method: OffPlatformMethod;
  methodLabel: string;
};

export type CloseInsight = {
  title: string;
  items: string[];
};

export type CloseModel = {
  audience: CloseAudience;
  scoped: boolean;
  kpis: CloseKpi[];
  channelTitle: string | null;
  channel: CloseBar[];
  sessionTitle: string;
  sessionHint: string;
  sessions: CloseBar[];
  typeTitle: string;
  typeHint: string;
  types: CloseBar[];
  gauges: CloseGauge[];
  showOffPlatform: boolean;
  payments: ClosePayment[];
  paymentTotal: string | null;
  offPlatformNote: string | null;
  insights: CloseInsight[];
};

const METHOD_LABEL: Record<OffPlatformMethod, string> = {
  maquininha: "Maquininha",
  pix: "Pix em outra conta",
  outro: "Outro",
};

const SITE_TYPES: ReportBucket[] = ["inteira", "meia", "casadinha", "familia", "bonus"];

const NAME_SKIP = new Set([
  "inteira",
  "inteiras",
  "meia",
  "meias",
  "casadinha",
  "casadinhas",
  "familia",
  "família",
  "bonus",
  "bônus",
  "cortesia",
  "cortesias",
  "pix",
  "maquininha",
  "maquina",
  "máquina",
  "porta",
  "vendida",
  "vendido",
  "vendidas",
  "vendidos",
  "venda",
  "ingresso",
  "ingressos",
  "fora",
  "diferenca",
  "diferença",
  "correcao",
  "correção",
  "conta",
  "pagamento",
  "cartao",
  "cartão",
  "nome",
  "nao",
  "não",
  "informado",
  "informada",
  "cliente",
  "pessoa",
  "para",
  "filho",
  "filha",
  "com",
  "sem",
  "site",
  "pessoal",
  "outra",
  "outro",
  "credito",
  "crédito",
  "debito",
  "débito",
  "uma",
  "uns",
  "umas",
  "da",
  "de",
  "do",
  "dos",
  "das",
  "em",
  "na",
  "no",
  "nas",
  "nos",
  "sessao",
  "sessão",
  "hora",
  "horas",
  "reais",
  "valor",
  "pago",
  "paga",
  "pagou",
  "stone",
  "cielo",
  "pagseguro",
  "point",
  "ton",
]);

type OffKind = "inteira" | "meia" | "casadinha" | "bonus" | "diferenca" | "ajuste";

const OFF_LABEL: Record<OffKind, string> = {
  inteira: "Inteira",
  meia: "Meia-entrada",
  casadinha: "Casadinha",
  bonus: "Bônus",
  diferenca: "Diferença de meia",
  ajuste: "Correção",
};

function scrub(value: string): string {
  return value
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, " ")
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, " ")
    .replace(/(?:\+?\d[\d\s().-]{8,}\d)/g, " ")
    .replace(/\b[A-Za-z0-9+/=]{24,}\b/g, " ")
    .replace(/\b(?:public_token|qrcode|qr)\b/gi, " ");
}

/** Primeiro nome, ou "Pessoa" quando a descrição não tem um nome utilizável. */
export function firstNameOnly(description: string): string {
  const words = scrub(description).match(/[A-Za-zÀ-ÿ]{2,}/g) ?? [];
  for (const word of words) {
    if (NAME_SKIP.has(word.toLocaleLowerCase("pt-BR"))) continue;
    const lower = word.toLocaleLowerCase("pt-BR");
    return lower.charAt(0).toLocaleUpperCase("pt-BR") + lower.slice(1);
  }
  return "Pessoa";
}

function offKind(kind: ManualKind, description: string): OffKind {
  if (kind === "correcao") return "ajuste";
  if (kind === "diferenca_meia") return "diferenca";
  if (kind === "inteira_fora") return "inteira";
  const text = description.toLocaleLowerCase("pt-BR");
  if (/\binteiras?\b/.test(text)) return "inteira";
  if (/casadinhas?/.test(text)) return "casadinha";
  if (/b[oô]nus|cortesias?/.test(text)) return "bonus";
  return "meia";
}

function boundedCount(raw: string): number {
  const count = Number(raw);
  return count >= 1 && count <= 30 ? count : 0;
}

/** Soma todas as quantidades da descrição. "1 inteira + 1 meia" = 2. Sem número, conta 1. */
function unitsInDescription(description: string, kind: OffKind): { tickets: number; bonus: number } {
  if (kind === "diferenca" || kind === "ajuste") return { tickets: 0, bonus: 0 };
  const quantity = /\b(\d{1,2})\s+(inteiras?|meias?|casadinhas?|fam[ií]lias?|b[oô]nus|cortesias?)\b/gi;
  let tickets = 0;
  let bonus = 0;
  for (const match of description.matchAll(quantity)) {
    const count = boundedCount(match[1] ?? "");
    if (count === 0) continue;
    const word = (match[2] ?? "").toLocaleLowerCase("pt-BR");
    if (/^b[oô]nus|^cortesia/.test(word)) bonus += count;
    else tickets += count;
  }
  if (tickets + bonus > 0) return { tickets, bonus };
  const leading = /^\s*(\d{1,2})\b/.exec(description.trim());
  const units = leading ? boundedCount(leading[1] ?? "") || 1 : 1;
  return kind === "bonus" ? { tickets: 0, bonus: units } : { tickets: units, bonus: 0 };
}

function methodOf(text: string): OffPlatformMethod {
  const normalized = text.toLocaleLowerCase("pt-BR");
  if (/maquininha|m[aá]quina|\bstone\b|\bcielo\b|pagseguro|\bton\b|point/.test(normalized)) return "maquininha";
  if (/\bpix\b/.test(normalized)) return "pix";
  return "outro";
}

function signedMoney(cents: number): string {
  return cents < 0 ? `− ${formatMoney(Math.abs(cents))}` : formatMoney(cents);
}

function kpi(
  id: string,
  label: string,
  value: string,
  hint: string | null,
  tone: CloseKpi["tone"],
): CloseKpi {
  return { id, label, value, hint, tone };
}

function people(view: ReportView, key: ReportBucket): number {
  return view.types.find((type) => type.key === key)?.people ?? 0;
}

function scopedRows(view: ReportView): ManualRowView[] {
  if (!view.manual || view.money === "none") return [];
  if (!view.scopedNote) return view.manual.rows;
  const ids = new Set(view.sessions.map((session) => session.id));
  return view.manual.rows.filter((row) => row.sessionId !== null && ids.has(row.sessionId));
}

function take(items: string[], limit = 3): string[] {
  return items.slice(0, limit);
}

export function checkInPercent(present: number, valid: number): number {
  if (valid <= 0 || present <= 0) return 0;
  return Math.round((Math.min(present, valid) / valid) * 100);
}

export type OffPlatformSlice = {
  kind: string;
  description: string;
  amountCents: number;
};

export type OffPlatformSummary = {
  amountCents: number;
  tickets: number;
  bonus: number;
  reclassified: number;
};

/**
 * Mesma conta do fechamento: soma os valores e conta ingressos fora da plataforma
 * (descrição e tipo). Correção e diferença de meia não viram ingresso.
 * Não devolve descrição, conta nem observação.
 */
export function summarizeOffPlatform(rows: readonly OffPlatformSlice[]): OffPlatformSummary {
  let amountCents = 0;
  let tickets = 0;
  let bonus = 0;
  let reclassified = 0;
  for (const row of rows) {
    if (!isManualKind(row.kind)) continue;
    amountCents += Math.trunc(row.amountCents) || 0;
    const counted = offKind(row.kind, row.description);
    const units = unitsInDescription(row.description, counted);
    tickets += units.tickets;
    bonus += units.bonus;
    if (row.kind === "meia_fora" && counted === "inteira") reclassified += 1;
  }
  return { amountCents, tickets, bonus, reclassified };
}

export function attachOffPlatform(payload: WrappedPayload, rows: readonly OffPlatformSlice[]): WrappedPayload {
  const summary = summarizeOffPlatform(rows);
  return {
    ...payload,
    offPlatformCents: summary.amountCents,
    offPlatformTickets: summary.tickets,
    offPlatformBonusTickets: summary.bonus,
  };
}

export function channelBars(siteCents: number, offCents: number): { label: string; width: number; color: string }[] {
  const site = Math.max(siteCents, 0);
  const off = Math.max(offCents, 0);
  const total = site + off;
  if (total <= 0) return [];
  const siteWidth = Math.round((site / total) * 100);
  return [
    { label: "No site", width: siteWidth, color: "#4080FC" },
    { label: "Fora da plataforma", width: 100 - siteWidth, color: "#FFBD38" },
  ];
}

export function buildCloseModel(view: ReportView): CloseModel {
  const audience: CloseAudience = view.money === "full" ? "admin" : view.money === "simple" ? "organizer" : "staff";
  const showMoney = audience !== "staff";
  const rows = scopedRows(view);
  const showOffPlatform = showMoney && view.manual !== null;
  const siteCents = showMoney ? view.ticketRevenueCents : null;
  const summary = showOffPlatform ? summarizeOffPlatform(rows) : { amountCents: 0, tickets: 0, bonus: 0, reclassified: 0 };
  const offCents = summary.amountCents;
  const offTickets = summary.tickets;
  const offBonus = summary.bonus;
  const reclassified = summary.reclassified;
  const payments: ClosePayment[] = [];

  if (showOffPlatform) {
    for (const row of rows) {
      const kind = offKind(row.kind, row.description);
      const method = methodOf(`${row.description} ${row.note ?? ""} ${row.account ?? ""}`);
      payments.push({
        firstName: firstNameOnly(row.description),
        detail: `${OFF_LABEL[kind]} · ${row.sessionLabel}`,
        amount: signedMoney(row.amountCents),
        method,
        methodLabel: METHOD_LABEL[method],
      });
    }
  }

  const siteSold = (["inteira", "meia", "casadinha", "familia"] as const).reduce((total, key) => total + people(view, key), 0);
  const siteBonus = people(view, "bonus");
  const sold = showOffPlatform ? siteSold + offTickets : siteSold;
  const bonus = showOffPlatform ? siteBonus + offBonus : siteBonus;
  const occupied = view.sessions.reduce((total, session) => total + session.occupied, 0);
  const capacity = view.sessions.reduce((total, session) => total + session.capacity, 0);
  const occupancy = capacity > 0 ? Math.round((occupied / capacity) * 100) : 0;
  const scopeHint = view.scopedNote ? "Nesta sessão." : "No evento inteiro.";
  const totalCents = showMoney ? (siteCents ?? 0) + offCents : null;

  const kpis: CloseKpi[] = [];
  if (showMoney && totalCents !== null) {
    kpis.push(
      kpi(
        "total",
        "Total dos ingressos",
        signedMoney(totalCents),
        audience === "admin" ? "No site e fora da plataforma, sem a taxa." : "Ingressos no site e o que entrou fora.",
        "money",
      ),
      kpi(
        "site",
        "Receita no site",
        siteCents === null ? "—" : signedMoney(siteCents),
        "Valor dos ingressos no site, já sem estornos.",
        "good",
      ),
    );
    if (showOffPlatform) {
      kpis.push(kpi("fora", "Receita fora da plataforma", signedMoney(offCents), "Não entra no repasse do site.", "accent"));
    }
  }
  kpis.push(
    kpi("vendidos", "Ingressos vendidos", String(sold), showOffPlatform ? "No site e fora, sem bônus." : "No site, sem bônus.", "default"),
    kpi("bonus", "Bônus e cortesias", String(bonus), "Ocupam lugar e não geram pagamento.", "accent"),
    kpi("presentes", "Presentes", `${view.doorPresent} de ${view.doorExpected}`, scopeHint, "default"),
    kpi("comparecimento", "Comparecimento", `${view.doorPercent}%`, "Dos ingressos válidos que já entraram.", "good"),
  );
  if (audience === "staff") {
    kpis.push(kpi("lotacao", "Lotação", capacity > 0 ? `${occupied} / ${capacity}` : "—", capacity > 0 ? `${occupancy}% dos lugares` : "Sem capacidade neste recorte.", "default"));
  }
  if (audience === "admin" && view.split) {
    const gross = view.split.netCents + view.split.providerCents;
    kpis.push(
      kpi("cliente", "O cliente pagou", view.split.client, "Do evento inteiro, já com a taxa e sem estornos.", "money"),
      kpi("taxa", "Taxa de serviço", formatMoney(gross), "Bruta, do evento inteiro.", "default"),
      kpi("tarifa", "Tarifa do provedor", view.split.provider, "Do evento inteiro. Não sai da parte do organizador.", "default"),
      kpi("liquida", "Taxa líquida", view.split.net, view.split.provisional ? "Provisória: ainda falta tarifa." : "Taxa bruta menos a tarifa.", "good"),
    );
  }

  const channel: CloseBar[] = [];
  if (showMoney && ((siteCents ?? 0) !== 0 || (showOffPlatform && offCents !== 0))) {
    channel.push({
      label: "No site",
      value: Math.max(siteCents ?? 0, 0),
      display: siteCents === null ? "—" : signedMoney(siteCents),
      color: "#4080FC",
    });
    if (showOffPlatform) {
      channel.push({
        label: "Fora da plataforma",
        value: Math.max(offCents, 0),
        display: signedMoney(offCents),
        color: "#FFBD38",
      });
    }
  }

  const sessions = view.sessions.map((session) => ({
    label: session.cancelled ? `${session.title} (cancelada)` : session.title,
    value: showMoney ? Math.max(session.moneyCents ?? 0, 0) : session.occupied,
    display: showMoney ? (session.moneyCents === null ? "—" : signedMoney(session.moneyCents)) : String(session.occupied),
    color: session.cancelled ? "#A1A1AA" : "#4080FC",
  }));

  const types = SITE_TYPES.filter((key) => people(view, key) > 0).map((key) => {
    const type = view.types.find((item) => item.key === key);
    return {
      label: type?.label ?? key,
      value: type?.people ?? 0,
      display: String(type?.people ?? 0),
      color: BUCKET_COLOR[key],
    };
  });

  const training = view.sessions.reduce((total, session) => total + session.training, 0);
  const worked: string[] = [];
  const improve: string[] = [];
  const suggestions: string[] = [];
  if (view.doorExpected > 0 && view.doorPercent >= 75) {
    worked.push(`O comparecimento ficou em ${view.doorPercent}% dos ingressos válidos.`);
  }
  if (capacity > 0 && occupancy >= 70) {
    worked.push(`A lotação chegou a ${occupancy}% dos lugares.`);
  }
  if (showMoney && (siteCents ?? 0) > 0 && offCents <= (siteCents ?? 0)) {
    worked.push("A maior parte do valor dos ingressos passou pelo site.");
  }
  if (worked.length === 0) {
    worked.push("O fechamento reúne os números do relatório, sem identificar quem comprou.");
  }
  if (view.doorExpected > 0 && view.doorPercent < 60) {
    improve.push("Muita gente com ingresso não passou na portaria.");
  }
  if (capacity > 0 && occupancy < 50) {
    improve.push("Sobrou lugar. A próxima edição pode ajustar a divulgação ou a capacidade.");
  }
  if (showMoney && offCents > 0 && (siteCents ?? 0) > 0 && offCents > (siteCents ?? 0) / 2) {
    improve.push("Uma parte grande do valor entrou fora do site.");
  }
  if (view.meiaRefused > 0) {
    improve.push("Houve meia-entrada recusada na conferência.");
  }
  if (improve.length === 0) {
    improve.push("Nada urgente neste recorte. Vale guardar estes números para a próxima edição.");
  }
  if (showOffPlatform && reclassified > 0) {
    suggestions.push("Nas próximas vendas de inteira fora do site, use o tipo Inteira vendida fora.");
  }
  if (view.doorExpected > 0 && view.doorPercent < 80) {
    suggestions.push("No dia, um lembrete para quem comprou ajuda o comparecimento.");
  }
  if (capacity > 0 && occupancy >= 90) {
    suggestions.push("A casa encheu. Na próxima, vale abrir outra sessão ou revisar a capacidade.");
  }
  suggestions.push("Quando abrir a próxima data, compartilhe de novo o link do evento.");

  return {
    audience,
    scoped: Boolean(view.scopedNote),
    kpis,
    channelTitle: showMoney ? "Receita por canal" : null,
    channel,
    sessionTitle: showMoney ? "Receita por sessão" : "Ingressos por sessão",
    sessionHint: showMoney ? "Valor dos ingressos no site." : "Quem ocupa lugar. Capacitação fica de fora.",
    sessions,
    typeTitle: "Ingressos do site por tipo",
    typeHint: training > 0 ? "Capacitação não entra aqui e não ocupa lugar." : "Pessoas. Casadinha conta cada pessoa.",
    types,
    gauges: view.sessions.map((session) => ({
      id: session.id,
      label: session.cancelled ? `${session.title} (cancelada)` : session.title,
      occupied: session.occupied,
      capacity: session.capacity,
      percent: session.percent,
      cancelled: session.cancelled,
    })),
    showOffPlatform,
    payments,
    paymentTotal: showOffPlatform ? signedMoney(offCents) : null,
    offPlatformNote:
      showOffPlatform && reclassified > 0
        ? reclassified === 1
          ? "1 inteira fora do site estava lançada como meia. O fechamento conta como inteira."
          : `${reclassified} inteiras fora do site estavam lançadas como meia. O fechamento conta como inteira.`
        : null,
    insights: [
      { title: "O que funcionou", items: take(worked) },
      { title: "O que melhorar", items: take(improve) },
      { title: "Sugestões", items: take(suggestions) },
    ],
  };
}

export type WrappedClose = {
  title: string;
  intro: string;
  lines: { label: string; value: string }[];
  /** Barras do site e de fora, no mesmo recorte do fechamento. Largura de 0 a 100. */
  bars: { label: string; width: number; color: string }[];
  checkInPercent: number;
  note: string;
  buttonLabel: string;
};

/**
 * Resumo do e-mail. Só admin e admin_dev veem taxa, tarifa e líquido.
 * Qualquer outro papel fica no recorte do organizador.
 * O total dos ingressos junta o site e o que entrou fora da plataforma.
 */
export function buildWrappedClose(role: string, payload: WrappedPayload): WrappedClose {
  const rate = checkInPercent(payload.present, payload.ticketsValid);
  const peopleLine = `${payload.present} de ${payload.ticketsValid}`;
  const site = payload.organizerCents;
  const off = payload.offPlatformCents;
  const sitePaid = Math.max(payload.ticketsValid - payload.siteBonusTickets, 0);
  const sold = sitePaid + payload.offPlatformTickets;
  const bonuses = payload.siteBonusTickets + payload.offPlatformBonusTickets;
  const refund =
    payload.refundedOrders > 0
      ? payload.refundedOrders === 1
        ? "1 pedido estornado"
        : `${payload.refundedOrders} pedidos estornados`
      : null;
  const split = [
    { label: "Total dos ingressos", value: signedMoney(site + off) },
    { label: "Receita no site", value: signedMoney(site) },
    { label: "Receita fora da plataforma", value: signedMoney(off) },
  ];
  const bars = channelBars(site, off);
  const tail = [
    { label: "Ingressos vendidos", value: String(sold) },
    { label: "Bônus e cortesias", value: String(bonuses) },
    { label: "Presentes", value: peopleLine },
    { label: "Comparecimento", value: `${rate}%` },
  ];
  if (showsFullCloseMoney(role)) {
    const lines = [
      ...split,
      { label: "O cliente pagou", value: formatMoney(payload.clientPaidCents) },
      { label: "Taxa de serviço bruta", value: formatMoney(payload.serviceFeeCents) },
      { label: "Tarifa do provedor", value: formatMoney(payload.providerFeeCents) },
      { label: "Taxa líquida", value: formatMoney(payload.netFeeCents) },
      ...tail,
    ];
    if (refund) lines.push({ label: "Estornos", value: refund });
    return {
      title: `Retrospectiva completa: ${payload.eventName}`,
      intro: `O evento chegou ao fim. O total dos ingressos junta o site e o que entrou fora da plataforma. A taxa e a tarifa do provedor ficam à parte.`,
      lines,
      bars,
      checkInPercent: rate,
      note: "A retrospectiva completa está no painel e só abre com o seu login. O que entrou fora do site não entra na taxa nem na tarifa.",
      buttonLabel: "Abrir a retrospectiva no painel",
    };
  }
  const lines = [...split, ...tail];
  if (refund) lines.push({ label: "Estornos", value: refund });
  return {
    title: `Retrospectiva: ${payload.eventName}`,
    intro: `O evento chegou ao fim. O total dos ingressos junta o que entrou no site e o que entrou fora da plataforma.`,
    lines,
    bars,
    checkInPercent: rate,
    note: "O repasse por PIX, em até 5 dias úteis, cobre só o que passou pelo site. O fechamento abre com o seu login.",
    buttonLabel: "Ver a retrospectiva",
  };
}

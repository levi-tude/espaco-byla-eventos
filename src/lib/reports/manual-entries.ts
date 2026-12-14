/**
 * "Recebido fora da plataforma": dinheiro do evento que não passou pelo Mercado Pago.
 * Fica separado do financeiro da plataforma (não entra em repasse, taxa nem tarifa) e só
 * aparece como total geral no fim. A conta de destino só vem para quem é Admin: a função do
 * banco nem devolve esse campo para o dono do evento, e o parser também não o copia.
 */

import { formatMoney } from "@/lib/domain/service-fee";

/** Tipos que o banco aceita ao gravar. `inteira_fora` entrou em 14/12/2026. */
export const MANUAL_KINDS = ["diferenca_meia", "meia_fora", "inteira_fora", "correcao"] as const;
export type ManualKind = (typeof MANUAL_KINDS)[number];

export const MANUAL_KIND_LABEL: Record<ManualKind, string> = {
  diferenca_meia: "Diferença de meia",
  meia_fora: "Meia vendida fora",
  inteira_fora: "Inteira vendida fora",
  correcao: "Correção",
};

export const MANUAL_DESCRIPTION_MIN = 3;
export const MANUAL_DESCRIPTION_MAX = 140;
export const MANUAL_ACCOUNT_MIN = 3;
export const MANUAL_ACCOUNT_MAX = 60;
export const MANUAL_NOTE_MAX = 300;
export const MANUAL_CORRECTION_NOTE_MIN = 5;

export type ManualEntry = {
  id: string;
  sessionId: string | null;
  kind: ManualKind;
  description: string;
  amountCents: number;
  /** Só Admin. `null` para o dono do evento. */
  account: string | null;
  note: string | null;
  quantity: number | null;
  paymentMethod: string | null;
};

export type ManualEntries = {
  /** `true` = Admin (vê a conta de destino). */
  full: boolean;
  totalCents: number;
  entries: ManualEntry[];
};

type Raw = Record<string, unknown>;

function isRecord(value: unknown): value is Raw {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function int(value: unknown): number {
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : Number.NaN;
  return Number.isFinite(n) ? Math.trunc(n) : 0;
}

export function isManualKind(value: unknown): value is ManualKind {
  return typeof value === "string" && (MANUAL_KINDS as readonly string[]).includes(value);
}

export function parseManualEntries(data: unknown): ManualEntries | null {
  if (!isRecord(data) || !Array.isArray(data.entries)) return null;
  const full = data.full === true;
  const entries = data.entries.flatMap((row): ManualEntry[] => {
    if (!isRecord(row)) return [];
    const id = str(row.id);
    const description = str(row.description);
    if (!id || !description || !isManualKind(row.kind)) return [];
    return [
      {
        id,
        sessionId: str(row.session_id),
        kind: row.kind,
        description,
        amountCents: int(row.amount_cents),
        account: full ? str(row.destination_account) : null,
        note: str(row.note),
        quantity: int(row.quantity) >= 1 && int(row.quantity) <= 30 ? int(row.quantity) : null,
        paymentMethod: str(row.payment_method),
      },
    ];
  });
  return {
    full,
    totalCents: entries.reduce((total, entry) => total + entry.amountCents, 0),
    entries,
  };
}

export type ManualRowView = {
  id: string;
  index: number;
  description: string;
  sessionId: string | null;
  sessionLabel: string;
  kind: ManualKind;
  kindLabel: string;
  amount: string;
  amountCents: number;
  account: string | null;
  note: string | null;
  quantity: number | null;
  paymentMethod: string | null;
};

export type ManualView = {
  rows: ManualRowView[];
  showAccount: boolean;
  totalCents: number;
  total: string;
  /** "O cliente pagou" na plataforma. `null` se o financeiro não carregou. */
  platform: string | null;
  platformCents: number | null;
  grand: string | null;
  grandCents: number | null;
  intro: string;
};

export const MANUAL_NO_SESSION_LABEL = "Sessão não informada";

export function buildManualView(input: {
  manual: ManualEntries;
  /** A conta de destino só aparece quando o relatório é do Admin (financeiro completo). */
  allowAccount: boolean;
  platformCents: number | null;
  sessionLabels: ReadonlyMap<string, string>;
}): ManualView {
  const showAccount = input.manual.full && input.allowAccount;
  const rows = input.manual.entries.map((entry, index): ManualRowView => ({
    id: entry.id,
    index: index + 1,
    description: entry.description,
    sessionId: entry.sessionId,
    sessionLabel: entry.sessionId ? (input.sessionLabels.get(entry.sessionId) ?? "Sessão") : MANUAL_NO_SESSION_LABEL,
    kind: entry.kind,
    kindLabel: MANUAL_KIND_LABEL[entry.kind],
    amount: formatSigned(entry.amountCents),
    amountCents: entry.amountCents,
    account: showAccount ? entry.account : null,
    note: entry.note,
    quantity: entry.quantity,
    paymentMethod: entry.paymentMethod,
  }));
  const totalCents = rows.reduce((total, row) => total + row.amountCents, 0);
  return {
    rows,
    showAccount,
    totalCents,
    total: formatMoney(totalCents),
    platform: input.platformCents === null ? null : formatMoney(input.platformCents),
    platformCents: input.platformCents,
    grand: input.platformCents === null ? null : formatMoney(input.platformCents + totalCents),
    grandCents: input.platformCents === null ? null : input.platformCents + totalCents,
    intro: input.allowAccount
      ? "Este dinheiro não passou pelo Mercado Pago: foi pago direto, em outra conta. Por isso ele não entra no repasse nem na taxa de serviço. Fica registrado aqui para o fechamento do evento."
      : "Este dinheiro foi pago direto, fora do site. Ele entra no fechamento e não altera o repasse dos ingressos vendidos aqui.",
  };
}

/** Valor com sinal só quando for negativo (correção): "R$ 25,00" ou "− R$ 5,00". */
function formatSigned(cents: number): string {
  return cents < 0 ? `− ${formatMoney(Math.abs(cents))}` : formatMoney(cents);
}

export type ManualInput = {
  eventId: string;
  sessionId: string | null;
  kind: ManualKind;
  description: string;
  amountCents: number;
  account: string;
  note: string | null;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_CENTS = 10_000_000;

/** Mesmas regras do banco. Devolve a mensagem pronta para a tela quando algo não serve. */
export function normalizeManualInput(raw: unknown): { ok: true; value: ManualInput } | { ok: false; error: string } {
  const input = isRecord(raw) ? raw : {};
  const eventId = typeof input.eventId === "string" ? input.eventId : "";
  if (!UUID.test(eventId)) return { ok: false, error: "Evento inválido." };
  const sessionId = input.sessionId === null || input.sessionId === undefined || input.sessionId === "" ? null : input.sessionId;
  if (sessionId !== null && (typeof sessionId !== "string" || !UUID.test(sessionId))) {
    return { ok: false, error: "Sessão inválida." };
  }
  if (!isManualKind(input.kind)) return { ok: false, error: "Escolha o tipo do recebimento." };
  const kind = input.kind;
  const description = typeof input.description === "string" ? input.description.trim() : "";
  if (
    description.length < MANUAL_DESCRIPTION_MIN ||
    description.length > MANUAL_DESCRIPTION_MAX ||
    /[\r\n]/.test(description)
  ) {
    return { ok: false, error: `A descrição precisa ter de ${MANUAL_DESCRIPTION_MIN} a ${MANUAL_DESCRIPTION_MAX} caracteres, numa linha só.` };
  }
  const amount = input.amountCents;
  if (
    typeof amount !== "number" ||
    !Number.isSafeInteger(amount) ||
    amount === 0 ||
    Math.abs(amount) > MAX_CENTS ||
    (kind !== "correcao" && amount < 0)
  ) {
    return { ok: false, error: "Informe um valor válido." };
  }
  const account = typeof input.account === "string" ? input.account.trim() : "";
  if (account.length < MANUAL_ACCOUNT_MIN || account.length > MANUAL_ACCOUNT_MAX || /[\r\n]/.test(account)) {
    return { ok: false, error: `Informe a conta de destino (de ${MANUAL_ACCOUNT_MIN} a ${MANUAL_ACCOUNT_MAX} caracteres).` };
  }
  let note: string | null = null;
  if (input.note !== null && input.note !== undefined) {
    if (typeof input.note !== "string") return { ok: false, error: "Observação inválida." };
    note = input.note.trim() || null;
  }
  if (note !== null && note.length > MANUAL_NOTE_MAX) {
    return { ok: false, error: `A observação pode ter até ${MANUAL_NOTE_MAX} caracteres.` };
  }
  if (kind === "correcao" && (note === null || note.length < MANUAL_CORRECTION_NOTE_MIN)) {
    return { ok: false, error: "Explique a correção na observação (mínimo de 5 caracteres)." };
  }
  return { ok: true, value: { eventId, sessionId, kind, description, amountCents: amount, account, note } };
}

/**
 * Tipos e leitura do payload da retrospectiva por e-mail.
 * Os números vêm das funções do banco (os mesmos saldos do relatório).
 */

export const WRAPPED_ROLES = ["admin", "organizador"] as const;

export type WrappedRole = (typeof WRAPPED_ROLES)[number];

export type WrappedPayload = {
  eventId: string;
  eventName: string;
  organizerId: string | null;
  ended: boolean;
  due: boolean;
  clientPaidCents: number;
  organizerCents: number;
  serviceFeeCents: number;
  providerFeeCents: number;
  netFeeCents: number;
  ticketsValid: number;
  present: number;
  refundedOrders: number;
  payoutDueDate: string | null;
  /** Soma de event_manual_entries, a mesma conta do fechamento. */
  offPlatformCents: number;
  /** Ingressos vendidos fora da plataforma. Bônus fica em offPlatformBonusTickets. */
  offPlatformTickets: number;
  offPlatformBonusTickets: number;
  /** Cortesias válidas no site. Incluem quem pagou fora. O bônus de verdade desconta esses. */
  siteBonusTickets: number;
  siteTypes: { label: string; count: number }[];
  siteMethods: { label: string; count: number; cents: number }[];
  offMethods: { label: string; count: number; cents: number }[];
};

export type WrappedStatus = {
  eventId: string;
  ended: boolean;
  due: boolean;
  adminSentAt: string | null;
  organizerSentAt: string | null;
};

/**
 * Decide se o e-mail da retrospectiva, e o link dele, mostra o dinheiro completo.
 * Só admin e admin_dev. Qualquer outro papel, inclusive um papel novo, fica
 * no recorte do organizador.
 */
export function showsFullCloseMoney(role: string): boolean {
  return role === "admin" || role === "admin_dev";
}

export function wrappedReportPath(role: string, eventId: string): string {
  const area = showsFullCloseMoney(role) ? "equipe" : "organizador";
  return `/${area}/eventos/${eventId}/relatorio`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function int(value: unknown): number {
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : Number.NaN;
  return Number.isFinite(n) ? Math.trunc(n) : 0;
}

function bool(value: unknown): boolean {
  return value === true;
}

function str(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

export function parseWrappedPayload(value: unknown): WrappedPayload | null {
  if (!isRecord(value)) return null;
  const eventId = str(value.event_id);
  const eventName = str(value.event_name);
  if (!eventId || !eventName) return null;
  return {
    eventId,
    eventName,
    organizerId: str(value.organizer_id),
    ended: bool(value.ended),
    due: bool(value.due),
    clientPaidCents: int(value.client_paid_cents),
    organizerCents: int(value.organizer_cents),
    serviceFeeCents: int(value.service_fee_cents),
    providerFeeCents: int(value.provider_fee_cents),
    netFeeCents: int(value.net_fee_cents),
    ticketsValid: int(value.tickets_valid),
    present: int(value.present),
    refundedOrders: int(value.refunded_orders),
    payoutDueDate: str(value.payout_due_date),
    offPlatformCents: 0,
    offPlatformTickets: 0,
    offPlatformBonusTickets: 0,
    siteBonusTickets: 0,
    siteTypes: [],
    siteMethods: [],
    offMethods: [],
  };
}

/** Linhas fora da plataforma para a mesma conta do fechamento. Sem conta de destino. */
export function parseOffPlatformRows(value: unknown): { kind: string; description: string; amountCents: number }[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((row) => {
    if (!isRecord(row)) return [];
    const kind = str(row.kind);
    const description = str(row.description);
    if (!kind || !description) return [];
    const quantity = int(row.quantity);
    return [
      {
        kind,
        description,
        amountCents: int(row.amount_cents),
        quantity: quantity >= 1 && quantity <= 30 ? quantity : null,
        paymentMethod: str(row.payment_method),
      },
    ];
  });
}

export function parseWrappedStatus(value: unknown): WrappedStatus | null {
  if (!isRecord(value)) return null;
  const eventId = str(value.event_id);
  if (!eventId) return null;
  return {
    eventId,
    ended: bool(value.ended),
    due: bool(value.due),
    adminSentAt: str(value.admin_sent_at),
    organizerSentAt: str(value.organizador_sent_at),
  };
}

export function parseDueWrappedList(value: unknown): { eventId: string; organizerId: string | null }[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((row) => {
    if (!isRecord(row)) return [];
    const eventId = str(row.event_id);
    return eventId ? [{ eventId, organizerId: str(row.organizer_id) }] : [];
  });
}

import type { SessionDraft, SessionLock } from "@/components/equipe/session-drafts";
import type { TicketTypesState } from "@/components/equipe/TicketTypesEditor";
import { eventDateFormatter } from "@/lib/datetime";
import { isUuid, TICKET_PRESETS, type TicketPreset } from "@/lib/domain/ticket-types";
import type { LockedField } from "@/lib/organizer/post-approval";

/** Rascunho local do formulário de evento: some sozinho depois de 7 dias. */
export const EVENT_FORM_DRAFT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const EVENT_FORM_DRAFT_DEBOUNCE_MS = 400;
export const EVENT_FORM_DRAFT_VERSION = 1;

const KEY_PREFIX = "acdh:event-form-draft:v1:";
const PRESETS = TICKET_PRESETS.map((item) => item.preset) as TicketPreset[];
const LOCKED_FIELDS = new Set<LockedField>(["nome", "local", "horario", "preco", "lotacao"]);

const LIMITS = {
  name: 500,
  venue: 500,
  description: 20_000,
  coverUrl: 2_000,
  sessions: 30,
  customs: 20,
  prices: 30,
  text: 200,
} as const;

export type EventFormDraftScope = "new" | string;

export type EventFormDraftFields = {
  name: string;
  venue: string;
  description: string;
  ticketTypes: TicketTypesState;
  sessions: SessionDraft[];
  coverImageUrl: string;
  coverNeedsReselect: boolean;
  accessCodeNeedsReselect: boolean;
};

export type EventFormDraft = EventFormDraftFields & {
  version: typeof EVENT_FORM_DRAFT_VERSION;
  savedAt: number;
};

type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function cleanText(value: unknown, max: number): string {
  return typeof value === "string" ? value.slice(0, max) : "";
}

/** Chave por pessoa e por modo (evento novo ou id do evento). */
export function eventFormDraftKey(userId: string, scope: EventFormDraftScope): string | null {
  if (!isUuid(userId)) return null;
  if (scope !== "new" && !isUuid(scope)) return null;
  return `${KEY_PREFIX}${userId}:${scope}`;
}

export function browserFormDraftStorage(): DraftStorage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function formatDraftSavedAt(savedAt: number): string {
  const date = new Date(savedAt);
  if (Number.isNaN(date.getTime())) return "";
  return eventDateFormatter({ dateStyle: "short", timeStyle: "short" }).format(date);
}

function cleanCoverUrl(value: unknown): string {
  const trimmed = cleanText(value, LIMITS.coverUrl).trim();
  if (!trimmed) return "";
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "http:" && url.protocol !== "https:") return "";
    return trimmed;
  } catch {
    return "";
  }
}

function cleanPrice(value: unknown): { onSale: boolean; price: string; maxUnits: string } | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  return {
    onSale: record.onSale !== false,
    price: cleanText(record.price, 20),
    maxUnits: cleanText(record.maxUnits, 10),
  };
}

function cleanLocked(value: unknown): SessionLock | undefined {
  if (!value || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  const fields = Array.isArray(record.fields)
    ? record.fields.filter((item): item is LockedField => typeof item === "string" && LOCKED_FIELDS.has(item as LockedField))
    : [];
  const capacity = typeof record.capacity === "number" && Number.isFinite(record.capacity) ? record.capacity : 0;
  const onSaleKeys = Array.isArray(record.onSaleKeys)
    ? record.onSaleKeys.filter((item): item is string => typeof item === "string").slice(0, LIMITS.prices)
    : [];
  return { fields, capacity, onSaleKeys };
}

function cleanSaved(value: unknown): SessionDraft["saved"] {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const num = (input: unknown) => (typeof input === "number" && Number.isFinite(input) ? input : 0);
  return {
    sold: num(record.sold),
    occupied: num(record.occupied),
    hasOrders: Boolean(record.hasOrders),
    liveOrders: Boolean(record.liveOrders),
    paidOrders: num(record.paidOrders),
    startsAt: cleanText(record.startsAt, 40),
    endsAt: cleanText(record.endsAt, 40),
  };
}

function cleanSession(value: unknown): SessionDraft | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const key = cleanText(record.key, 80);
  if (!key) return null;
  const prices: SessionDraft["prices"] = {};
  const rawPrices = record.prices && typeof record.prices === "object" ? (record.prices as Record<string, unknown>) : {};
  for (const [priceKey, priceValue] of Object.entries(rawPrices).slice(0, LIMITS.prices)) {
    const price = cleanPrice(priceValue);
    if (price) prices[cleanText(priceKey, 80)] = price;
  }
  const id = typeof record.id === "string" && isUuid(record.id) ? record.id : null;
  return {
    key,
    id,
    name: cleanText(record.name, LIMITS.text),
    startsAt: cleanText(record.startsAt, 40),
    endsAt: cleanText(record.endsAt, 40),
    capacity: cleanText(record.capacity, 10),
    inteiraQuota: cleanText(record.inteiraQuota, 10),
    meiaQuota: cleanText(record.meiaQuota, 10),
    prices,
    saved: cleanSaved(record.saved),
    locked: cleanLocked(record.locked),
  };
}

function hadUnlockCodeDraft(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const customs = (value as { customs?: unknown }).customs;
  if (!Array.isArray(customs)) return false;
  return customs.some((row) => {
    if (!row || typeof row !== "object") return false;
    return cleanText((row as { unlockCodeDraft?: unknown }).unlockCodeDraft, 1) !== "";
  });
}

function cleanTicketTypes(value: unknown): TicketTypesState | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const rawPresets = record.presets && typeof record.presets === "object" ? (record.presets as Record<string, unknown>) : {};
  const presets = Object.fromEntries(
    PRESETS.map((preset) => {
      const row = rawPresets[preset];
      const checked =
        row && typeof row === "object" ? Boolean((row as { checked?: unknown }).checked) : false;
      return [preset, { checked }];
    }),
  ) as TicketTypesState["presets"];

  const customs: TicketTypesState["customs"] = [];
  const rawCustoms = Array.isArray(record.customs) ? record.customs : [];
  for (const row of rawCustoms.slice(0, LIMITS.customs)) {
    if (!row || typeof row !== "object") continue;
    const item = row as Record<string, unknown>;
    const key = cleanText(item.key, 80);
    if (!key) continue;
    const people = item.peoplePerUnit;
    customs.push({
      key,
      id: typeof item.id === "string" && isUuid(item.id) ? item.id : null,
      name: cleanText(item.name, 60),
      peoplePerUnit:
        typeof people === "number" && Number.isInteger(people) && people >= 1 && people <= 10 ? people : 1,
      requiresCode: Boolean(item.requiresCode),
      hasUnlockCode: Boolean(item.hasUnlockCode),
      unlockCodeDraft: "",
    });
  }

  return { presets, customs };
}

function sanitizeFields(fields: EventFormDraftFields): EventFormDraftFields | null {
  const ticketTypes = cleanTicketTypes(fields.ticketTypes);
  if (!ticketTypes) return null;
  const sessions = (Array.isArray(fields.sessions) ? fields.sessions : [])
    .map((session) => cleanSession(session))
    .filter((session): session is SessionDraft => session !== null)
    .slice(0, LIMITS.sessions);
  if (!sessions.length) return null;
  return {
    name: cleanText(fields.name, LIMITS.name),
    venue: cleanText(fields.venue, LIMITS.venue),
    description: cleanText(fields.description, LIMITS.description),
    ticketTypes,
    sessions,
    coverImageUrl: cleanCoverUrl(fields.coverImageUrl),
    coverNeedsReselect: Boolean(fields.coverNeedsReselect),
    accessCodeNeedsReselect:
      Boolean(fields.accessCodeNeedsReselect) || hadUnlockCodeDraft(fields.ticketTypes),
  };
}

/** Texto estável para saber se o formulário mudou, sem código de acesso. */
export function eventFormDraftSnapshot(fields: EventFormDraftFields): string {
  const clean = sanitizeFields(fields);
  if (!clean) return "";
  return JSON.stringify(clean);
}

export function parseEventFormDraft(raw: string | null, now = Date.now()): EventFormDraft | null {
  if (!raw) return null;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!data || typeof data !== "object") return null;
  const record = data as Record<string, unknown>;
  if (record.version !== EVENT_FORM_DRAFT_VERSION) return null;
  const savedAt = record.savedAt;
  if (typeof savedAt !== "number" || !Number.isFinite(savedAt) || now - savedAt > EVENT_FORM_DRAFT_TTL_MS) {
    return null;
  }
  if (savedAt > now + 60_000) return null;
  const fields = sanitizeFields({
    name: record.name as string,
    venue: record.venue as string,
    description: record.description as string,
    ticketTypes: record.ticketTypes as TicketTypesState,
    sessions: record.sessions as SessionDraft[],
    coverImageUrl: record.coverImageUrl as string,
    coverNeedsReselect: Boolean(record.coverNeedsReselect),
    accessCodeNeedsReselect: Boolean(record.accessCodeNeedsReselect),
  });
  if (!fields) return null;
  return { version: EVENT_FORM_DRAFT_VERSION, savedAt, ...fields };
}

export function readEventFormDraft(
  storage: DraftStorage | null,
  userId: string,
  scope: EventFormDraftScope,
  now = Date.now(),
): EventFormDraft | null {
  const key = eventFormDraftKey(userId, scope);
  if (!storage || !key) return null;
  try {
    const raw = storage.getItem(key);
    const draft = parseEventFormDraft(raw, now);
    if (raw && !draft) storage.removeItem(key);
    return draft;
  } catch {
    return null;
  }
}

export function writeEventFormDraft(
  storage: DraftStorage | null,
  userId: string,
  scope: EventFormDraftScope,
  fields: EventFormDraftFields,
  now = Date.now(),
) {
  const key = eventFormDraftKey(userId, scope);
  if (!storage || !key) return;
  const clean = sanitizeFields(fields);
  if (!clean) return;
  try {
    storage.setItem(
      key,
      JSON.stringify({ version: EVENT_FORM_DRAFT_VERSION, savedAt: now, ...clean }),
    );
  } catch {
    // Sem armazenamento: segue sem rascunho local.
  }
}

export function clearEventFormDraft(
  storage: DraftStorage | null,
  userId: string,
  scope: EventFormDraftScope,
) {
  const key = eventFormDraftKey(userId, scope);
  if (!storage || !key) return;
  try {
    storage.removeItem(key);
  } catch {
    // Sem armazenamento: nada a apagar.
  }
}

/** O rascunho salvo é diferente do que está no formulário agora? */
export function eventFormDraftDiffers(draft: EventFormDraftFields, current: EventFormDraftFields): boolean {
  return eventFormDraftSnapshot(draft) !== eventFormDraftSnapshot(current);
}

/**
 * Linhas novas usam chaves sequenciais ("novo-1", "sessao-nova-1") que recomeçam a
 * cada carga da página; troca as do rascunho por chaves únicas para não colidir com
 * linhas criadas depois, mantendo os preços ligados ao tipo certo.
 */
export function rekeyRestoredDraft(
  fields: Pick<EventFormDraftFields, "ticketTypes" | "sessions">,
  makeKey: (prefix: string) => string,
): Pick<EventFormDraftFields, "ticketTypes" | "sessions"> {
  const customMap = new Map<string, string>();
  const customs = fields.ticketTypes.customs.map((row) => {
    if (row.id) return row;
    const key = makeKey("rascunho-tipo");
    customMap.set(`custom:${row.key}`, `custom:${key}`);
    return { ...row, key };
  });
  const sessions = fields.sessions.map((session) => {
    const prices = Object.fromEntries(
      Object.entries(session.prices).map(([key, price]) => [customMap.get(key) ?? key, price]),
    );
    return { ...session, key: session.id ? session.key : makeKey("rascunho-sessao"), prices };
  });
  return { ticketTypes: { ...fields.ticketTypes, customs }, sessions };
}

/**
 * Edição: situação de venda e travas vêm sempre do banco, nunca do rascunho.
 * Sessão salva que sumiu do banco volta como sessão nova.
 */
export function mergeDraftSessionsWithSaved(
  draftSessions: SessionDraft[],
  savedSessions: SessionDraft[],
): SessionDraft[] {
  const byId = new Map(savedSessions.filter((s) => s.id).map((s) => [s.id as string, s]));
  return draftSessions.map((session) => {
    if (!session.id) return { ...session, saved: null, locked: undefined };
    const current = byId.get(session.id);
    if (!current) return { ...session, id: null, saved: null, locked: undefined };
    return { ...session, saved: current.saved, locked: current.locked };
  });
}

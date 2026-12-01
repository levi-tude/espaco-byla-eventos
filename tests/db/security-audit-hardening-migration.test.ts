import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { ORGANIZER_TERMS_VERSION } from "@/lib/legal/organizer-terms";

const DIR = join(__dirname, "..", "..", "supabase", "migrations");
const FILE = "20261202100000_security_audit_hardening.sql";
const raw = readFileSync(join(DIR, FILE), "utf8");
const sql = raw.replace(/--.*$/gm, "").toLowerCase();

function section(name: string): string {
  const start = raw.indexOf(`-- @@${name}`);
  const end = raw.indexOf(`-- @@end ${name}`);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return raw.slice(start, end).replace(/--.*$/gm, "").toLowerCase();
}

describe("migration do endurecimento da auditoria de segurança", () => {
  it("está na pasta e não apaga nada nem mexe em dados (só a configuração nova)", () => {
    expect(readdirSync(DIR)).toContain(FILE);
    expect(sql).not.toMatch(/drop table|drop column|delete from|truncate/);
    const updates = [...sql.matchAll(/^\s*update public\.(\w+)/gm)].map((m) => m[1]);
    expect(updates).toEqual(["organizer_settings"]);
    expect(raw).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
  });

  it("[alto] sessão nova: gatilho em INSERT e UPDATE OF sales_open; nasce fechada se o evento já vende", () => {
    expect(sql).toContain("drop trigger event_sessions_guard_organizer_pix on public.event_sessions;");
    expect(sql).toMatch(/before insert or update of sales_open on public\.event_sessions/);
    const guard = section("event_sessions_guard_organizer_pix");
    expect(guard).toContain("if tg_op = 'insert' then");
    expect(guard).toContain("new.sales_open := false");
    expect(guard).toContain("v_event_open");
    expect(guard).toContain("raise exception 'org_estado:sem_pix'");
    expect(guard).toContain("raise exception 'org_estado:termos'");
  });

  it("[médio] Termos: versão mínima igual à do app e trava ao abrir vendas do evento", () => {
    expect(raw).toContain(`set min_terms_version = '${ORGANIZER_TERMS_VERSION}' where id = 1`);
    const outdated = section("organizer_terms_outdated");
    expect(outdated).toContain("security definer set search_path = ''");
    expect(outdated).toContain("op.terms_version < s.min_terms_version");
    const events = section("events_guard_organizer");
    expect(events).toContain("raise exception 'org_estado:sem_pix'");
    expect(events).toContain("raise exception 'org_estado:termos'");
    expect(events).toContain("raise exception 'org_dono: o dono do evento não muda.'");
    expect(sql).toMatch(/revoke all on function public\.organizer_terms_outdated\(uuid\) from public, anon;/);
  });

  it("[médio] anon perde a tabela inteira de events e ganha só as colunas públicas", () => {
    expect(sql).toContain("revoke select on table public.events from anon;");
    const grant = sql.match(/grant select \(([\s\S]*?)\) on table public\.events to anon;/);
    expect(grant).not.toBeNull();
    const cols = grant![1].split(",").map((c) => c.trim());
    for (const internal of ["approval_note", "approval_decided_by", "approval_decided_at", "submitted_at", "deleted_by"]) {
      expect(cols).not.toContain(internal);
    }
    for (const needed of ["id", "slug", "name", "description", "venue", "starts_at", "cover_image_url", "sales_open", "deleted_at"]) {
      expect(cols).toContain(needed);
    }
    expect(sql).not.toMatch(/(revoke|grant)[^;]*public\.events[^;]*authenticated/);
  });

  it("[médio] tipo restrito: checkout exige o hash por item e session_ticket_types esconde do público", () => {
    const checkout = section("create_checkout_order");
    expect(checkout).toContain("tt.unlock_code_hash is distinct from (v_item ->> 'unlock_code_hash')");
    expect(checkout).toContain("raise exception 'tipo_restrito:");
    expect(checkout).not.toContain("security definer");
    expect(sql).toMatch(
      /grant execute on function public\.create_checkout_order\(uuid, text, text, text, text, text, jsonb, text, uuid, integer, integer, text\) to service_role;/,
    );
    expect(sql).not.toMatch(/grant execute on function public\.create_checkout_order[^;]*(anon|authenticated)/);
    expect(sql).toMatch(/alter policy session_ticket_types_public_read[\s\S]*?and tt\.unlock_code_hash is null/);
  });

  it("o corpo do checkout é o de antes mais a checagem (nada mais mudou)", () => {
    const previous = readFileSync(join(DIR, "20261113160000_unlock_extra_capacity.sql"), "utf8");
    const start = previous.indexOf("create or replace function public.create_checkout_order(");
    const end = previous.indexOf("$$;", start) + 3;
    const before = previous.slice(start, end);
    const after = raw.slice(raw.indexOf("create or replace function public.create_checkout_order("), raw.indexOf("-- @@end create_checkout_order")).trim();
    const added = after.replace(before.split("    v_type_ids := v_type_ids || v_type_id;")[0], "");
    expect(after.startsWith(before.split("    v_type_ids := v_type_ids || v_type_id;")[0])).toBe(true);
    expect(added.split("    v_type_ids := v_type_ids || v_type_id;")[1].trim()).toBe(
      before.split("    v_type_ids := v_type_ids || v_type_id;")[1].trim(),
    );
  });
});

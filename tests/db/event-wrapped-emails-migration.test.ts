import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const FILE = "20261129140000_event_wrapped_emails.sql";
const raw = readFileSync(join(__dirname, "..", "..", "supabase", "migrations", FILE), "utf8");
const sql = raw.replace(/--.*$/gm, "").toLowerCase();

function section(name: string): string {
  const start = raw.indexOf(`-- @@${name}`);
  const end = raw.indexOf(`-- @@end ${name}`);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return raw.slice(start, end).replace(/--.*$/gm, "").toLowerCase();
}

describe("migration da retrospectiva por e-mail", () => {
  it("é aditiva: cria a tabela e as funções, sem mexer no relatório nem no check-in", () => {
    expect(sql).toContain("create table if not exists public.event_wrapped_emails");
    expect(sql).toContain("create or replace function public.event_wrapped_payload(");
    expect(sql).toContain("create or replace function public.claim_event_wrapped_email(");
    expect(sql).not.toMatch(/drop table|drop column|alter table public\.(orders|tickets|events|event_manual_entries)/);
    expect(sql).not.toContain("check_in_ticket");
    expect(sql).not.toContain("event_report_finance");
  });

  it("não leva dado de evento, cliente, e-mail ou conta pix", () => {
    expect(raw).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
    expect(sql).not.toMatch(/buyer_name|buyer_email|buyer_phone|public_token|destination_account|pix_key|alert_email/);
  });

  it("a tabela é só histórico: rls ligada, sem acesso direto e sem política", () => {
    expect(sql).toContain("alter table public.event_wrapped_emails enable row level security;");
    expect(sql).toContain("revoke all on table public.event_wrapped_emails from public, anon, authenticated, service_role;");
    expect(sql).not.toMatch(/grant[^;]*on table[^;]*event_wrapped_emails/);
    expect(sql).not.toContain("create policy");
    expect(sql).toContain("primary key (event_id, recipient_role)");
    expect(sql).toContain("recipient_role in ('admin', 'organizador')");
  });

  it("os números reusam os saldos do relatório e não leem a tarifa do organizador no payload cru", () => {
    const payload = section("event_wrapped_payload");
    expect(payload).toContain("public.organizer_event_balance(p_event_id)");
    expect(payload).toContain("public.event_fee_balance(p_event_id)");
    expect(payload).toContain("'client_paid_cents'");
    expect(payload).toContain("'organizer_cents'");
    expect(payload).toContain("'service_fee_cents'");
    expect(payload).toContain("'provider_fee_cents'");
    expect(payload).toContain("'net_fee_cents'");
    expect(payload).not.toMatch(/buyer_|public_token|destination_account/);
    expect(payload).not.toContain("auth.uid()");
  });

  it("o envio automático espera o d+1 e só vale por 7 dias; o fim das sessões é à parte", () => {
    expect(section("event_wrapped_ended")).toContain("coalesce(s.ends_at, s.starts_at) > now()");
    const due = section("event_wrapped_due");
    expect(due).toContain("public.event_wrapped_ended(p_event_id)");
    expect(due).toContain("public.event_fee_due_date(p_event_id)");
    expect(due).toContain("::date - 7");
    expect(section("list_due_event_wrapped")).toContain("public.event_wrapped_due(e.id)");
  });

  it("a reivindicação é idempotente: enviado não se repete e falha pode tentar de novo", () => {
    const claim = section("claim_event_wrapped_email");
    expect(claim).toContain("on conflict (event_id, recipient_role) do nothing");
    expect(claim).toContain("return 'already_sent'");
    expect(claim).toContain("return 'in_progress'");
    expect(claim).toContain("return 'claimed'");
    expect(section("mark_event_wrapped_email_sent")).toContain("and w.sent_at is null");
    expect(section("release_event_wrapped_email")).toContain("and w.sent_at is null");
  });

  it("só service_role executa; anon e authenticated ficam de fora", () => {
    expect(sql.match(/security definer/g)?.length).toBe(8);
    expect(sql.match(/set search_path = ''/g)?.length).toBe(8);
    expect(sql).not.toMatch(/grant execute[^;]*to authenticated/);
    expect(sql).not.toMatch(/grant execute[^;]*to anon/);
    expect(sql).toContain("grant execute on function public.event_wrapped_payload(uuid) to service_role;");
    expect(sql).toContain("grant execute on function public.claim_event_wrapped_email(uuid, text) to service_role;");
    expect(sql).toContain("grant execute on function public.list_due_event_wrapped() to service_role;");
    expect(sql).toContain(
      "revoke all on function public.event_wrapped_payload(uuid) from public, anon, authenticated, service_role;",
    );
  });
});

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const FILE = "20261129100000_event_manual_entries.sql";
const raw = readFileSync(join(__dirname, "..", "..", "supabase", "migrations", FILE), "utf8");
const sql = raw.replace(/--.*$/gm, "").toLowerCase();

function section(name: string): string {
  const start = raw.indexOf(`-- @@${name}`);
  const end = raw.indexOf(`-- @@end ${name}`);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return raw.slice(start, end).replace(/--.*$/gm, "").toLowerCase();
}

describe("migration do recebido fora da plataforma", () => {
  it("é aditiva: não mexe no check-in, nos pedidos, nos repasses nem na taxa", () => {
    expect(sql).toContain("create table if not exists public.event_manual_entries");
    expect(sql).not.toMatch(/drop table|drop column|alter table public\.(orders|tickets|events|order_items)/);
    expect(sql).not.toContain("check_in_ticket");
    expect(sql).not.toContain("organizer_payouts");
    expect(sql).not.toContain("service_fee_payouts");
    expect(sql).not.toMatch(/create index (?!if not exists)/);
  });

  it("não leva dado de nenhum evento: sem nomes, telefone, chave Pix ou lançamento inserido", () => {
    // o único insert é o da função de gravação, com parâmetros (nunca valores fixos)
    expect(sql.match(/insert into public\.event_manual_entries/g)?.length).toBe(1);
    expect(section("record_event_manual_entry")).toContain("insert into public.event_manual_entries");
    expect(raw).not.toMatch(/\d{10,}/);
    expect(raw).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
  });

  it("a tabela é só histórico: RLS ligada, sem nenhum acesso direto, imutável", () => {
    expect(sql).toContain("alter table public.event_manual_entries enable row level security;");
    expect(sql).toContain("revoke all on table public.event_manual_entries from public, anon, authenticated, service_role;");
    expect(sql).not.toMatch(/grant[^;]*on table[^;]*event_manual_entries/);
    expect(sql).not.toContain("create policy");
    expect(sql).toContain("before update or delete on public.event_manual_entries");
    expect(sql).toContain("before truncate on public.event_manual_entries");
    expect(sql.match(/public\.reject_finance_record_change\(\)/g)?.length).toBe(2);
  });

  it("valida tipo, valor, textos e a correção com motivo", () => {
    expect(sql).toContain("check (kind in ('diferenca_meia', 'meia_fora', 'correcao'))");
    expect(sql).toContain("(kind = 'correcao' and amount_cents <> 0) or (kind <> 'correcao' and amount_cents > 0)");
    expect(sql).toContain("abs(amount_cents) <= 10000000");
    expect(sql).toContain("kind <> 'correcao' or (note is not null and char_length(btrim(note)) >= 5)");
  });

  it("as duas funções são security definer, conferem a sessão e só authenticated executa", () => {
    expect(sql.match(/security definer/g)?.length).toBe(2);
    expect(sql.match(/set search_path = ''/g)?.length).toBe(2);
    expect(sql.match(/auth\.uid\(\)/g)?.length).toBe(2);
    expect(sql.match(/public\.session_is_verified\(\)/g)?.length).toBe(2);
    expect(sql.match(/public\.actor_event_access\(p_actor, p_event_id\)/g)?.length).toBe(2);
    expect(sql).toContain("grant execute on function public.event_manual_entries_report(uuid, uuid) to authenticated;");
    expect(sql).toContain(
      "grant execute on function public.record_event_manual_entry(uuid, uuid, uuid, text, text, integer, text, text) to authenticated;",
    );
    expect(sql).toContain("revoke all on function public.event_manual_entries_report(uuid, uuid) from public, anon, authenticated, service_role;");
    expect(sql).not.toMatch(/grant[^;]*to[^;]*\b(anon|service_role)\b/);
  });

  it("leitura: só o Admin vê a conta, o dono vê sem a conta, secretaria, desenvolvedor e outros não veem", () => {
    const report = section("event_manual_entries_report");
    expect(report).toContain("v_access = 'equipe'");
    expect(report).toContain("public.staff_finance_role(p_actor) is distinct from 'admin'");
    expect(report).toContain("elsif v_access = 'dono'");
    expect(report).toContain("else\n    raise exception 'relatorio_acesso");
    // a conta de destino só entra no ramo do Admin (v_full)
    expect(report.split("'destination_account'").length - 1).toBe(1);
    expect(report.indexOf("when v_full then")).toBeLessThan(report.indexOf("'destination_account'"));
    expect(report.indexOf("'destination_account'")).toBeLessThan(report.indexOf("else jsonb_build_object"));
    expect(report).not.toMatch(/buyer_name|buyer_email|buyer_phone|public_token/);
  });

  it("gravação: só Admin (admin_dev só lê), sessão do próprio evento, log sem dado sensível", () => {
    const record = section("record_event_manual_entry");
    expect(record).toContain("v_access is distinct from 'equipe'");
    expect(record).toContain("public.assert_finance_admin(p_actor, true)");
    expect(record).toContain("s.id = p_session_id and s.event_id = p_event_id");
    expect(record).toContain("'recebimento_fora_lancado'");
    const audit = record.slice(record.indexOf("public.log_audit("));
    expect(audit).toContain("'entry_id'");
    expect(audit).not.toMatch(/p_account|p_description|v_account|v_description|v_note/);
    expect(sql).toContain("'recebimento_fora_lancado'\n]::text[]));");
  });

  it("mantém todas as ações que o audit_log já aceitava", () => {
    const previous = readFileSync(
      join(__dirname, "..", "..", "supabase", "migrations", "20261128160000_event_report.sql"),
      "utf8",
    );
    const actions = (text: string) => {
      const block = /array\[([\s\S]*?)\]::text\[\]/.exec(text.replace(/--.*$/gm, ""))?.[1] ?? "";
      return [...block.matchAll(/'([a-z_]+)'/g)].map((match) => match[1]);
    };
    const before = actions(previous);
    const after = actions(raw);
    expect(before.length).toBeGreaterThan(30);
    for (const action of before) expect(after).toContain(action);
    expect(after.filter((action) => !before.includes(action))).toEqual(["recebimento_fora_lancado"]);
  });
});

describe("migration que devolve a leitura ao admin_dev", () => {
  const FILE2 = "20261129120000_event_manual_entries_read_dev.sql";
  const raw2 = readFileSync(join(__dirname, "..", "..", "supabase", "migrations", FILE2), "utf8");
  const sql2 = raw2.replace(/--.*$/gm, "").toLowerCase();

  it("só troca o corpo da função de leitura: sem tabela, sem dado, sem gravação", () => {
    expect(sql2).toContain("create or replace function public.event_manual_entries_report(");
    expect(sql2).not.toMatch(/create table|insert into|alter table|drop /);
    expect(sql2).not.toContain("record_event_manual_entry");
    expect(raw2).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
  });

  it("admin e admin_dev leem; secretaria não; dono não vê a conta de destino", () => {
    expect(sql2).toContain("public.staff_finance_role(p_actor) not in ('admin', 'admin_dev')");
    expect(sql2).toContain("elsif v_access = 'dono'");
    expect(sql2.split("'destination_account'").length - 1).toBe(1);
    expect(sql2.indexOf("when v_full then")).toBeLessThan(sql2.indexOf("'destination_account'"));
    expect(sql2.indexOf("'destination_account'")).toBeLessThan(sql2.indexOf("else jsonb_build_object"));
  });

  it("segue security definer, confere a sessão e só authenticated executa", () => {
    expect(sql2).toContain("security definer");
    expect(sql2).toContain("set search_path = ''");
    expect(sql2).toContain("auth.uid()");
    expect(sql2).toContain("public.session_is_verified()");
    expect(sql2).toContain("public.actor_event_access(p_actor, p_event_id)");
    expect(sql2).toContain("revoke all on function public.event_manual_entries_report(uuid, uuid) from public, anon, authenticated, service_role;");
    expect(sql2).toContain("grant execute on function public.event_manual_entries_report(uuid, uuid) to authenticated;");
    expect(sql2).not.toMatch(/grant[^;]*to[^;]*\b(anon|service_role)\b/);
  });
});

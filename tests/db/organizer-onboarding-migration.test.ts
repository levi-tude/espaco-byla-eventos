import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const DIR = join(__dirname, "..", "..", "supabase", "migrations");
const FILE = "20261201100000_organizer_onboarding_ux.sql";
const raw = readFileSync(join(DIR, FILE), "utf8");
const sql = raw.replace(/--.*$/gm, "").toLowerCase();

function section(name: string): string {
  const start = raw.indexOf(`-- @@${name}`);
  const end = raw.indexOf(`-- @@end ${name}`);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return raw.slice(start, end).replace(/--.*$/gm, "").toLowerCase();
}

describe("migration do cadastro do organizador mais leve", () => {
  it("não apaga nada nem mexe em dados existentes", () => {
    expect(sql).not.toMatch(/drop table|drop column|delete from|truncate/);
    expect(sql).not.toMatch(/update public\.organizer_profiles\s+set(?![\s\S]*where op\.user_id = p_actor)/);
    expect(raw).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
    // Nenhum CPF/CNPJ/telefone fixo (só sql sem comentários; os comentários citam migrations).
    expect(sql).not.toMatch(/\d{11,}/);
  });

  it("só as 4 colunas do PIX ficam opcionais, e só todas juntas", () => {
    const dropped = [...sql.matchAll(/alter column (\w+) drop not null/g)].map((m) => m[1]).sort();
    expect(dropped).toEqual(["pix_holder_document", "pix_holder_name", "pix_key", "pix_key_type"]);
    expect(sql).not.toMatch(/(terms_version|terms_accepted_at|full_name|public_name|phone|invite_id)\s+drop not null/);
    expect(sql).toMatch(/add constraint organizer_profiles_pix_all_or_none check \([\s\S]*?\);/);
    expect(sql).not.toMatch(/organizer_profiles_pix_all_or_none[^;]*not valid/);
    expect(sql).toMatch(
      /organizer_profiles_pix_details_check check \(\s*pix_key_type is null\s+or public\.pix_details_problem\(/,
    );
  });

  it("o histórico aceita todas as ações de antes, mais pix_cadastrado", () => {
    const actions = (text: string) => {
      const match = text.match(/audit_log_action_check check \(action = any \(array\[([\s\S]*?)\]/i);
      expect(match).not.toBeNull();
      return [...match![1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
    };
    const previous = actions(readFileSync(join(DIR, "20261130140000_assign_house_event_organizer.sql"), "utf8").replace(/--.*$/gm, ""));
    const next = actions(sql);
    expect(next).toEqual(expect.arrayContaining(previous));
    expect(next.filter((a) => !previous.includes(a))).toEqual(["pix_cadastrado"]);
  });

  it("sem PIX não envia para aprovação nem abre vendas (evento e sessão), só nas transições", () => {
    const guard = section("events_guard_organizer");
    expect(guard).toContain("raise exception 'org_estado:sem_pix'");
    expect(guard).toContain("old.approval_status is distinct from 'em_analise'");
    expect(guard).toContain("not old.sales_open");
    expect(guard).toContain("raise exception 'org_dono: o dono do evento não muda.'");
    const sessions = section("event_sessions_guard_organizer_pix");
    expect(sessions).toContain("new.sales_open and not old.sales_open");
    expect(sql).toContain("before update of sales_open on public.event_sessions");
    const missing = section("organizer_pix_missing");
    expect(missing).toContain("security definer");
    expect(missing).toContain("staff_profiles");
  });

  it("entrada direta: só o servidor, uma vez, amarrada ao convite e a uma sessão nova", () => {
    const verify = section("verify_signup_session");
    expect(verify).toContain("v_invite.used_by is distinct from p_user_id");
    expect(verify).toContain("interval '10 minutes'");
    expect(verify).toContain("signup_session_verified_at is not null");
    expect(verify).toContain("s.created_at >= v_invite.used_at - interval '1 minute'");
    expect(verify).toContain("login_code_eligible(p_user_id)");
    expect(verify).toContain("'cadastro'");
    expect(sql).toContain("check (method in ('codigo', 'aparelho', 'emergencia', 'cadastro'))");
  });

  it("aceite: PIX tudo ou nada, evento só se ainda for da casa, com histórico", () => {
    const accept = section("accept_organizer_invite");
    expect(accept).toContain("returns uuid");
    expect(accept).toContain("organizer_id is null");
    expect(accept).toContain("deleted_at is null");
    expect(accept).toContain("'evento_dono_atribuido'");
    expect(accept).toContain("byla.organizer_flow");
    const invite = section("create_organizer_invite");
    expect(invite).toContain("org_convite:evento_ja_convidado");
    expect(invite).toContain("for update");
  });

  it("primeiro PIX: com código, só quando ainda não tem chave", () => {
    const first = section("register_first_pix_key");
    expect(first).toContain("pix_key_type is not null then");
    expect(first).toContain("'pix_change'");
    expect(first).toContain("pix_key_changed_at = now()");
    expect(first).toContain("'pix_cadastrado'");
  });

  it("funções novas só para o servidor; a do PIX pendente também para a sessão", () => {
    for (const fn of [
      "create_organizer_invite(uuid, text, text, text, uuid, uuid, uuid)",
      "list_organizer_invites(uuid)",
      "accept_organizer_invite(text, uuid, text, text, text, text, text, text, text, text)",
      "verify_signup_session(text, uuid, uuid, text, text)",
      "register_first_pix_key(uuid, text, text, text, text, text)",
    ]) {
      expect(sql).toContain(`revoke all on function public.${fn} from public, anon, authenticated;`);
      expect(sql).toContain(`grant execute on function public.${fn} to service_role;`);
    }
    expect(sql).toContain("revoke all on function public.organizer_pix_missing(uuid) from public, anon;");
    expect(sql).not.toMatch(/grant [^;]* to anon/);
  });
});

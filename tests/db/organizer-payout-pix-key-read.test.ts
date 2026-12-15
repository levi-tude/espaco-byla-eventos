import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const FILE = "20261215170000_organizer_payout_pix_key_read.sql";
const PREVIOUS = "20261214183000_event_wrapped_off_platform_resend.sql";

function rawMigration(name: string) {
  return readFileSync(path.resolve(__dirname, "../../supabase/migrations", name), "utf8").replaceAll("\r\n", "\n");
}

function sqlOf(name: string) {
  return rawMigration(name)
    .split("\n")
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n");
}

function functionBodies(sql: string) {
  return [...sql.matchAll(/create (?:or replace )?function public\.(\w+)\(([\s\S]*?)\$\$;/g)].map((match) => ({
    name: match[1],
    text: match[0],
  }));
}

function actionList(sql: string) {
  const start = sql.search(/add constraint audit_log_action_check check \(action = any \(array\[/);
  expect(start, "lista de ações não encontrada").toBeGreaterThanOrEqual(0);
  const list = sql.slice(start, sql.indexOf("))", start));
  return [...list.matchAll(/'([a-z_]+)'/g)].map((match) => match[1]);
}

const raw = rawMigration(FILE);
const sql = sqlOf(FILE);
const fn = functionBodies(sql).find((item) => item.name === "organizer_payout_details")?.text ?? "";

describe("leitura da chave PIX pelo admin_dev", () => {
  it("só recria a leitura da chave e a lista de auditoria", () => {
    expect(functionBodies(sql).map((item) => item.name)).toEqual(["organizer_payout_details"]);
    expect(sql).not.toMatch(/create table|insert into public\.(?!audit_log)|drop table/i);
    expect(sql).not.toContain("record_organizer_payout");
    expect(raw).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
  });

  it("admin e admin_dev leem; a função segue fechada para o navegador", () => {
    expect(fn).toContain("public.assert_finance_admin(p_admin, false)");
    expect(fn).not.toContain("public.assert_finance_admin(p_admin, true)");
    expect(fn).toContain("security definer");
    expect(fn).toContain("set search_path = ''");
    expect(fn).toContain("volatile");
    expect(fn).not.toMatch(/\bstable\b/);
    expect(sql).toContain(
      "revoke all on function public.organizer_payout_details(uuid, uuid) from public, anon, authenticated, service_role;",
    );
    expect(sql).toContain("grant execute on function public.organizer_payout_details(uuid, uuid) to service_role;");
    expect(sql).not.toMatch(
      /grant execute on function public\.organizer_payout_details\([^)]*\) to [^;]*\b(anon|authenticated)\b/,
    );
  });

  it("troca pendente recusa antes de ler a chave", () => {
    expect(fn).toContain("ORG_PIX_PENDENTE");
    expect(fn.indexOf("public.organizer_pix_change_pending(v_organizer)")).toBeGreaterThan(0);
    expect(fn.indexOf("public.organizer_pix_change_pending(v_organizer)")).toBeLessThan(
      fn.indexOf("from public.organizer_profiles"),
    );
    expect(fn.indexOf("ORG_PIX_PENDENTE")).toBeLessThan(fn.indexOf("'pix_key'"));
  });

  it("registra a consulta sem chave, titular ou documento", () => {
    const audits = [...fn.matchAll(/log_audit\([\s\S]*?\);/g)].map((match) => match[0]);
    expect(audits).toEqual([
      "log_audit(\n      p_admin, 'pix_chave_consultada', p_event_id, null, v_organizer, '{}'::jsonb);",
    ]);
    expect(audits[0]).not.toMatch(/pix_key|holder|document/);
    expect(fn.indexOf("v_profile.pix_key is not null")).toBeLessThan(fn.indexOf("log_audit("));
  });

  it("mantém as ações de auditoria que já existiam e só acrescenta a consulta", () => {
    const before = actionList(sqlOf(PREVIOUS));
    const after = actionList(sql);
    expect(before.length).toBeGreaterThan(30);
    for (const action of before) expect(after).toContain(action);
    expect(after.filter((action) => !before.includes(action))).toEqual(["pix_chave_consultada"]);
  });

  it("devolve o aviso de chave recente, no mesmo prazo de 30 dias", () => {
    expect(fn).toContain("'pix_changed_recently'");
    expect(fn).toContain("v_profile.pix_key_changed_at > now() - interval '30 days'");
  });
});

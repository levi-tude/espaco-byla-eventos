// Endurecimento da auditoria de segurança (migration 20261202100000_security_audit_hardening)
// num Postgres temporário: sessão nova em evento à venda sem PIX, Termos vencidos ao abrir
// vendas, colunas internas de events fora do anon, tipo restrito no checkout e em
// session_ticket_types. Não usa banco real.
//
// Uso: BYLA_PG_TOOLS=<pasta com embedded-postgres e pg instalados> node scripts/db-tests/security-audit-hardening.mjs

import { createHash, randomUUID } from "node:crypto";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const TOOLS = process.env.BYLA_PG_TOOLS;
if (!TOOLS) {
  console.error("Defina BYLA_PG_TOOLS (pasta com embedded-postgres e pg).");
  process.exit(2);
}
const toolsRequire = createRequire(join(TOOLS, "package.json"));
const load = async (name) => (await import(pathToFileURL(toolsRequire.resolve(name)).href)).default;
const EmbeddedPostgres = await load("embedded-postgres");
const pg = await load("pg");

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const MIGRATIONS = process.env.BYLA_MIGRATIONS_DIR ?? join(ROOT, "supabase", "migrations");
const THIS_MIGRATION = "20261202100000_security_audit_hardening.sql";
const PORT = 54931;
const DATA_DIR = join(TOOLS, "data-security-audit-hardening");
const PASSWORD = randomUUID();

let failures = 0;
let passes = 0;
function check(name, ok, extra = "") {
  if (ok) {
    passes += 1;
    console.log(`ok   - ${name}`);
  } else {
    failures += 1;
    console.log(`FAIL - ${name} ${extra}`);
  }
}
async function rejects(name, fn, pattern) {
  try {
    await fn();
    check(name, false, "(não deu erro)");
  } catch (error) {
    check(name, pattern.test(error.message), `(erro: ${error.message})`);
  }
}

const ROLES = `
  create role anon nologin noinherit;
  create role authenticated nologin noinherit;
  create role service_role nologin noinherit bypassrls;
`;
// Esqueleto do Supabase: auth.users com e-mail, auth.sessions e auth.jwt()/auth.uid()
// lendo request.jwt.claims (como no Supabase de verdade).
const STUBS = `
  create schema auth;
  create table auth.users (
    id uuid primary key, email text, aud text, role text,
    email_confirmed_at timestamptz, created_at timestamptz, updated_at timestamptz
  );
  create table auth.sessions (id uuid primary key, user_id uuid, created_at timestamptz, updated_at timestamptz);
  create function auth.jwt() returns jsonb language sql stable as
    $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
  create function auth.uid() returns uuid language sql stable as
    $$ select (auth.jwt() ->> 'sub')::uuid $$;
  grant usage on schema auth to anon, authenticated, service_role;
  create schema storage;
  create table storage.buckets (
    id text primary key, name text, public boolean,
    file_size_limit bigint, allowed_mime_types text[]
  );
  create schema extensions;
  create schema vault;
  create table vault.secrets (name text primary key, secret text not null);
  create view vault.decrypted_secrets as select name, secret as decrypted_secret from vault.secrets;
  grant usage on schema public to anon, authenticated, service_role;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
  alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
`;

rmSync(DATA_DIR, { recursive: true, force: true });
const server = new EmbeddedPostgres({
  databaseDir: DATA_DIR,
  user: "postgres",
  password: PASSWORD,
  port: PORT,
  persistent: false,
  initdbFlags: ["--encoding=UTF8", "--locale=C", "--lc-messages=C"],
  onLog: (m) => process.env.PGLOG && console.log("[pg]", String(m).trim()),
  onError: (m) => console.log("[pg-err]", String(m).trim()),
});
await server.initialise();
await server.start();

async function openDb(name, withRoles) {
  await server.createDatabase(name);
  const client = new pg.Client({ host: "localhost", port: PORT, user: "postgres", password: PASSWORD, database: name });
  client.on("error", () => {});
  await client.connect();
  if (withRoles) await client.query(ROLES);
  await client.query(STUBS);
  return client;
}

try {
  const db = await openDb("byla", true);

  // O Postgres embutido pode vir sem a base de fusos: só aqui troca Brasília por UTC.
  const hasTz = (await db.query("select count(*)::int as n from pg_timezone_names where name = 'America/Sao_Paulo'")).rows[0].n > 0;
  const migrationSql = (file) => {
    const text = readFileSync(join(MIGRATIONS, file), "utf8");
    return hasTz ? text : text.replaceAll("'America/Sao_Paulo'", "'UTC'");
  };
  const hasCron = (await db.query("select count(*)::int as n from pg_available_extensions where name = 'pg_cron'")).rows[0].n > 0;
  const files = readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort();
  check("a migration nova está na pasta", files.includes(THIS_MIGRATION), files.slice(-2).join(","));
  let skipped = 0;
  for (const file of files) {
    const sql = migrationSql(file);
    // O Postgres embutido não tem pg_cron: as migrations de agendamento ficam de fora.
    if (!hasCron && /pg_cron/.test(sql)) {
      skipped += 1;
      continue;
    }
    await db.query(sql);
  }
  console.log(`aplicadas ${files.length - skipped} migrations (${skipped} de agendamento puladas)${hasTz ? "" : " (fuso trocado por UTC)"}`);

  // ----------------------------------------------------------------- ajudantes
  async function run(role, claims, sql, params = []) {
    await db.query("begin");
    try {
      await db.query(`set local role ${role}`);
      await db.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify(claims)]);
      const result = await db.query(sql, params);
      await db.query("commit");
      return result.rows;
    } catch (error) {
      await db.query("rollback");
      throw error;
    }
  }
  const svc = (sql, params) => run("service_role", { role: "service_role" }, sql, params);
  const scalar = async (sql, params) => Object.values((await svc(sql, params))[0])[0];
  const anon = (sql, params) => run("anon", { role: "anon" }, sql, params);
  const asUser = (user, sql, params = [], sid = user.sid) =>
    run("authenticated", { sub: user.id, session_id: sid, role: "authenticated" }, sql, params);
  const q = async (sql, params) => (await db.query(sql, params)).rows;
  const one = async (sql, params) => (await q(sql, params))[0];
  const hashOf = (text) => createHash("sha256").update(text).digest("hex");

  const newUser = async (email) => {
    const id = randomUUID();
    await q("insert into auth.users (id, email) values ($1, $2)", [id, email]);
    return id;
  };
  const newSession = async (userId, verified) => {
    const sid = randomUUID();
    await q("insert into auth.sessions (id, user_id) values ($1, $2)", [sid, userId]);
    if (verified) {
      await q(`insert into public.verified_sessions (session_id, user_id, method, expires_at)
               values ($1, $2, 'codigo', now() + interval '12 hours')`, [sid, userId]);
    }
    return sid;
  };
  const newStaff = async (email, name, role, isDeveloper = false) => {
    const id = await newUser(email);
    await q("insert into public.staff_profiles (user_id, display_name, role, is_developer) values ($1, $2, $3, $4)",
      [id, name, role, isDeveloper]);
    return { id, sid: await newSession(id, true) };
  };
  const newOrganizer = async (email, publicName, status = "ativo") => {
    const id = await newUser(email);
    await q(`insert into public.organizer_profiles (user_id, full_name, public_name, phone, pix_key_type, pix_key,
      pix_holder_name, pix_holder_document, terms_version, terms_accepted_at, invite_id, status, status_reason)
      values ($1, 'Fulana de Tal', $2, '71900000001', 'cpf', '52998224725', 'Fulana de Tal', '52998224725',
              '2026-10-14', now(), gen_random_uuid(), $3, case when $3 = 'ativo' then null else 'Conta de teste parada' end)`,
    [id, publicName, status]);
    return { id, sid: await newSession(id, true) };
  };

  const admin = await newStaff("admin@exemplo.com", "Admin Teste", "admin");
  const orgA = await newOrganizer("fulana@exemplo.com", "Produtora A");
  const orgB = await newOrganizer("beltrana@exemplo.com", "Produtora B");
  await q("update public.organizer_settings set enabled = true");

  const COVER = "https://exemplo.com/capa.jpg";
  const types = [
    { preset: "inteira", price_cents: 5000, max_units: null },
    { preset: "meia", price_cents: 2500, max_units: null },
  ];
  const days = (n, h = 19) => {
    const d = new Date(Date.now() + n * 86400000);
    d.setUTCHours(h + 3, 0, 0, 0);
    return d.toISOString();
  };
  const price = (type_index, price_cents, extra = {}) => ({ type_index, price_cents, max_units: null, on_sale: true, ...extra });
  const session = (o = {}) => ({
    id: null, name: null, starts_at: days(7), ends_at: null, capacity: 30, inteira_quota: null, meia_quota: null,
    prices: [price(0, 5000), price(1, 2500)],
    ...o,
  });
  const createOrgEvent = (org, slug, name, { sessions = [session()], cover = null } = {}) => scalar(
    "select public.create_organizer_event($1, $2, $3, 'Espaço Teste', 'desc', $4, $5::jsonb, $6::jsonb) as v",
    [org.id, slug, name, cover, JSON.stringify(types), JSON.stringify(sessions)]);
  const submit = (org, eventId) => svc("select public.submit_event_for_approval($1, $2)", [org.id, eventId]);
  const decide = (staff, eventId, decision, publish = true, note = null) => svc(
    "select public.decide_event_approval($1, $2, $3, $4, $5)", [staff.id, eventId, decision, publish, note]);
  const eventRow = (eventId) => one("select * from public.events where id = $1", [eventId]);
  const sessionOf = async (eventId) => (await one(
    "select id from public.event_sessions where event_id = $1 and archived_at is null order by starts_at, id limit 1", [eventId])).id;
  const houseEvent = async (slug, { salesOpen = false } = {}) => (await one(
    `insert into public.events (slug, name, venue, description, starts_at, capacity, sales_open)
     values ($1, $2, 'Espaço', '', $3, 30, $4) returning id`, [slug, `Evento ${slug}`, days(10), salesOpen])).id;

  const CURRENT_TERMS = "2026-10-19";
  await q("update public.organizer_profiles set terms_version = $1 where user_id = any($2)", [CURRENT_TERMS, [orgA.id, orgB.id]]);
  const setPix = (orgId, has) => has
    ? q(`update public.organizer_profiles set pix_key_type = 'cpf', pix_key = '52998224725',
           pix_holder_name = 'Fulana de Tal', pix_holder_document = '52998224725' where user_id = $1`, [orgId])
    : q(`update public.organizer_profiles set pix_key_type = null, pix_key = null, pix_holder_name = null,
           pix_holder_document = null where user_id = $1`, [orgId]);
  const setTerms = (orgId, version) => q("update public.organizer_profiles set terms_version = $1 where user_id = $2", [version, orgId]);
  const approvedOpen = async (org, slug) => {
    const id = await createOrgEvent(org, slug, `Evento ${slug}`, { cover: COVER });
    await submit(org, id);
    await decide(admin, id, "aprovar");
    return id;
  };
  let dayOffset = 20;
  const insertSession = (eventId, salesOpen = null) => one(
    `insert into public.event_sessions (event_id, starts_at, capacity${salesOpen === null ? "" : ", sales_open"})
     values ($1, $2, 30${salesOpen === null ? "" : ", $3"}) returning id, sales_open`,
    salesOpen === null ? [eventId, days(++dayOffset)] : [eventId, days(++dayOffset), salesOpen]);
  const setSessionSales = (actor, sessionId, open) => svc("select public.set_session_sales_open($1, $2, $3)", [sessionId, open, actor.id]);
  const setEventSales = (actor, eventId, open) => svc("select public.set_event_sales_open($1, $2, $3)", [actor.id, eventId, open]);

  // ======================= 1) Sessão nova sem PIX =======================
  const evOpen = await approvedOpen(orgA, "seg-aberto");
  check("1. base: evento aprovado e à venda", (await eventRow(evOpen)).sales_open === true);
  await setPix(orgA.id, false);
  const sNew = await insertSession(evOpen);
  check("1. sessão nova em evento à venda, dono sem PIX: nasce fechada", sNew.sales_open === false);
  const sNewExplicit = await insertSession(evOpen, true);
  check("1. mesmo pedindo sales_open = true explícito: nasce fechada", sNewExplicit.sales_open === false);
  await rejects("1. abrir essa sessão sem PIX: ORG_ESTADO:sem_pix", () => setSessionSales(orgA, sNew.id, true), /ORG_ESTADO:sem_pix/);
  await rejects("1. equipe também não abre sem PIX: ORG_ESTADO:sem_pix", () => setSessionSales(admin, sNew.id, true), /ORG_ESTADO:sem_pix/);

  // Pelo editor (save_event_sessions via save_event_with_sessions), sessão nova também nasce fechada.
  const before = await q("select id from public.event_sessions where event_id = $1 and archived_at is null", [evOpen]);
  const existing = await q(`select id, name, starts_at, ends_at, capacity, inteira_quota, meia_quota
    from public.event_sessions where event_id = $1 and archived_at is null order by starts_at, id`, [evOpen]);
  const savedSessions = existing.map((s) => session({
    id: s.id, name: s.name, starts_at: new Date(s.starts_at).toISOString(),
    ends_at: s.ends_at ? new Date(s.ends_at).toISOString() : null, capacity: s.capacity,
  }));
  await svc("select public.save_event_with_sessions($1, $2, 'Espaço Teste', 'desc', $3, $4::jsonb, $5::jsonb, $6)",
    [evOpen, "Evento seg-aberto", COVER, JSON.stringify(types), JSON.stringify([...savedSessions, session({ starts_at: days(60) })]), admin.id]);
  const added = await q("select sales_open from public.event_sessions where event_id = $1 and archived_at is null and not (id = any($2))",
    [evOpen, before.map((r) => r.id)]);
  check("1. editor: sessão nova num evento à venda sem PIX nasce fechada", added.length === 1 && added[0].sales_open === false, JSON.stringify(added));

  // Evento fechado: a sessão nova nasce com o padrão (a abertura do evento passa pela trava).
  const evDraft = await createOrgEvent(orgA, "seg-rascunho", "Rascunho", { cover: COVER });
  check("1. rascunho sem PIX: sessões nascem com o padrão (evento fechado não vende)",
    (await one("select bool_and(sales_open) as v from public.event_sessions where event_id = $1", [evDraft])).v === true);

  // Evento da casa (sem dono): nada muda.
  const evHouse = await houseEvent("seg-casa", { salesOpen: true });
  check("1. evento da casa: sessão nova continua nascendo à venda", (await insertSession(evHouse)).sales_open === true);

  // Com PIX: nasce à venda e abre normalmente.
  await setPix(orgA.id, true);
  check("1. com PIX: sessão nova nasce à venda", (await insertSession(evOpen)).sales_open === true);
  await setSessionSales(orgA, sNew.id, true);
  check("1. com PIX: a sessão fechada abre", (await one("select sales_open from public.event_sessions where id = $1", [sNew.id])).sales_open === true);
  const trig = await one(`select pg_get_triggerdef(t.oid) as def from pg_trigger t
    where t.tgrelid = 'public.event_sessions'::regclass and t.tgname = 'event_sessions_guard_organizer_pix'`);
  check("1. gatilho roda em INSERT e UPDATE OF sales_open", /BEFORE INSERT OR UPDATE OF sales_open/i.test(trig.def), trig.def);

  // ======================= 2) Termos vigentes ao abrir vendas =======================
  check("2. versão mínima configurada", (await one("select min_terms_version as v from public.organizer_settings where id = 1")).v === CURRENT_TERMS);
  await setEventSales(orgA, evOpen, false);
  await setTerms(orgA.id, "2026-10-14");
  await rejects("2. Termos vencidos: evento não reabre (ORG_ESTADO:termos)", () => setEventSales(orgA, evOpen, true), /ORG_ESTADO:termos/);
  await rejects("2. nem pela equipe direto na tabela", () => asUser(admin,
    "update public.events set sales_open = true where id = $1", [evOpen]), /ORG_ESTADO:termos/);
  await setSessionSales(orgA, sNew.id, false);
  await rejects("2. sessão não reabre com Termos vencidos", () => setSessionSales(orgA, sNew.id, true), /ORG_ESTADO:termos/);
  // Pausar continua livre.
  await setTerms(orgA.id, CURRENT_TERMS);
  await setEventSales(orgA, evOpen, true);
  await setTerms(orgA.id, "2026-10-14");
  check("2. pausar com Termos vencidos continua livre", (await scalar("select public.set_event_sales_open($1, $2, false) as v", [orgA.id, evOpen])) === false);
  await setTerms(orgA.id, CURRENT_TERMS);
  check("2. Termos em dia: reabre", (await scalar("select public.set_event_sales_open($1, $2, true) as v", [orgA.id, evOpen])) === true);
  await setTerms(orgA.id, "2026-10-14");
  check("2. Termos vencidos + evento à venda: sessão nova nasce fechada", (await insertSession(evOpen)).sales_open === false);
  await setTerms(orgA.id, CURRENT_TERMS);
  await q("update public.organizer_settings set min_terms_version = null where id = 1");
  await setTerms(orgB.id, "2026-10-14");
  const evB = await approvedOpen(orgB, "seg-sem-trava");
  check("2. sem versão mínima (nula): banco não trava pelos Termos", (await eventRow(evB)).sales_open === true);
  await q("update public.organizer_settings set min_terms_version = $1 where id = 1", [CURRENT_TERMS]);
  await setTerms(orgB.id, CURRENT_TERMS);
  check("2. organizer_terms_outdated não revela conta alheia",
    (await asUser(orgB, "select public.organizer_terms_outdated($1) as v", [orgA.id]))[0].v === false);
  await rejects("2. anon não chama organizer_terms_outdated", () => anon("select public.organizer_terms_outdated($1)", [orgA.id]), /permission denied/);

  // ======================= 5) Colunas internas de events =======================
  const INTERNAL = ["approval_note", "approval_decided_by", "approval_decided_at", "submitted_at", "deleted_by"];
  const allCols = (await q(`select column_name from information_schema.columns
    where table_schema = 'public' and table_name = 'events' order by ordinal_position`)).map((r) => r.column_name);
  const anonCols = [];
  for (const c of allCols) {
    if ((await one("select has_column_privilege('anon', 'public.events', $1, 'select') as v", [c])).v) anonCols.push(c);
  }
  check("5. anon lê todas as colunas, menos as internas",
    JSON.stringify(anonCols) === JSON.stringify(allCols.filter((c) => !INTERNAL.includes(c))), anonCols.join(","));
  check("5. authenticated continua com a tabela toda",
    (await one("select has_table_privilege('authenticated', 'public.events', 'select') as v")).v === true);
  await rejects("5. anon: select * em events é negado", () => anon("select * from public.events limit 1"), /permission denied/);
  await rejects("5. anon: approval_note negado", () => anon("select approval_note from public.events limit 1"), /permission denied/);
  const pub = await anon("select id, slug, name, description, venue, starts_at, cover_image_url, sales_open from public.events where id = $1", [evOpen]);
  check("5. anon lê as colunas da página pública (com RLS)", pub.length === 1);
  const home = await anon("select id, slug, name, starts_at, venue, cover_image_url from public.events where sales_open order by starts_at");
  check("5. anon lê a vitrine", home.length >= 1);
  check("5. event_is_past funciona para anon", (await anon("select public.event_is_past($1) as v", [evOpen]))[0].v === false);
  const past = await anon("select * from public.public_past_events(10)").then(() => true, (e) => e.message);
  check("5. public_past_events funciona para anon", past === true, String(past));
  const prod = await anon("select * from public.public_event_producer($1)", [evOpen]).then(() => true, (e) => e.message);
  check("5. public_event_producer funciona para anon", prod === true, String(prod));
  const imgs = await anon("select count(*)::int as n from public.event_images").then(() => true, (e) => e.message);
  check("5. event_images (política consulta events) funciona para anon", imgs === true, String(imgs));
  const sess = await anon("select count(*)::int as n from public.event_sessions").then(() => true, (e) => e.message);
  check("5. event_sessions (política consulta events) funciona para anon", sess === true, String(sess));
  const tts = await anon("select count(*)::int as n from public.ticket_types").then(() => true, (e) => e.message);
  check("5. ticket_types (política consulta events) funciona para anon", tts === true, String(tts));
  const ownA = await asUser(orgA, "select approval_status, submitted_at, approval_decided_at from public.events where id = $1", [evOpen]);
  check("5. organizador continua lendo os dados de moderação do próprio evento", ownA.length === 1 && ownA[0].approval_decided_at !== null);
  const staffAll = await asUser(admin, "select * from public.events where id = $1", [evOpen]);
  check("5. equipe continua com select * em events", staffAll.length === 1);

  // ======================= 6) Tipo restrito =======================
  const lockedHash = hashOf("codigo-bolsista");
  const evCk = await approvedOpen(orgA, "seg-checkout");
  const ckSession = await sessionOf(evCk);
  const locked = await one(`select tt.id from public.ticket_types tt where tt.event_id = $1 and tt.preset = 'meia'`, [evCk]);
  const open = await one(`select tt.id from public.ticket_types tt where tt.event_id = $1 and tt.preset = 'inteira'`, [evCk]);
  await q("update public.ticket_types set unlock_code_hash = $1 where id = $2", [lockedHash, locked.id]);
  const checkout = (items) => svc(
    `select * from public.create_checkout_order(
       p_event_id => $1, p_buyer_name => 'Comprador Teste', p_buyer_email => 'comprador@example.com',
       p_buyer_phone => null, p_payment_provider => 'mercadopago', p_public_token => $2,
       p_items => $3::jsonb, p_privacy_policy_version => '2026-09-30', p_session_id => $4)`,
    [evCk, randomUUID(), JSON.stringify(items), ckSession]);
  await rejects("6. tipo restrito sem hash: TIPO_RESTRITO", () => checkout([{ ticket_type_id: locked.id, qty: 1 }]), /^TIPO_RESTRITO/);
  await rejects("6. tipo restrito com hash errado: TIPO_RESTRITO",
    () => checkout([{ ticket_type_id: locked.id, qty: 1, unlock_code_hash: hashOf("outro") }]), /^TIPO_RESTRITO/);
  await rejects("6. tipo restrito pelo atalho kind (meia): TIPO_RESTRITO", () => checkout([{ kind: "meia", qty: 1 }]), /^TIPO_RESTRITO/);
  const okLocked = await checkout([{ ticket_type_id: locked.id, qty: 1, unlock_code_hash: lockedHash }]);
  check("6. tipo restrito com o hash certo: cria o pedido", Boolean(okLocked[0]?.order_id));
  const okOpen = await checkout([{ ticket_type_id: open.id, qty: 1 }]);
  check("6. tipo comum sem hash: continua igual", Boolean(okOpen[0]?.order_id));
  const okExtra = await checkout([{ ticket_type_id: open.id, qty: 1, unlock_code_hash: lockedHash }]);
  check("6. chave extra em tipo comum é ignorada", Boolean(okExtra[0]?.order_id));
  const overloads = await q(`select count(*)::int as n from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'create_checkout_order'`);
  check("6. só uma create_checkout_order", overloads[0].n === 1);
  for (const role of ["anon", "authenticated"]) {
    check(`6. ${role} não executa create_checkout_order`, (await one(
      `select has_function_privilege($1, 'public.create_checkout_order(uuid,text,text,text,text,text,jsonb,text,uuid,integer,integer,text)', 'execute') as v`,
      [role])).v === false);
  }

  const stt = await anon("select ticket_type_id from public.session_ticket_types where session_id = $1", [ckSession]);
  const sttIds = stt.map((r) => r.ticket_type_id);
  check("6. session_ticket_types: anon não vê o tipo restrito", !sttIds.includes(locked.id) && sttIds.includes(open.id), JSON.stringify(sttIds));
  const sttOwner = await asUser(orgA, "select ticket_type_id from public.session_ticket_types where session_id = $1", [ckSession]);
  check("6. dono continua vendo o tipo restrito", sttOwner.some((r) => r.ticket_type_id === locked.id));
  const sttStaff = await asUser(admin, "select ticket_type_id from public.session_ticket_types where session_id = $1", [ckSession]);
  check("6. equipe continua vendo o tipo restrito", sttStaff.some((r) => r.ticket_type_id === locked.id));
  const sttOther = await asUser(orgB, "select ticket_type_id from public.session_ticket_types where session_id = $1", [ckSession]);
  check("6. outro organizador não vê o tipo restrito", !sttOther.some((r) => r.ticket_type_id === locked.id));
} catch (error) {
  failures += 1;
  console.log("ERRO:", error.message);
  console.log(error.stack);
} finally {
  await server.stop();
  rmSync(DATA_DIR, { recursive: true, force: true });
}

console.log(`\n${passes} ok, ${failures} falhas`);
console.log(failures === 0 ? "TUDO OK" : `FALHAS: ${failures}`);
process.exit(failures === 0 ? 0 : 1);

// Cadastro do organizador mais leve (migration 20261201100000_organizer_onboarding_ux) num
// Postgres temporário: PIX opcional (tudo ou nada), trava de envio/abertura de vendas sem PIX,
// convite com evento da casa, entrada direta depois do cadastro (uma vez, amarrada ao convite)
// e primeiro cadastro do PIX com código. Não usa banco real.
//
// Uso: BYLA_PG_TOOLS=<pasta com embedded-postgres e pg instalados> node scripts/db-tests/organizer-onboarding.mjs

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
const THIS_MIGRATION = "20261201100000_organizer_onboarding_ux.sql";
const PORT = 54917;
const DATA_DIR = join(TOOLS, "data-organizer-onboarding");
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
  const newToken = () => hashOf(randomUUID() + randomUUID());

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
              '2026-10-19', now(), gen_random_uuid(), $3, case when $3 = 'ativo' then null else 'Conta de teste parada' end)`,
    [id, publicName, status]);
    return { id, sid: await newSession(id, true) };
  };

  const admin = await newStaff("admin@exemplo.com", "Admin Teste", "admin");
  const sec = await newStaff("secretaria@exemplo.com", "Secretaria Teste", "secretaria");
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
  const freshSession = async (userId, createdAt = "now()") => {
    const sid = randomUUID();
    await q(`insert into auth.sessions (id, user_id, created_at) values ($1, $2, ${createdAt})`, [sid, userId]);
    return sid;
  };
  const auditCount = (action, targetEvent = null) => one(
    `select count(*)::int as n from public.audit_log where action = $1 and ($2::uuid is null or event_id = $2)`,
    [action, targetEvent]).then((r) => r.n);

  // Convites (named args: a ordem dos parâmetros não importa para o app).
  const invite = (hash, { staff = admin, kind = "convite", target = null, eventId = null } = {}) => scalar(
    `select public.create_organizer_invite(p_admin => $1, p_token_hash => $2, p_kind => $3, p_label => null, p_request_id => null, p_target_user_id => $4,
            p_event_id => $5) as v`, [staff.id, hash, kind, target, eventId]);
  const startCode = (hash, email, code) => scalar("select public.start_invite_email_code($1, $2, $3) as v", [hash, email, code]);
  const verifyCode = (hash, code) => scalar("select public.verify_invite_email_code($1, $2) as v", [hash, code]);
  const accept = (hash, userId, pix = null) => scalar(
    `select public.accept_organizer_invite(p_token_hash => $1, p_user_id => $2, p_full_name => 'Fulana Nova',
            p_public_name => 'Produtora Nova', p_phone => '71900000009', p_terms_version => '2026-10-19',
            p_pix_key_type => $3, p_pix_key => $4, p_pix_holder_name => $5, p_pix_holder_document => $6) as v`,
    [hash, userId, pix?.type ?? null, pix?.key ?? null, pix?.holder ?? null, pix?.doc ?? null]);
  // Convite pronto para aceitar: gerado, e-mail confirmado e conta criada com o e-mail.
  const readyInvite = async (email, opts = {}) => {
    const hash = newToken();
    await invite(hash, opts);
    if ((await startCode(hash, email, "123456")) !== "ok") throw new Error("envio do código falhou");
    if ((await verifyCode(hash, "123456")) !== "ok") throw new Error("código não confirmou");
    return { hash, userId: await newUser(email) };
  };
  const houseEvent = async (slug, { salesOpen = false } = {}) => (await one(
    `insert into public.events (slug, name, venue, description, starts_at, capacity, sales_open)
     values ($1, $2, 'Espaço', '', $3, 30, $4) returning id`, [slug, `Evento ${slug}`, days(10), salesOpen])).id;

  // ======================= 1) PIX opcional, tudo ou nada =======================
  const cols = await q(`select column_name, is_nullable from information_schema.columns
    where table_schema = 'public' and table_name = 'organizer_profiles'`);
  const nullable = Object.fromEntries(cols.map((c) => [c.column_name, c.is_nullable === "YES"]));
  check("1. as 4 colunas do PIX aceitam nulo",
    ["pix_key_type", "pix_key", "pix_holder_name", "pix_holder_document"].every((c) => nullable[c]));
  check("1. termos, nomes, WhatsApp e convite continuam obrigatórios",
    ["terms_version", "terms_accepted_at", "full_name", "public_name", "phone", "invite_id"].every((c) => nullable[c] === false));

  const insertProfile = (id, pix, terms = "'2026-10-19'") => q(
    `insert into public.organizer_profiles (user_id, full_name, public_name, phone, pix_key_type, pix_key,
       pix_holder_name, pix_holder_document, terms_version, terms_accepted_at, invite_id)
     values ($1, 'Fulana', 'Produtora', '71900000001', $2, $3, $4, $5, ${terms}, now(), gen_random_uuid())`,
    [id, pix[0], pix[1], pix[2], pix[3]]);
  const uNoPix = await newUser("sem-pix-direto@exemplo.com");
  await insertProfile(uNoPix, [null, null, null, null]);
  check("1. perfil sem nenhum dado de PIX é aceito", (await one("select pix_key from public.organizer_profiles where user_id = $1", [uNoPix])).pix_key === null);
  await rejects("1. PIX pela metade (só a chave): barrado", async () => insertProfile(await newUser("meio1@exemplo.com"),
    [null, "52998224725", null, null]), /organizer_profiles_pix_all_or_none/);
  await rejects("1. PIX sem documento: barrado", async () => insertProfile(await newUser("meio2@exemplo.com"),
    ["cpf", "52998224725", "Fulana", null]), /organizer_profiles_pix_all_or_none/);
  await rejects("1. PIX completo mas inválido: barrado", async () => insertProfile(await newUser("invalido@exemplo.com"),
    ["cpf", "52998224724", "Fulana", "52998224724"]), /organizer_profiles_pix_details_check/);
  await rejects("1. sem versão dos Termos: barrado", async () => insertProfile(await newUser("sem-termos@exemplo.com"),
    [null, null, null, null], "null"), /terms_version/);
  await rejects("1. apagar só parte do PIX de quem tem: barrado",
    () => q("update public.organizer_profiles set pix_key = null where user_id = $1", [orgA.id]), /pix_all_or_none/);
  const cons = await q(`select conname, convalidated from pg_constraint
    where conrelid = 'public.organizer_profiles'::regclass and conname like 'organizer_profiles_pix%'`);
  check("1. tudo-ou-nada validada; regra de formato continua", cons.find((c) => c.conname === "organizer_profiles_pix_all_or_none")?.convalidated === true
    && cons.some((c) => c.conname === "organizer_profiles_pix_details_check"), JSON.stringify(cons));
  const listed = await scalar("select count(*)::int as v from public.list_organizers($1) where user_id = $2", [admin.id, uNoPix]);
  check("1. lista da equipe funciona com PIX pendente", listed === 1);

  // ======================= 2) Convite com evento da casa =======================
  const ev1 = await houseEvent("casa-um");
  await rejects("2. secretaria não gera convite com evento: ORG_ACESSO", () => invite(newToken(), { staff: sec, eventId: ev1 }), /^ORG_ACESSO/);
  await rejects("2. evento inexistente: ORG_DONO", () => invite(newToken(), { eventId: randomUUID() }), /^ORG_DONO/);
  await rejects("2. evento de organizador: ORG_DONO", async () => {
    const orgEv = await createOrgEvent(orgA, "do-org", "Do Org");
    return invite(newToken(), { eventId: orgEv });
  }, /^ORG_DONO/);
  const evDel = await houseEvent("casa-excluido");
  await q("update public.events set deleted_at = now() where id = $1", [evDel]).catch(async () => {
    await q("select set_config('byla.organizer_flow', 'on', false)");
    await q("update public.events set deleted_at = now() where id = $1", [evDel]);
    await q("select set_config('byla.organizer_flow', '', false)");
  });
  await rejects("2. evento excluído: ORG_DONO", () => invite(newToken(), { eventId: evDel }), /^ORG_DONO/);
  await rejects("2. link de senha com evento: ORG_CONVITE",
    () => invite(newToken(), { kind: "redefinir_senha", target: orgA.id, eventId: ev1 }), /^ORG_(CONVITE|DADOS)/);

  const inv1 = await readyInvite("nova-com-evento@exemplo.com", { eventId: ev1 });
  await rejects("2. segundo convite ativo para o mesmo evento: evento_ja_convidado",
    () => invite(newToken(), { eventId: ev1 }), /ORG_CONVITE:evento_ja_convidado/);
  const listedInv = await svc("select * from public.list_organizer_invites($1) where event_id = $2", [admin.id, ev1]);
  check("2. lista de convites mostra o evento", listedInv.length === 1 && listedInv[0].event_name === "Evento casa-um");
  check("2. histórico do convite guarda o evento",
    (await one("select count(*)::int as n from public.audit_log where action = 'convite_gerado' and event_id = $1", [ev1])).n === 1);

  // ======================= 3) Aceite sem PIX, com evento =======================
  const before = await auditCount("evento_dono_atribuido");
  const assigned = await accept(inv1.hash, inv1.userId);
  check("3. aceite devolve o evento atribuído", assigned === ev1, String(assigned));
  const ev1Row = await eventRow(ev1);
  check("3. evento passa para a conta nova", ev1Row.organizer_id === inv1.userId);
  const prof1 = await one("select * from public.organizer_profiles where user_id = $1", [inv1.userId]);
  check("3. conta criada sem PIX, com Termos e ativa", prof1.pix_key_type === null && prof1.pix_key === null
    && prof1.terms_version === "2026-10-19" && prof1.terms_accepted_at !== null && prof1.status === "ativo");
  const assignAudit = await one(
    "select actor_user_id, actor_kind, details from public.audit_log where action = 'evento_dono_atribuido' and event_id = $1", [ev1]);
  check("3. atribuição no histórico, em nome de quem gerou o convite",
    (await auditCount("evento_dono_atribuido")) === before + 1 && assignAudit?.actor_user_id === admin.id && assignAudit.actor_kind === "admin"
    && assignAudit.details?.via === "convite", JSON.stringify(assignAudit));
  await rejects("3. convite usado não aceita de novo", () => accept(inv1.hash, inv1.userId), /^ORG_/);

  // Evento que ganhou dono antes do aceite: conta criada, evento não muda.
  const ev2 = await houseEvent("casa-dois");
  const inv2 = await readyInvite("nova-evento-tomado@exemplo.com", { eventId: ev2 });
  await q("select set_config('byla.organizer_flow', 'on', false)");
  await q("update public.events set organizer_id = $1 where id = $2", [orgB.id, ev2]);
  await q("select set_config('byla.organizer_flow', '', false)");
  check("3. evento com dono no meio tempo: conta criada e nada atribuído", (await accept(inv2.hash, inv2.userId)) === null
    && (await eventRow(ev2)).organizer_id === orgB.id
    && (await one("select count(*)::int as n from public.organizer_profiles where user_id = $1", [inv2.userId])).n === 1);

  // Aceite com PIX completo (compatível) e PIX pela metade.
  const inv3 = await readyInvite("nova-com-pix@exemplo.com");
  await rejects("3. aceite com PIX pela metade: ORG_DADOS",
    () => accept(inv3.hash, inv3.userId, { type: "cpf", key: "52998224725", holder: null, doc: null }), /^ORG_DADOS/);
  check("3. aceite com PIX completo continua funcionando",
    (await accept(inv3.hash, inv3.userId, { type: "cpf", key: "52998224725", holder: "Fulana Nova", doc: "52998224725" })) === null
    && (await one("select pix_key from public.organizer_profiles where user_id = $1", [inv3.userId])).pix_key === "52998224725");

  // ======================= 4) Entrada direta depois do cadastro =======================
  const verifySignup = (hash, userId, sid, device = null) => scalar(
    "select public.verify_signup_session($1, $2, $3, $4, $5) as v", [hash, userId, sid, device, device ? "Chrome no Android" : null]);
  const stateOf = async (userId, sid) => (await run("authenticated", { sub: userId, session_id: sid, role: "authenticated" },
    "select public.session_is_verified() as v"))[0]?.v ? "verificado" : "pendente";
  const nu = inv1.userId;
  const oldSid = await freshSession(nu, "now() - interval '1 hour'");
  check("4. sessão aberta antes do aceite: recusado", (await verifySignup(inv1.hash, nu, oldSid)) === "recusado");
  const sid1 = await freshSession(nu);
  check("4. hash de outro convite: recusado", (await verifySignup(inv3.hash, nu, sid1)) === "recusado");
  check("4. hash inventado: recusado", (await verifySignup(newToken(), nu, sid1)) === "recusado");
  check("4. sessão de outra conta: recusado", (await verifySignup(inv1.hash, inv2.userId, sid1)) === "recusado");
  check("4. antes da entrada a sessão nova pede código", (await stateOf(nu, sid1)) !== "verificado");
  check("4. sessão nova logo depois do aceite: ok", (await verifySignup(inv1.hash, nu, sid1)) === "ok");
  check("4. sessão fica verificada (método cadastro, 12h)", (await stateOf(nu, sid1)) === "verificado"
    && (await one(`select method, expires_at < now() + interval '13 hours' as curto from public.verified_sessions
                   where session_id = $1`, [sid1])).curto === true);
  const sid2 = await freshSession(nu);
  check("4. só uma vez por convite: 2ª sessão recusada", (await verifySignup(inv1.hash, nu, sid2)) === "recusado");
  check("4. login seguinte continua pedindo o código", (await stateOf(nu, sid2)) !== "verificado");

  const inv4 = await readyInvite("nova-aparelho@exemplo.com");
  await accept(inv4.hash, inv4.userId);
  const sid4 = await freshSession(inv4.userId);
  const deviceToken = randomUUID().replaceAll("-", "") + randomUUID().replaceAll("-", "");
  check("4. com 'lembrar aparelho': ok", (await verifySignup(inv4.hash, inv4.userId, sid4, deviceToken)) === "ok");
  const dev4 = await one("select token_hash, expires_at > now() + interval '29 days' as longo from public.trusted_devices where user_id = $1", [inv4.userId]);
  check("4. aparelho guardado só como hash, por 30 dias", dev4?.token_hash === hashOf(deviceToken) && dev4.longo === true);

  const inv5 = await readyInvite("nova-atrasada@exemplo.com");
  await accept(inv5.hash, inv5.userId);
  await q("update public.organizer_invites set used_at = now() - interval '11 minutes' where token_hash = $1", [inv5.hash]);
  check("4. mais de 10 minutos depois do aceite: recusado",
    (await verifySignup(inv5.hash, inv5.userId, await freshSession(inv5.userId))) === "recusado");

  const inv6 = await readyInvite("nova-suspensa@exemplo.com");
  await accept(inv6.hash, inv6.userId);
  await q("update public.organizer_profiles set status = 'suspenso', status_reason = 'teste' where user_id = $1", [inv6.userId]);
  check("4. conta suspensa: recusado", (await verifySignup(inv6.hash, inv6.userId, await freshSession(inv6.userId))) === "recusado");

  await rejects("4. organizador não chama verify_signup_session",
    () => asUser({ id: nu, sid: sid1 }, "select public.verify_signup_session($1, $2, $3)", [inv1.hash, nu, sid1]), /permission denied/);
  await rejects("4. anon não chama verify_signup_session",
    () => anon("select public.verify_signup_session($1, $2, $3)", [inv1.hash, nu, sid1]), /permission denied/);

  // ======================= 5) PIX pendente trava envio e vendas =======================
  // ev1 é do organizador sem PIX (inv1). Evento da casa recebido com vendas abertas continua aberto.
  const ev7 = await houseEvent("casa-aberto", { salesOpen: true });
  const inv7 = await readyInvite("nova-evento-aberto@exemplo.com", { eventId: ev7 });
  check("5. evento já à venda atribuído a conta sem PIX continua à venda",
    (await accept(inv7.hash, inv7.userId)) === ev7 && (await eventRow(ev7)).sales_open === true);
  await q("update public.events set name = 'Evento aberto (editado)' where id = $1", [ev7]);
  check("5. editar evento já aberto não trava", (await eventRow(ev7)).name === "Evento aberto (editado)");
  await rejects("5. pausar e reabrir vendas sem PIX: ORG_ESTADO:sem_pix", async () => {
    await svc("select public.set_event_sales_open($1, $2, false)", [inv7.userId, ev7]);
    return svc("select public.set_event_sales_open($1, $2, true)", [inv7.userId, ev7]);
  }, /ORG_ESTADO:sem_pix/);
  const s7 = await sessionOf(ev7);
  await q("update public.event_sessions set sales_open = false where id = $1", [s7]);
  check("5. fechar a sessão sem PIX não trava", (await one("select sales_open from public.event_sessions where id = $1", [s7])).sales_open === false);
  await rejects("5. abrir vendas da sessão sem PIX: ORG_ESTADO:sem_pix",
    () => svc("select public.set_session_sales_open($1, true, $2)", [s7, inv7.userId]), /ORG_ESTADO:sem_pix/);
  await rejects("5. escrita direta na sessão também trava: ORG_ESTADO:sem_pix",
    () => q("update public.event_sessions set sales_open = true where event_id = $1", [ev7]), /ORG_ESTADO:sem_pix/);

  const orgEvent = await createOrgEvent({ id: nu }, "org-sem-pix", "Org Sem Pix", { cover: COVER });
  await rejects("5. enviar para aprovação sem PIX: ORG_ESTADO:sem_pix",
    () => submit({ id: nu }, orgEvent), /ORG_ESTADO:sem_pix/);
  check("5. evento continua em rascunho", (await eventRow(orgEvent)).approval_status !== "em_analise");

  check("5. organizer_pix_missing: o próprio vê pendente",
    (await asUser({ id: nu, sid: sid1 }, "select public.organizer_pix_missing($1) as v", [nu]))[0].v === true);
  check("5. organizer_pix_missing: outro organizador não descobre nada",
    (await asUser(orgA, "select public.organizer_pix_missing($1) as v", [nu]))[0].v === false);
  check("5. organizer_pix_missing: equipe vê",
    (await asUser(admin, "select public.organizer_pix_missing($1) as v", [nu]))[0].v === true);
  await rejects("5. anon não chama organizer_pix_missing",
    () => anon("select public.organizer_pix_missing($1)", [nu]), /permission denied/);

  // ======================= 6) Primeiro cadastro do PIX =======================
  const issue = (userId, code) => scalar("select public.issue_organizer_action_code($1, 'pix_change', $2) as v", [userId, code]);
  const firstPix = (userId, code, doc = "52998224725") => scalar(
    "select public.register_first_pix_key($1, $2, 'cpf', $3, 'Fulana Nova', $3) as v", [userId, code, doc]);
  await issue(nu, "246810");
  check("6. código errado: invalido", (await firstPix(nu, "000000"))?.status === "invalido");
  await rejects("6. dados inválidos: ORG_DADOS", () => firstPix(nu, "246810", "52998224724"), /^ORG_DADOS/);
  check("6. código certo: ok", (await firstPix(nu, "246810"))?.status === "ok");
  const prof6 = await one("select pix_key_type, pix_key, pix_holder_document, pix_key_changed_at from public.organizer_profiles where user_id = $1", [nu]);
  check("6. PIX gravado e marcado como chave recente", prof6.pix_key_type === "cpf" && prof6.pix_key === "52998224725"
    && prof6.pix_holder_document === "52998224725" && prof6.pix_key_changed_at !== null);
  check("6. histórico pix_cadastrado, sem a chave nos detalhes", (await one(
    `select count(*)::int as n from public.audit_log where action = 'pix_cadastrado' and organizer_id = $1
       and actor_user_id = $1 and details::text not like '%52998224725%'`, [nu])).n === 1);
  await issue(nu, "135790");
  await rejects("6. com PIX já cadastrado não regrava (troca segue o fluxo do Admin): ORG_ESTADO",
    () => firstPix(nu, "135790"), /^ORG_ESTADO:estado/);
  await rejects("6. organizador não chama register_first_pix_key direto",
    () => asUser({ id: nu, sid: sid1 }, "select public.register_first_pix_key($1, '1', 'cpf', '1', 'x', '1')", [nu]), /permission denied/);

  // Com PIX, o envio passa da trava do PIX.
  await submit({ id: nu }, orgEvent);
  check("6. com PIX, envio para aprovação passa", (await eventRow(orgEvent)).approval_status === "em_analise");
  await decide(admin, orgEvent, "aprovar");
  check("6. aprovado e publicado depois do PIX", (await eventRow(orgEvent)).sales_open === true);

  // ======================= 7) Permissões =======================
  for (const sig of [
    "create_organizer_invite(uuid,text,text,text,uuid,uuid,uuid)",
    "accept_organizer_invite(text,uuid,text,text,text,text,text,text,text,text)",
    "verify_signup_session(text,uuid,uuid,text,text)",
    "register_first_pix_key(uuid,text,text,text,text,text)",
    "list_organizer_invites(uuid)",
  ]) {
    const p = await one(`select has_function_privilege('anon', $1, 'execute') as a,
      has_function_privilege('authenticated', $1, 'execute') as u, has_function_privilege('service_role', $1, 'execute') as s`,
    [`public.${sig}`]);
    check(`7. ${sig.split("(")[0]}: só o servidor`, !p.a && !p.u && p.s, JSON.stringify(p));
  }
  check("7. assinatura antiga do convite removida",
    (await one("select to_regprocedure('public.create_organizer_invite(uuid,text,text,text,uuid,uuid)') is null as gone")).gone);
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

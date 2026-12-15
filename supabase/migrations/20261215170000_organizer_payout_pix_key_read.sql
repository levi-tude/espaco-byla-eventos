-- Leitura da chave PIX do repasse para o Admin e para a conta do desenvolvedor (admin_dev).
--
-- O dono do site faz o PIX, mas a conta dele é admin_dev e não pode registrar o repasse.
-- organizer_payout_details passa a aceitar leitura (assert_finance_admin com escrita falsa).
-- O registro continua só nas funções record_organizer_payout, record_organizer_payout_adjustment
-- e record_organizer_refund_received, que seguem exigindo escrita.
--
-- Troca de chave pendente: a função recusa antes de ler a chave (ORG_PIX_PENDENTE).
-- pix_chave_consultada registra que a chave foi aberta, sem chave, titular ou documento.
-- A função fica volatile porque grava nesse log.

alter table public.audit_log drop constraint if exists audit_log_action_check;
alter table public.audit_log add constraint audit_log_action_check check (action = any (array[
  'convite_gerado', 'convite_revogado', 'convite_usado', 'link_senha_gerado', 'link_senha_pedido',
  'senha_redefinida_link', 'conta_criada', 'conta_suspensa', 'conta_reativada', 'conta_encerrada',
  'aparelhos_esquecidos', 'evento_criado', 'evento_enviado', 'evento_envio_desfeito',
  'evento_aprovado', 'evento_recusado', 'evento_alterado_pos_aprovacao', 'evento_excluido',
  'evento_dono_atribuido',
  'vendas_abertas', 'vendas_pausadas', 'pedido_estorno_criado', 'pedido_exclusao_criado',
  'pedido_mudanca_criado', 'pedido_atendido', 'pedido_recusado', 'pedido_cancelado',
  'tarifa_lancada', 'repasse_registrado', 'repasse_compensado', 'repasse_ajuste',
  'devolucao_recebida', 'devolucao_pendente', 'pix_troca_pedida', 'pix_troca_cancelada',
  'pix_troca_confirmada', 'pix_troca_recusada', 'pix_chave_consultada', 'relatorio_exportado',
  'recebimento_fora_lancado', 'pix_cadastrado', 'retrospectiva_reenviada'
]::text[]));

create or replace function public.organizer_payout_details(p_admin uuid, p_event_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_organizer uuid;
  v_profile public.organizer_profiles%rowtype;
  v_preview jsonb;
begin
  perform public.assert_finance_admin(p_admin, false);
  select e.organizer_id into v_organizer from public.events e where e.id = p_event_id;
  if v_organizer is null then
    raise exception 'ORG_ACESSO: Evento sem organizador.';
  end if;
  -- Troca pendente: não lê nem devolve a chave.
  if public.organizer_pix_change_pending(v_organizer) then
    raise exception 'ORG_PIX_PENDENTE: Troca de chave PIX aguardando decisão.';
  end if;
  select * into v_profile from public.organizer_profiles op where op.user_id = v_organizer;
  v_preview := public.organizer_payout_preview(p_event_id);
  if v_profile.pix_key is not null then
    perform public.log_audit(
      p_admin, 'pix_chave_consultada', p_event_id, null, v_organizer, '{}'::jsonb);
  end if;
  return jsonb_build_object(
    'pix_key_type', v_profile.pix_key_type,
    'pix_key', v_profile.pix_key,
    'pix_holder_name', v_profile.pix_holder_name,
    'pix_holder_document', v_profile.pix_holder_document,
    'pix_key_changed_at', v_profile.pix_key_changed_at,
    'pix_changed_recently', coalesce(v_profile.pix_key_changed_at > now() - interval '30 days', false),
    'expected_amount_cents', (v_preview ->> 'amount_cents')::bigint,
    'kind', v_preview ->> 'kind',
    'balance_cents', (v_preview ->> 'balance_cents')::bigint,
    'pending_fee_orders', (v_preview ->> 'pending_fee_orders')::integer,
    'discounts', v_preview -> 'discounts',
    'release_until', (select max(f.money_release_date)
                      from public.order_payment_fees f
                      join public.orders o on o.id = f.order_id
                      where o.event_id = p_event_id)
  );
end;
$$;

revoke all on function public.organizer_payout_details(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.organizer_payout_details(uuid, uuid) to service_role;

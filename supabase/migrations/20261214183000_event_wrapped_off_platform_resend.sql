-- Retrospectiva: leitura do que entrou fora da plataforma para o e-mail,
-- e a ação de auditoria do reenvio manual.
--
-- O cron não muda. claim_event_wrapped_email e list_due_event_wrapped
-- continuam ignorando o que já foi enviado. Este arquivo não apaga sent_at
-- e não reabre envio sozinho.
--
-- A leitura devolve só tipo, descrição e valor, para a mesma conta do
-- fechamento no site. Sem conta de destino, sem observação e sem e-mail.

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
  'pix_troca_confirmada', 'pix_troca_recusada', 'relatorio_exportado',
  'recebimento_fora_lancado', 'pix_cadastrado', 'retrospectiva_reenviada'
]::text[]));

-- @@event_wrapped_off_platform
create or replace function public.event_wrapped_off_platform(p_event_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'kind', m.kind,
        'description', m.description,
        'amount_cents', m.amount_cents
      )
      order by m.created_at, m.id
    ),
    '[]'::jsonb
  )
  from public.event_manual_entries m
  where m.event_id = p_event_id
    and m.kind in ('diferenca_meia', 'meia_fora', 'inteira_fora', 'correcao');
$$;
-- @@end event_wrapped_off_platform

revoke all on function public.event_wrapped_off_platform(uuid) from public, anon, authenticated, service_role;
grant execute on function public.event_wrapped_off_platform(uuid) to service_role;

"use client";

import { useEffect, useRef, useState } from "react";

import {
  browserFormDraftStorage,
  clearEventFormDraft,
  EVENT_FORM_DRAFT_DEBOUNCE_MS,
  eventFormDraftDiffers,
  eventFormDraftSnapshot,
  type EventFormDraft,
  type EventFormDraftFields,
  type EventFormDraftScope,
  readEventFormDraft,
  writeEventFormDraft,
} from "@/lib/events/form-draft";

type Options = {
  /** Sem usuário conhecido, não guarda nada (nunca mistura contas no mesmo navegador). */
  userId: string | null;
  scope: EventFormDraftScope;
  enabled: boolean;
  fields: EventFormDraftFields;
  isDirty: boolean;
};

/**
 * Rascunho no navegador: oferece restaurar o que estava preenchido,
 * grava com atraso e apaga depois de salvar ou descartar.
 */
export function useEventFormDraft({ userId, scope, enabled: wanted, fields, isDirty }: Options) {
  const enabled = wanted && Boolean(userId);
  const user = userId ?? "";
  const [offer, setOffer] = useState<EventFormDraft | null>(null);
  // Retrato do formulário na hora em que foi salvo: até mudar algo, não grava de novo.
  const [savedSnapshot, setSavedSnapshot] = useState<string | null>(null);
  const snapshot = eventFormDraftSnapshot(fields);
  const paused = savedSnapshot !== null && savedSnapshot === snapshot;
  const latest = useRef({ fields, isDirty, offer, paused });

  useEffect(() => {
    latest.current = { fields, isDirty, offer, paused };
  });

  useEffect(() => {
    if (!enabled) return;
    const stored = readEventFormDraft(browserFormDraftStorage(), user, scope);
    if (stored && eventFormDraftDiffers(stored, latest.current.fields)) {
      setOffer(stored);
    }
  }, [enabled, user, scope]);

  useEffect(() => {
    if (!enabled || offer || paused) return;
    const timer = window.setTimeout(() => {
      const storage = browserFormDraftStorage();
      const now = latest.current;
      if (now.isDirty) writeEventFormDraft(storage, user, scope, now.fields);
      else clearEventFormDraft(storage, user, scope);
    }, EVENT_FORM_DRAFT_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [enabled, offer, paused, user, scope, isDirty, snapshot]);

  useEffect(() => {
    if (!enabled) return;
    const flush = () => {
      const now = latest.current;
      if (now.offer || now.paused || !now.isDirty) return;
      writeEventFormDraft(browserFormDraftStorage(), user, scope, now.fields);
    };
    const onHide = () => {
      if (document.visibilityState === "hidden") flush();
    };
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", onHide);
    return () => {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", onHide);
    };
  }, [enabled, user, scope]);

  const warnOnLeave = enabled && isDirty && !paused;
  useEffect(() => {
    if (!warnOnLeave) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [warnOnLeave]);

  /** Fecha o aviso e devolve o rascunho para o formulário preencher. */
  function restore(): EventFormDraft | null {
    const current = offer;
    setOffer(null);
    return current;
  }

  function discard() {
    if (enabled) clearEventFormDraft(browserFormDraftStorage(), user, scope);
    setOffer(null);
  }

  /** Depois de salvar: apaga e para de gravar até o formulário mudar de novo. */
  function clearAfterSave() {
    if (enabled) clearEventFormDraft(browserFormDraftStorage(), user, scope);
    setOffer(null);
    setSavedSnapshot(snapshot);
  }

  return { offer, restore, discard, clearAfterSave, enabled };
}

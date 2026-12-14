"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { CloseDashboard } from "@/components/reports/CloseDashboard";
import type { CloseModel } from "@/lib/reports/close-dashboard";

/** Abre o mesmo fechamento em tela cheia, sem outro endereço e sem buscar dado novo. */
export function Retrospective({
  model,
  sessionLinks,
}: {
  model: CloseModel;
  sessionLinks: { href: string; label: string; current: boolean }[];
}) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    dialogRef.current?.focus();
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") close();
    }
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = previous;
      window.removeEventListener("keydown", onKey);
    };
  }, [close, open]);

  return (
    <>
      <button
        className="inline-flex min-h-11 items-center rounded-full bg-[#ffbd38] px-4 font-semibold text-black"
        onClick={() => setOpen(true)}
        type="button"
      >
        Ver retrospectiva
      </button>
      {open ? (
        <div
          aria-label="Retrospectiva do evento"
          aria-modal="true"
          className="fixed inset-0 z-[80] overflow-y-auto bg-byla-bg text-foreground outline-none"
          ref={dialogRef}
          role="dialog"
          tabIndex={-1}
        >
          <div className="mx-auto w-full max-w-6xl px-4 pb-10 pt-[max(0.75rem,env(safe-area-inset-top))]">
            <div className="mb-3 flex justify-end">
              <button className="min-h-11 rounded-full px-4 text-base font-semibold" onClick={close} type="button">
                Fechar
              </button>
            </div>
            <CloseDashboard desktopSessions model={model} sessionLinks={sessionLinks} stickySessions={false} />
          </div>
        </div>
      ) : null}
    </>
  );
}

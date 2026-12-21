"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useWorkspace } from "@/components/workspace-provider";
import { waitForWorkspaceMutations } from "@/lib/supabase/sync";
import { syncQontoAccount } from "./qonto-sync-client";

type SyncContext = { syncing: boolean; revision: number; synchronize: () => Promise<void> };
const QontoContext = createContext<SyncContext | null>(null);

export function useQontoSync() {
  const value = useContext(QontoContext);
  if (!value) throw new Error("La synchronisation Qonto nécessite un espace de travail.");
  return value;
}

export function QontoSyncButton({ label = "Synchroniser Qonto", disabled }: { label?: string; disabled?: boolean }) {
  const { syncing, synchronize } = useQontoSync();
  return <Button size="sm" variant="secondary" disabled={disabled || syncing} aria-busy={syncing} onClick={() => void synchronize()}>
    <RefreshCw aria-hidden="true" className={syncing ? "size-4 animate-spin" : "size-4"} />
    {syncing ? "Synchronisation…" : label}
  </Button>;
}

export function QontoSyncProvider({ children }: { children: ReactNode }) {
  const { mode, workspace, refresh } = useWorkspace();
  const company = mode === "supabase" && workspace?.canManageBusiness ? workspace.organizationId : null;
  return <QontoSession key={company ? workspace?.userId + ":" + company : mode} company={company} refresh={refresh}>
    {children}
  </QontoSession>;
}

function QontoSession({ company, refresh, children }: { company: string | null; refresh: () => Promise<void>; children: ReactNode }) {
  const [syncing, setSyncing] = useState(false);
  const [revision, setRevision] = useState(0);
  const active = useRef<AbortController | null>(null);

  const run = useCallback(async (manual: boolean) => {
    if (!company || active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setSyncing(true);
    let inactive = false;
    try {
      await waitForWorkspaceMutations();
      const result = await syncQontoAccount(company, controller.signal);
      if (controller.signal.aborted) return;
      if (result === "paused" || result === "not_connected") {
        inactive = true;
        if (manual) toast.info(result === "paused" ? "Connexion Qonto en pause." : "Aucun compte Qonto connecté.");
        return;
      }
      if (manual) {
        if (result === "done") toast.success("Synchronisation Qonto terminée.");
        else toast.info(result === "busy" ? "Une synchronisation est déjà en cours." : "Import partiel. La prochaine synchronisation reprendra la suite.");
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      if (manual) toast.error(error instanceof Error && error.name === "Error" ? error.message : "Synchronisation Qonto impossible. Réessayez.");
      else toast.warning("Synchronisation Qonto interrompue. Réessayez depuis le journal bancaire.");
    } finally {
      if (!controller.signal.aborted) {
        // Even a failed import may have committed pages before the interruption.
        if (!inactive || manual) setRevision(value => value + 1);
        if (!inactive) await refresh().catch(() => toast.warning("Actualisez la page pour voir les dernières écritures."));
        if (active.current === controller) {
          active.current = null;
          setSyncing(false);
        }
      }
    }
  }, [company, refresh]);

  useEffect(() => {
    if (!company) return;
    let hiddenAt: number | null = null;
    let opened = false;
    const onOpen = () => {
      if (document.visibilityState === "hidden") {
        hiddenAt = Date.now();
        return;
      }
      if (!navigator.onLine || (opened && (hiddenAt === null || Date.now() - hiddenAt < 60_000))) return;
      opened = true;
      hiddenAt = null;
      void run(false);
    };
    const onReconnect = () => { opened = false; onOpen(); };
    const initial = window.setTimeout(onOpen, 0);
    document.addEventListener("visibilitychange", onOpen);
    window.addEventListener("online", onReconnect);
    return () => {
      window.clearTimeout(initial);
      document.removeEventListener("visibilitychange", onOpen);
      window.removeEventListener("online", onReconnect);
      active.current?.abort();
      active.current = null;
    };
  }, [company, run]);

  return <QontoContext.Provider value={{ syncing, revision, synchronize: () => run(true) }}>
    {children}
  </QontoContext.Provider>;
}

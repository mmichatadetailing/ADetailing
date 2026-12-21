"use client";

import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { useWorkspace } from "@/components/workspace-provider";
import { elapsedMs, parseTimer, toggleTimer, type FieldTimer } from "@/lib/domain/field";
import type { Intervention } from "@/lib/domain/types";
import { useDemoStore } from "@/lib/demo/store";
import { queueWorkspaceMutation, type WorkspaceMutation } from "@/lib/supabase/sync";

export function useFieldWork(job: Intervention, userId?: string) {
  const { mode } = useWorkspace();
  const key = ["adetailing-timer", job.organizationId, userId, job.id].join(":");
  const [timer, setTimer] = useState<FieldTimer | null>(() => {
    if (job.status !== "in_progress") return null;
    try { return parseTimer(localStorage.getItem(key)); } catch { return null; }
  });
  const busy = useRef(false);
  const [sending, setSending] = useState(false);
  const [awaitingRefresh, setAwaitingRefresh] = useState<Intervention | null>(null);
  // Hydration replaces the job object. Never enable a second action on an old balance.
  const saving = sending || awaitingRefresh === job;
  const active = job.status === "in_progress" && timer;
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!active || active.started === null) return;
    const tick = () => setNow(Date.now());
    const interval = window.setInterval(tick, 1000);
    document.addEventListener("visibilitychange", tick);
    return () => { clearInterval(interval); document.removeEventListener("visibilitychange", tick); };
  }, [active]);

  useEffect(() => {
    function changed(event: StorageEvent) {
      if (event.key === key) setTimer(parseTimer(event.newValue));
    }
    window.addEventListener("storage", changed);
    return () => window.removeEventListener("storage", changed);
  }, [key]);

  function record(value: FieldTimer | null) {
    setTimer(value);
    setNow(Date.now());
    try {
      if (value) localStorage.setItem(key, JSON.stringify(value));
      else localStorage.removeItem(key);
    } catch {
      if (value) toast.warning("Gardez cette page ouverte : le téléphone ne peut pas mémoriser le chrono.");
    }
  }

  // Supabase confirms first. The workspace provider refreshes the store after the batch.
  async function save(mutation: WorkspaceMutation, demo: () => void) {
    if (busy.current || saving) return false;
    if (mode === "demo") {
      demo();
      return true;
    }
    if (!navigator.onLine) {
      toast.error("Hors connexion. Réessayez une fois le réseau rétabli.");
      return false;
    }
    busy.current = true;
    setSending(true);
    try {
      const result = await queueWorkspaceMutation(mutation);
      if (result === undefined) toast.error("Enregistrement indisponible. Réessayez.");
      if (!result) return false;
      setAwaitingRefresh(job);
      return true;
    } finally {
      busy.current = false;
      setSending(false);
    }
  }

  async function start() {
    const started = Date.now();
    if (job.status !== "in_progress") {
      const ok = await save({ action: "setInterventionStatus", interventionId: job.id, status: "in_progress", expectedStatus: job.status },
        () => useDemoStore.getState().setInterventionStatus(job.id, "in_progress"));
      if (!ok) return;
    }
    record(toggleTimer(null, started));
  }

  return {
    timer: active || null, elapsed: active ? elapsedMs(active, now) : 0,
    toggle: () => record(toggleTimer(timer, Date.now())),
    clearTimer: () => record(null),
    start, save, saving,
  };
}

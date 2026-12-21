type SyncResult = "done" | "pending" | "busy" | "paused" | "not_connected";
type SyncReply = { inactive?: "paused" | "not_connected"; busy?: boolean; pending?: boolean; error?: string };

// Each import is time-boxed by the server and saves a checkpoint. Bound the
// catch-up work per opening, including when another device holds the lease.
const maxImports = 6;
const maxStatusChecks = 20;

export async function syncQontoAccount(expectedOrganizationId: string, signal: AbortSignal): Promise<SyncResult> {
  let observing = false;
  let imports = 0;
  let checks = 0;
  for (;;) {
    signal.throwIfAborted();
    const action = observing ? "sync_status" : "sync";
    if (observing) checks++;
    else imports++;
    const response = await fetch("/api/integrations/qonto", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, expectedOrganizationId }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(65_000)]),
    });
    const result = await response.json().catch(() => null) as SyncReply | null;
    if (!response.ok || !result) throw new Error(result?.error || "Synchronisation Qonto indisponible.");
    if (result.inactive) return result.inactive;
    if (typeof result.busy !== "boolean" || typeof result.pending !== "boolean") {
      throw new Error("Qonto n’a pas confirmé la synchronisation.");
    }
    if (!result.busy && !result.pending) return "done";
    observing = result.busy;
    if (observing && checks >= maxStatusChecks) return "busy";
    if (!observing && imports >= maxImports) return "pending";
    await new Promise(resolve => setTimeout(resolve, observing ? 3_000 : 1_500));
    if (document.visibilityState === "hidden") return observing ? "busy" : "pending";
  }
}

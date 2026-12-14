"use client";

import { Link2, RefreshCw } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import type { MaintenanceCredits } from "@/lib/domain/maintenance-bank";
import { formatDate, formatMoney } from "@/lib/utils";

const endpoint = "/api/integrations/qonto";
const dateLabel = (value: string) => formatDate(value, { timeZone: "Europe/Paris", day: "numeric", month: "short", year: "numeric" });

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { cache: "no-store", ...init });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "Qonto est indisponible pour le moment.");
  return data;
}
const post = (body: object) => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

export function SyncMaintenanceButton({ refresh }: {refresh: () => Promise<void>}) {
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const sync = async () => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      const result = await request<{busy: boolean; pending: boolean}>(endpoint, post({action: "sync"}));
      if (result.busy) toast.info("Synchronisation indisponible ou déjà en cours. Vérifiez le journal bancaire.");
      else if (result.pending) toast.info("Import en cours. Les rapprochements se poursuivront à la prochaine synchronisation.");
      else toast.success("Synchronisation terminée. Les échéances ont été actualisées.");
      await refresh().catch(() => toast.warning("Actualisez la page pour voir les derniers paiements."));
    } catch (e) { toast.error(e instanceof Error ? e.message : "Synchronisation impossible."); }
    finally { lock.current = false; setBusy(false); }
  };
  return <Button size="sm" variant="secondary" disabled={busy} onClick={() => void sync()}><RefreshCw className={busy ? "size-4 animate-spin" : "size-4"} />{busy ? "Synchronisation…" : "Synchroniser Qonto"}</Button>;
}

export interface MaintenanceLinkTarget { id: string; client: string; contract: string; dueOn: string; amount: number }

export function MaintenancePaymentPicker({ target, onClose, refresh }: {
  target: MaintenanceLinkTarget; onClose: () => void; refresh: () => Promise<void>;
}) {
  const [page, setPage] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [data, setData] = useState<MaintenanceCredits | null>(null);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState("");
  const [saving, setSaving] = useState(false);
  const lock = useRef(false);
  const reload = (nextPage = page) => {
    setSelected(""); setData(null); setError(""); setPage(nextPage); setAttempt(n => n + 1);
  };
  useEffect(() => {
    const controller = new AbortController();
    void request<MaintenanceCredits>(endpoint + "?maintenancePeriod=" + encodeURIComponent(target.id) + "&page=" + page, { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setData(result); })
      .catch(e => { if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "Liste indisponible."); });
    return () => controller.abort();
  }, [target.id, page, attempt]);
  const ready = data?.state === "ready" ? data : null;
  const choice = ready?.options.find(o => o.id === selected);
  const submit = async () => {
    if (!ready || !choice || lock.current || ready.amount !== target.amount) return;
    lock.current = true; setSaving(true); setError("");
    try {
      await request(endpoint, post({action: "link_maintenance", periodId: target.id, transactionId: choice.id, expectedAmount: ready.amount,
        expectedSettledAt: choice.settled_at, expectedVersion: choice.version, sourceJobId: choice.source_job, receiptId: ready.receipt}));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Rapprochement impossible."); setData(null); setSelected(""); setSaving(false); lock.current = false; return;
    }
    toast.success(choice.source_job ? "Paiement réaffecté à l’entretien. Le chiffre d’affaires est inchangé." : "Paiement rattaché à l’échéance.");
    onClose();
    await refresh().catch(() => toast.warning("Le paiement est rattaché. Actualisez la page pour le voir."));
  };
  return <Modal open onClose={() => { if (!lock.current) onClose(); }} title="Rattacher un paiement Qonto"
    description={target.client + " · " + target.contract + " · " + formatMoney(target.amount) + " · " + dateLabel(target.dueOn)}>
    <div className="grid gap-4">
      {error && <div role="alert" className="text-sm text-red-700">{error} <Button size="sm" variant="ghost" onClick={() => reload()}>Actualiser la liste</Button></div>}
      {!data && !error && <p role="status">Recherche des paiements…</p>}
      {data?.state === "offline" && <p>Qonto n’est pas connecté ou est en pause. <Link className="underline" href="/banque">Ouvrir le journal bancaire</Link></p>}
      {ready && ready.amount !== target.amount && <p role="alert">Le montant de l’échéance a changé. Fermez puis actualisez la page.</p>}
      {ready && ready.amount === target.amount && <>
        {ready.options.length ? <fieldset disabled={saving} className="grid gap-2"><legend className="mb-2 text-sm font-bold">Quel encaissement correspond à cette échéance ?</legend>
          {ready.options.map(o => <label key={o.id} className="flex cursor-pointer items-start gap-3 rounded-xl border border-line p-3 has-checked:border-emerald-500">
            <input type="radio" name="qonto-credit" className="mt-1 accent-emerald-600" checked={selected === o.id} onChange={() => setSelected(o.id)} />
            <span className="min-w-0 break-words text-sm"><strong>{o.counterparty || o.label || "Encaissement Qonto"}</strong> · {dateLabel(o.settled_at)} · {formatMoney(ready.amount)}
              {(o.reference || o.label !== o.counterparty) && <span className="block text-zinc-600">{[o.label !== o.counterparty && o.label, o.reference].filter(Boolean).join(" · ")}</span>}
              {o.source_job && <span className="block font-semibold">Prestation automatique : {[o.source_client, o.source_title].filter(Boolean).join(" · ")}</span>}
            </span></label>)}</fieldset> : <p>Aucun crédit disponible de {formatMoney(ready.amount)}. Si le paiement est récent, lancez « Synchroniser Qonto » depuis l’échéancier.</p>}
        {(page > 0 || ready.hasMore) && <div className="flex items-center justify-between"><Button size="sm" variant="ghost" disabled={saving || !page} onClick={() => reload(page - 1)}>Précédent</Button><span>Page {page + 1}</span><Button size="sm" variant="ghost" disabled={saving || !ready.hasMore} onClick={() => reload(page + 1)}>Suivant</Button></div>}
        {choice?.source_job && <p role="status" className="rounded-xl border border-line p-3 text-sm">La prestation automatique sera marquée annulée. Son paiement sera transféré à cet entretien, à la même date et sans changer le chiffre d’affaires.</p>}
        {ready.receipt && <p className="text-sm">L’encaissement déjà saisi sera conservé. Aucun second paiement ne sera créé.</p>}
      </>}
      <div className="flex flex-wrap justify-end gap-2"><Button variant="ghost" disabled={saving} onClick={onClose}>Fermer</Button>
        <Button disabled={!choice || ready?.amount !== target.amount || saving} onClick={() => void submit()}><Link2 className="size-4"/>{saving ? "Rattachement…" : choice?.source_job ? "Réaffecter ce paiement" : "Rattacher le paiement"}</Button></div>
    </div>
  </Modal>;
}

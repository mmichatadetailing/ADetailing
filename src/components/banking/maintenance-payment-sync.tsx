"use client";

import { Link2, RefreshCw } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { Input } from "@/components/ui/field";
import type { MaintenanceCredits, MaintenanceLinkTarget } from "@/lib/domain/maintenance-bank";
import type { BankTransaction } from "@/lib/domain/banking";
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

export type { MaintenanceLinkTarget } from "@/lib/domain/maintenance-bank";

export function MaintenancePaymentPicker({ target, transaction, onBack, onClose, refresh }: {
  target: MaintenanceLinkTarget; transaction?: BankTransaction; onBack?: () => void; onClose: () => void; refresh: () => Promise<void>;
}) {
  const [page, setPage] = useState(0);
  const [query, setQuery] = useState("");
  const [accepted, setAccepted] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [data, setData] = useState<MaintenanceCredits | null>(null);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState("");
  const [saving, setSaving] = useState(false);
  const lock = useRef(false);
  const reload = (nextPage = page) => {
    setSelected(""); setAccepted(false); setData(null); setError(""); setPage(nextPage); setAttempt(n => n + 1);
  };
  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({maintenancePeriod:target.id,manual:"1",page:String(page),q:query.trim()});
    if (transaction) params.set("transaction",transaction.id);
    const timer = window.setTimeout(() => {
      void request<MaintenanceCredits>(endpoint + "?" + params, { signal: controller.signal })
        .then(result => { if (!controller.signal.aborted) setData(result); })
        .catch(e => { if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "Liste indisponible."); });
    }, query ? 200 : 0);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [target.id, transaction, page, query, attempt]);
  const ready = data?.state === "ready" ? data : null;
  const choice = ready?.options.find(o => o.id === (transaction?.id ?? selected));
  const difference = choice ? choice.amount_cents - target.amount : 0;
  const stale = Boolean(transaction && choice && (transaction.amount_cents !== choice.amount_cents
    || Date.parse(transaction.remote_updated_at!) !== Date.parse(choice.version) || Date.parse(transaction.settled_at!) !== Date.parse(choice.settled_at)));
  const submit = async () => {
    if (!ready || !choice || lock.current || stale || (difference !== 0 && !accepted) || ready.amount !== target.amount) return;
    lock.current = true; setSaving(true); setError("");
    try {
      await request(endpoint, post({action: "settle_maintenance", periodId: target.id, transactionId: choice.id, planned:ready.amount,
        amount:choice.amount_cents, settledAt:choice.settled_at, version:choice.version, sourceJob:choice.source_job,
        receipt:ready.receipt, acceptDifference:difference !== 0 && accepted}));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Rapprochement impossible."); setData(null); setSelected(""); setAccepted(false); setSaving(false); lock.current = false; return;
    }
    toast.success("Échéance soldée · " + formatMoney(choice.amount_cents) + " encaissés.");
    onClose();
    await refresh().catch(() => toast.warning("Le paiement est rattaché. Actualisez la page pour le voir."));
  };
  return <Modal open onClose={() => { if (!lock.current) onClose(); }} title="Rattacher un paiement Qonto"
    description={target.client + " · " + target.contract + " · " + formatMoney(target.amount) + " · " + dateLabel(target.dueOn)}>
    <div className="grid gap-4">
      {!transaction && <Input type="search" aria-label="Rechercher une transaction Qonto" placeholder="Payeur, référence, date ou montant…" maxLength={160} value={query} disabled={saving}
        onChange={event => { setQuery(event.target.value); reload(0); }} />}
      {error && <div role="alert" className="text-sm text-red-700">{error} <Button size="sm" variant="ghost" onClick={() => reload()}>Actualiser la liste</Button></div>}
      {!data && !error && <p role="status">Recherche des paiements…</p>}
      {data?.state === "offline" && <p>Qonto n’est pas connecté ou est en pause. <Link className="underline" href="/banque">Ouvrir le journal bancaire</Link></p>}
      {ready && ready.amount !== target.amount && <p role="alert">Le montant de l’échéance a changé. Fermez puis actualisez la page.</p>}
      {ready && ready.amount === target.amount && <>
        {transaction ? (choice && !stale ? <div className="rounded-xl border border-line p-3"><p className="text-xs text-zinc-500">Transaction sélectionnée</p><p className="font-bold">{choice.counterparty || choice.label} · {formatMoney(choice.amount_cents)}</p><p className="text-sm">{dateLabel(choice.settled_at)} · {choice.reference || choice.label}</p>{choice.source_job && <p className="text-sm">Prestation automatique : {choice.source_title}</p>}</div>
          : <p role="alert">Cette transaction a changé ou n’est pas disponible pour cette échéance. Aucun paiement ajouté.</p>)
        : ready.options.length ? <fieldset disabled={saving} className="grid gap-2"><legend className="mb-2 text-sm font-bold">Quel encaissement correspond à cette échéance ?</legend>
          {ready.options.map(o => <label key={o.id} className="flex cursor-pointer items-start gap-3 rounded-xl border border-line p-3 has-checked:border-emerald-500">
            <input type="radio" name="qonto-credit" className="mt-1 accent-emerald-600" checked={selected === o.id} onChange={() => {setSelected(o.id); setAccepted(false);}} />
            <span className="min-w-0 break-words text-sm"><strong>{o.counterparty || o.label || "Encaissement Qonto"}</strong> · {dateLabel(o.settled_at)} · {formatMoney(o.amount_cents)}
              {(o.reference || o.label !== o.counterparty) && <span className="block text-zinc-600">{[o.label !== o.counterparty && o.label, o.reference].filter(Boolean).join(" · ")}</span>}
              {o.source_job && <span className="block font-semibold">Prestation automatique : {[o.source_client, o.source_title].filter(Boolean).join(" · ")}</span>}
            </span></label>)}</fieldset> : <p>{query ? "Aucun crédit disponible pour cette recherche." : "Aucun crédit disponible. Si le paiement est récent, synchronisez Qonto depuis l’échéancier."}</p>}
        {(page > 0 || ready.hasMore) && <div className="flex items-center justify-between"><Button size="sm" variant="ghost" disabled={saving || !page} onClick={() => reload(page - 1)}>Précédent</Button><span>Page {page + 1}</span><Button size="sm" variant="ghost" disabled={saving || !ready.hasMore} onClick={() => reload(page + 1)}>Suivant</Button></div>}
        {choice?.source_job && <p role="status" className="rounded-xl border border-line p-3 text-sm">La prestation automatique sera marquée annulée. Son paiement sera transféré à cet entretien, à la même date et sans changer le chiffre d’affaires.</p>}
        {ready.receipt && <p className="text-sm">Le paiement déjà saisi sera réutilisé. Aucun second paiement ne sera créé.</p>}
        {choice && !stale && difference !== 0 && <div className="grid gap-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
          <strong>Écart : {difference > 0 ? "+" : "−"}{formatMoney(Math.abs(difference))}</strong>
          <p>Prévu : {formatMoney(ready.amount)} · Encaissé : {formatMoney(choice.amount_cents)}. Rien ne restera à payer sur cette échéance.</p>
          <label className="flex cursor-pointer items-start gap-2 font-semibold"><input type="checkbox" className="mt-1" disabled={saving} checked={accepted} onChange={e => setAccepted(e.target.checked)} />Solder cette échéance avec le montant réel de {formatMoney(choice.amount_cents)}</label>
        </div>}
      </>}
      <div className="flex flex-wrap justify-end gap-2">{onBack && <Button variant="ghost" disabled={saving} onClick={onBack}>Changer d’échéance</Button>}<Button variant="ghost" disabled={saving} onClick={onClose}>Fermer</Button>
        <Button disabled={!choice || stale || ready?.amount !== target.amount || (difference !== 0 && !accepted) || saving} onClick={() => void submit()}><Link2 className="size-4"/>{saving ? "Rattachement…" : choice?.source_job ? "Réaffecter ce paiement" : "Rattacher le paiement"}</Button></div>
    </div>
  </Modal>;
}

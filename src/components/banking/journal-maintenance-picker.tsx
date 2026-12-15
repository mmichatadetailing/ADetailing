"use client";

import { useMemo, useState } from "react";
import { useDemoStore } from "@/lib/demo/store";
import { journalMaintenanceTargets, type MaintenanceLinkTarget } from "@/lib/domain/maintenance-bank";
import type { BankTransaction } from "@/lib/domain/banking";
import { formatDate, formatMoney, normalizeText } from "@/lib/utils";
import { Modal } from "@/components/ui/modal";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/field";
import { MaintenancePaymentPicker } from "./maintenance-payment-sync";

type Props = { tx: BankTransaction; onClose: () => void; refresh: () => Promise<void> };
const date = (value: string) => formatDate(value,{timeZone:"Europe/Paris",day:"2-digit",month:"long",year:"numeric"});

export function JournalMaintenancePicker(props: Props) {
  const periods = useDemoStore(s=>s.maintenanceBillingPeriods), contracts = useDemoStore(s=>s.maintenanceContracts);
  const payments = useDemoStore(s=>s.payments), clients = useDemoStore(s=>s.clients);
  const targets = useMemo(() => journalMaintenanceTargets(props.tx,{maintenanceBillingPeriods:periods,maintenanceContracts:contracts,payments,clients}),
    [props.tx,periods,contracts,payments,clients]);
  return <JournalMaintenanceChoice {...props} targets={targets}/>;
}

export function JournalMaintenanceChoice({tx, targets, onClose, refresh}: Props & {targets:MaintenanceLinkTarget[]}) {
  const [query,setQuery] = useState("");
  const [selected,setSelected] = useState("");
  const [target,setTarget] = useState<MaintenanceLinkTarget | null>(null);
  const [limit,setLimit] = useState(25);
  if (target) return <MaintenancePaymentPicker key={target.id} target={target} transaction={tx} onClose={onClose} onBack={()=>setTarget(null)} refresh={refresh}/>;
  const key = normalizeText(query);
  const matches = targets.filter(t => !key || normalizeText([t.client,t.contract,t.dueOn,date(t.dueOn),formatMoney(t.amount)].join(" ")).includes(key));
  const choice = matches.find(t=>t.id===selected);
  return <Modal open onClose={onClose} title="Associer à un entretien" description={[tx.counterparty || tx.label, formatMoney(tx.amount_cents), date(tx.settled_at!)].join(" · ")}>
    <div className="grid gap-4">
      <Input type="search" aria-label="Rechercher une échéance" placeholder="Client, contrat ou mois…" value={query} onChange={e=>{setQuery(e.target.value); setSelected(""); setLimit(25);}}/>
      {matches.length ? <fieldset className="grid gap-2"><legend className="mb-2 text-sm font-bold">Échéance à solder</legend>
        {matches.slice(0,limit).map(t => <label key={t.id} className="flex cursor-pointer items-start gap-3 rounded-xl border border-line p-3 has-checked:border-emerald-500">
          <input type="radio" name="maintenance-period" className="mt-1 accent-emerald-600" checked={selected===t.id} onChange={()=>setSelected(t.id)}/>
          <span className="min-w-0 break-words text-sm"><strong>{t.client}</strong> · {t.contract}<span className="block">{date(t.dueOn)} · {formatMoney(t.amount)} prévus</span></span>
        </label>)}
      </fieldset> : <p>{query ? "Aucune échéance pour cette recherche." : "Aucune échéance disponible pour cette transaction."}</p>}
      {matches.length>limit && <Button variant="ghost" onClick={()=>setLimit(n=>n+25)}>Afficher plus d’échéances</Button>}
      <div className="flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>Fermer</Button>
        <Button disabled={!choice} onClick={()=>choice && setTarget(choice)}>Vérifier le rattachement</Button></div>
    </div>
  </Modal>;
}

import { createRoot } from "react-dom/client";
import { useState } from "react";
import { MaintenancePaymentPicker } from "../../src/components/banking/maintenance-payment-sync";
import { JournalMaintenanceChoice } from "../../src/components/banking/journal-maintenance-picker";
import type { BankTransaction } from "../../src/lib/domain/banking";

// Browser-only fixture: the real picker, without production credentials or a public application route.
function Fixture() {
  const [open, setOpen] = useState(true);
  const [refreshed, setRefreshed] = useState(false);
  if (open && location.search === "?journal") {
    const tx: BankTransaction = {id:"chosen",remote_id:"chosen",account_name:"Principal",side:"credit",currency:"EUR",status:"completed",amount_cents:9500,
      counterparty:"Payeur du journal",label:"Entretien",reference:"REFERENCE-ABC",operation_type:"transfer",settled_at:"2026-09-15T12:00:00Z",emitted_at:"2026-09-15T12:00:00Z",
      remote_updated_at:"2026-09-16T12:00:00Z",reconciliation:"unmatched",payment_id:null,expense_id:null,expense_month:null,created_entry:false,ignored_reason:null};
    return <JournalMaintenanceChoice tx={tx} targets={[{id:"october",client:"Client Martin",contract:"Formule mensuelle",dueOn:"2026-10-10",amount:9900},
      {id:"other",client:"Autre client",contract:"Autre contrat",dueOn:"2026-09-10",amount:9500}]} onClose={()=>setOpen(false)} refresh={async()=>setRefreshed(true)}/>;
  }
  return open ? <MaintenancePaymentPicker target={{id:"period",client:"Client exemple",contract:"Forfait 6 mois",amount:60000,dueOn:"2026-09-10"}}
    onClose={() => setOpen(false)} refresh={async () => setRefreshed(true)}/> : <p>{refreshed ? "Échéancier actualisé" : "Fermé"}</p>;
}
createRoot(document.getElementById("root")!).render(<Fixture/>);

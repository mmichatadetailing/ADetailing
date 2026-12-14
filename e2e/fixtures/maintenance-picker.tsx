import { createRoot } from "react-dom/client";
import { useState } from "react";
import { MaintenancePaymentPicker } from "../../src/components/banking/maintenance-payment-sync";

// Browser-only fixture: the real picker, without production credentials or a public application route.
function Fixture() {
  const [open, setOpen] = useState(true);
  const [refreshed, setRefreshed] = useState(false);
  return open ? <MaintenancePaymentPicker target={{id:"period",client:"Client exemple",contract:"Forfait 6 mois",amount:60000,dueOn:"2026-09-10"}}
    onClose={() => setOpen(false)} refresh={async () => setRefreshed(true)}/> : <p>{refreshed ? "Échéancier actualisé" : "Fermé"}</p>;
}
createRoot(document.getElementById("root")!).render(<Fixture/>);

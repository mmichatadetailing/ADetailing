"use client";

import { Banknote, CheckCircle2 } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { useWorkspace } from "@/components/workspace-provider";
import { getInterventionWorkflow } from "@/lib/domain/intervention-workflow";
import type { Intervention } from "@/lib/domain/types";
import { useDemoStore } from "@/lib/demo/store";
import { formatMoney } from "@/lib/utils";
import type { useFieldWork } from "./use-field-work";

export function FieldPayment({ job, work }: { job: Intervention; work: ReturnType<typeof useFieldWork> }) {
  const { mode, workspace } = useWorkspace();
  const data = useDemoStore();
  const [confirm, setConfirm] = useState<number>();
  const invoice = data.invoices.find(item => item.id === job.invoiceId);
  const workflow = getInterventionWorkflow(job, invoice, data.payments);
  const { outstanding } = workflow;
  if (job.maintenanceContractId) return <p className="text-sm font-semibold text-emerald-700">Visite incluse · 0 € à encaisser</p>;
  if (mode !== "demo" && !workspace?.canManageBusiness) return null;
  if (!outstanding) return <p className="flex items-center gap-2 text-sm font-semibold text-emerald-700">
    <CheckCircle2 className="size-4" /> {workflow.paymentState.label}
  </p>;

  async function cash() {
    if (confirm !== outstanding) return;
    const paidAt = new Date().toISOString();
    const amount = outstanding;
    const payment = { paymentId: crypto.randomUUID(), amount, method: "Espèces", paidAt };
    const saved = invoice
      ? await work.save({ action: "addPayment", invoiceId: invoice.id, ...payment }, () => data.addPayment(invoice.id, amount, payment.method, paidAt))
      : await work.save({ action: "addInterventionPayment", interventionId: job.id, ...payment }, () => data.addInterventionPayment(job.id, amount, payment.method, paidAt));
    if (saved) setConfirm(undefined);
  }
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div>
        <p className="text-xs font-medium text-zinc-600">Reste à encaisser</p>
        <p className="text-xl font-bold">{formatMoney(outstanding)}</p>
      </div>
      {job.status === "completed" && (!job.invoiceId || invoice) && <Button variant="secondary" className="min-h-12" disabled={work.saving} onClick={() => setConfirm(outstanding)}>
        <Banknote className="size-5" /> Espèces
      </Button>}
      <Modal open={confirm !== undefined && confirm === outstanding} title="Règlement en espèces" onClose={() => !work.saving && setConfirm(undefined)}>
        <p className="mb-5 text-sm">Avez-vous reçu le solde de <strong>{formatMoney(outstanding)}</strong> en liquide aujourd’hui ?</p>
        <Button className="min-h-13 w-full" disabled={work.saving} onClick={cash}>{work.saving ? "Enregistrement…" : "Confirmer les espèces reçues"}</Button>
        <Button className="mt-2 min-h-11 w-full" variant="ghost" disabled={work.saving} onClick={() => setConfirm(undefined)}>Annuler</Button>
      </Modal>
    </div>
  );
}

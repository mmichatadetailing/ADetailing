"use client";

import { Check } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/field";
import { Modal } from "@/components/ui/modal";
import { fieldActuals, fieldDuration } from "@/lib/domain/field";
import type { Intervention } from "@/lib/domain/types";
import { useDemoStore } from "@/lib/demo/store";

export function FinishVisit({ job, initialMinutes, saving, close, confirm }: {
  job: Intervention;
  initialMinutes: number;
  saving: boolean;
  close: () => void;
  confirm: (values: ReturnType<typeof fieldActuals>) => void;
}) {
  const members = useDemoStore(data => data.team);
  const [minutes, setMinutes] = useState(initialMinutes);
  const [overrides, setOverrides] = useState<Record<string, number>>({});
  const [verified, setVerified] = useState(false);
  const values = fieldActuals(job, minutes, overrides);
  const pending = job.checklistTotal - job.checklistDone;
  const valid = Number.isInteger(minutes) && minutes > 0 && minutes <= 1440 &&
    Object.values(values.workerMinutes).every(value => Number.isInteger(value) && value >= 0 && value <= 1440);
  return (
    <Modal open onClose={close} title="Terminer l’intervention" description={job.title}>
      <form className="space-y-4" onSubmit={event => {
        event.preventDefault();
        if (valid && !saving && (pending <= 0 || verified)) confirm(values);
      }}>
        <label className="flex items-center justify-between gap-3 text-sm font-semibold">
          <span>Durée réelle (min){minutes > 0 && <span className="block text-xs text-zinc-500">{fieldDuration(minutes)}</span>}</span>
          <Input required type="number" inputMode="numeric" min={1} max={1440} value={minutes || ""} className="w-24 text-base"
            onChange={event => setMinutes(Number(event.target.value))} />
        </label>
        {job.workers.length > 1 && <fieldset className="space-y-2 border-t border-line pt-3">
          <legend className="pr-2 text-sm font-semibold">Temps par personne (min)</legend>
          {job.workers.map(worker => {
            const member = members.find(person => person.id === worker.memberId);
            const value = values.workerMinutes[worker.memberId];
            return (
              <label className="flex items-center justify-between gap-3 text-sm" key={worker.memberId}>
                {member ? member.firstName + " " + member.lastName : "Intervenant"}
                <Input required type="number" inputMode="numeric" className="w-24 text-base" min={0} max={1440}
                  value={Number.isFinite(value) ? value : ""} onChange={event => setOverrides({ ...overrides, [worker.memberId]: event.target.valueAsNumber })} />
              </label>
            );
          })}
        </fieldset>}
        {pending > 0 && <label className="flex min-h-12 items-center gap-3 rounded-xl bg-amber-50 p-3 text-sm font-medium text-amber-900">
          <input type="checkbox" className="size-5 shrink-0" checked={verified} onChange={event => setVerified(event.target.checked)} />
          {pending === 1 ? "Je valide la dernière tâche." : "Je valide les " + pending + " tâches restantes."}
        </label>}
        <Button type="submit" className="min-h-13 w-full text-sm" disabled={!valid || saving || (pending > 0 && !verified)}>
          <Check className="size-5" /> {saving ? "Enregistrement…" : "Confirmer la fin"}
        </Button>
        <Button variant="ghost" className="min-h-11 w-full" disabled={saving} onClick={close}>Annuler</Button>
      </form>
    </Modal>
  );
}

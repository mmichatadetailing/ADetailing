"use client";

import { ArrowRight, CarFront, Check, ChevronRight, Clock3, MapPin, Navigation, Pause, Phone, Play, Square, UsersRound } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Button, buttonVariants } from "@/components/ui/button";
import { useDemoStore } from "@/lib/demo/store";
import { clockText, elapsedMs, fieldActuals, fieldCustomer, fieldDuration } from "@/lib/domain/field";
import type { Intervention } from "@/lib/domain/types";
import { cn, formatDate } from "@/lib/utils";
import { FieldPayment } from "./field-payment";
import { FinishVisit } from "./finish-visit";
import { VisitPhotos } from "./visit-photos";
import { useFieldWork } from "./use-field-work";

export function FieldVisit({ job, userId, today, onStart, onNext }: {
  job: Intervention;
  userId?: string;
  today: boolean;
  onStart: () => void;
  onNext?: () => void;
}) {
  const data = useDemoStore();
  const work = useFieldWork(job, userId);
  const [finish, setFinish] = useState<number>();
  const client = data.clients.find(item => item.id === job.clientId);
  const vehicle = data.vehicles.find(item => item.id === job.vehicleId);
  const car = [vehicle?.make, vehicle?.model, vehicle?.registration].filter(Boolean).join(" ") || job.vehicleFormat;
  const team = job.workers.map(w => data.team.find(person => person.id === w.memberId)?.firstName).filter(Boolean);
  const phone = client?.phone?.trim();
  const address = job.address?.trim();
  const active = job.status === "in_progress";
  const done = job.status === "completed";
  const paused = work.timer?.started === null;
  const { saving, timer } = work;
  const badge = done ? "Terminée" : active ? paused ? "En pause" : "En cours" : job.status === "confirmed" ? "Confirmée" : "Planifiée";

  function reviewTime() {
    const elapsed = timer ? elapsedMs(timer, Date.now()) : 0;
    setFinish(timer ? Math.max(1, Math.round(elapsed / 60000)) : job.actualDurationMinutes ?? job.plannedDurationMinutes);
  }

  async function complete(values: ReturnType<typeof fieldActuals>) {
    const ok = await work.save(
      { action: "completeIntervention", interventionId: job.id, expectedStatus: "in_progress", ...values },
      () => data.updateInterventionActuals(job.id, values),
    );
    if (ok) {
      work.clearTimer();
      setFinish(undefined);
    }
  }

  return (
    <article aria-label="Intervention sélectionnée" className="min-w-0 space-y-3">
      <div className="overflow-hidden rounded-3xl border border-line bg-surface shadow-sm">
        <div data-tone={done ? "emerald" : active ? "amber" : "teal"} className="flex flex-wrap items-center justify-between gap-2 bg-[var(--tone-soft)] px-4 py-3 text-[var(--tone-color)] sm:px-5">
          <div className="flex items-center gap-2">
            <Clock3 className="size-4" />
            <strong className="text-lg">{formatDate(job.startAt, { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Paris" })}</strong>
            <span className="text-xs font-medium">· {fieldDuration(done ? job.actualDurationMinutes ?? job.plannedDurationMinutes : job.plannedDurationMinutes)}</span>
          </div>
          <span className="flex items-center gap-1.5 text-xs font-bold">{done ? <Check className="size-4" /> : <span className="size-1.5 rounded-full bg-current" />}{badge}</span>
        </div>
        <div className="space-y-4 p-4 sm:p-5">
          <div>
            <h2 className="text-[22px] leading-tight font-bold tracking-tight">{fieldCustomer(client)}</h2>
            <p className="mt-1 text-sm font-medium">{job.title}</p>
            {(car || team.length > 0) && <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1.5 text-xs font-medium text-zinc-600">
              {car && <span className="flex items-center gap-1.5"><CarFront className="size-4 shrink-0" /> {car}</span>}
              {team.length > 0 && <span className="flex items-center gap-1.5"><UsersRound className="size-4 shrink-0" /> {team.join(", ")}</span>}
            </div>}
          </div>
          <p className="flex items-start gap-2 text-sm"><MapPin className="mt-0.5 size-4 shrink-0 text-[var(--tone-color)]" />{address || "Adresse à préciser"}</p>
          {(address || phone) && <div className="flex flex-wrap gap-2">
            {address && <a target="_blank" rel="noreferrer" className={cn(buttonVariants({ variant: "secondary" }), "min-h-12 flex-1 border-[var(--tone-border)] bg-[var(--tone-soft)] px-3 text-[var(--tone-color)]")}
              href={"https://www.google.com/maps/dir/?api=1&destination=" + encodeURIComponent(address)}>
              <Navigation className="size-4" /> Itinéraire
            </a>}
            {phone && <a href={"tel:" + phone.replace(/[^\d+]/g, "")} className={cn(buttonVariants({ variant: "secondary" }), "min-h-12 flex-1 px-3")}>
              <Phone className="size-4" /> Appeler
            </a>}
          </div>}
          {job.notes?.trim() && <p className="rounded-xl bg-amber-50 p-3 text-sm whitespace-pre-wrap text-amber-900">{job.notes}</p>}
        </div>
      </div>

      {!done && (today || active) && <div className="sticky top-[calc(var(--app-header-height)+.4rem)] z-10 rounded-3xl bg-surface shadow-sm">
        {active && timer ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-3xl border border-line p-2 pl-4">
            <div role="timer" aria-label="Temps passé" className="text-xl font-bold tracking-tight tabular-nums">{clockText(work.elapsed)}</div>
            <div className="flex flex-1 justify-end gap-2">
              <Button variant="secondary" className="size-12 p-0" aria-label={paused ? "Reprendre" : "Mettre en pause"} onClick={work.toggle} disabled={saving}>
                {paused ? <Play className="size-5" /> : <Pause className="size-5" />}
              </Button>
              <Button onClick={reviewTime} disabled={saving} className="min-h-12 px-3"><Square className="size-3 fill-current" /> Terminer</Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap gap-2">
            <Button className="min-h-14 flex-1 px-3 text-sm" disabled={saving} onClick={() => { onStart(); void work.start(); }}>
              <Play className="size-4 fill-current" /> {saving ? "Enregistrement…" : active ? "Lancer le chrono" : "Démarrer l’intervention"}
            </Button>
            {active && <Button variant="secondary" disabled={saving} className="min-h-14" onClick={reviewTime}>Terminer</Button>}
          </div>
        )}
      </div>}
      {done && onNext && <Button className="min-h-13 w-full" onClick={onNext}>Intervention suivante <ArrowRight className="size-4" /></Button>}

      {(job.items.length > 1 || job.checklistTotal > 0 || job.items.some(item => item.label !== job.title || item.quantity !== 1)) &&
        <section className="space-y-3 rounded-3xl border border-line bg-surface p-4 sm:p-5">
          <h3 className="text-sm font-bold">Au programme</h3>
          {job.items.map(item => (
            <p key={item.id} className="flex items-start gap-2 text-sm"><span className="mt-2 size-1.5 shrink-0 rounded-full bg-[var(--tone-color)]" />{item.label}{item.quantity !== 1 && " × " + item.quantity}</p>
          ))}
          {job.checklistTotal > 0 && <div className="space-y-2 border-t border-line pt-3">
            <div className="flex justify-between gap-2 text-xs font-semibold text-zinc-600">
              <span>Tâches réalisées</span><span>{job.checklistDone} / {job.checklistTotal}</span>
            </div>
            {active && job.checklistDone < job.checklistTotal &&
              <Button variant="secondary" className="min-h-12 w-full py-2" disabled={saving}
                onClick={() => work.save({ action: "incrementChecklist", interventionId: job.id, expectedItemId: job.nextChecklistItem?.id }, () => data.incrementChecklist(job.id))}>
                <Check className="size-4" /> {job.nextChecklistItem?.label || "Valider la tâche suivante"}
              </Button>}
          </div>}
        </section>}
      <VisitPhotos job={job} />
      <section className="grid gap-3 rounded-3xl border border-line bg-surface p-4 sm:p-5">
        <FieldPayment job={job} work={work} />
        <Link href={"/prestations?intervention=" + encodeURIComponent(job.id)}
          className="focus-ring flex min-h-11 items-center justify-between rounded-xl text-sm font-semibold text-zinc-600 hover:text-brand-600">
          Fiche complète <ChevronRight className="size-4" />
        </Link>
      </section>
      {active && finish !== undefined && <FinishVisit job={job} initialMinutes={finish} saving={saving} close={() => !saving && setFinish(undefined)} confirm={complete} />}
    </article>
  );
}

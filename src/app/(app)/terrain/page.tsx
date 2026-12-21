"use client";

import { CalendarDays, Check, ChevronLeft, ChevronRight, Route } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useState, useSyncExternalStore } from "react";
import { FieldVisit } from "@/components/field/field-visit";
import { Button, buttonVariants } from "@/components/ui/button";
import { useWorkspace } from "@/components/workspace-provider";
import { useDemoStore } from "@/lib/demo/store";
import { fieldCustomer, fieldDay, fieldDuration, fieldSchedule, nextFieldJob } from "@/lib/domain/field";
import { financialDateKey } from "@/lib/domain/periods";
import { canViewTeamPlanning } from "@/lib/domain/planning";
import type { Intervention } from "@/lib/domain/types";
import { cn, formatDate } from "@/lib/utils";

function subscribeDay(update: () => void) {
  const id = setInterval(update, 30_000);
  document.addEventListener("visibilitychange", update);
  return () => { clearInterval(id); document.removeEventListener("visibilitychange", update); };
}

const todayKey = () => financialDateKey(new Date().toISOString());
const dayLabel = (day: string) => formatDate(day + "T12:00:00Z", { weekday: "long", day: "numeric", month: "long", timeZone: "Europe/Paris" });
const shiftDay = (day: string, count: number) => new Date(Date.parse(day) + count * 86400000).toISOString().slice(0, 10);

function FieldSchedule({ today, requested }: { today: string; requested: string | null }) {
  const data = useDemoStore();
  const { mode, workspace } = useWorkspace();
  const userId = workspace?.userId ?? data.team[0]?.id;
  const teamAllowed = canViewTeamPlanning(workspace?.role, mode === "demo");
  const visible = fieldSchedule(data.interventions, userId, teamAllowed);
  const target = visible.find(item => item.id === requested);
  const [wholeTeam, setWholeTeam] = useState(Boolean(target && !target.workers.some(w => w.memberId === userId)));
  const [date, setDate] = useState(target ? fieldDay(target) : "");
  const [selected, setSelected] = useState(target?.id);
  const team = teamAllowed && wholeTeam;
  const schedule = team ? visible : visible.filter(item => item.workers.some(w => w.memberId === userId));
  const day = date || today;
  const jobs = schedule.filter(item => fieldDay(item) === day);
  const finished = jobs.filter(item => item.status === "completed").length;
  const current = jobs.find(item => item.id === selected) ?? nextFieldJob(jobs) ?? jobs.at(-1);
  const other = jobs.filter(item => item.id !== current?.id);
  const next = nextFieldJob(other);
  const future = schedule.find(item => fieldDay(item) > day && item.status !== "completed");
  const running = schedule.find(item => item.status === "in_progress" && fieldDay(item) !== day);
  const selectDay = (key: string) => {
    setDate(key === today ? "" : key);
    setSelected(undefined);
  };
  const open = (job: Intervention) => {
    setDate(fieldDay(job));
    setSelected(job.id);
    window.scrollTo({ top: 0, behavior: "instant" });
  };
  const customer = (job: Intervention) => fieldCustomer(data.clients.find(c => c.id === job.clientId));
  return (
    <div className="mx-auto max-w-[1040px] space-y-4 pb-5 [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-[22px] font-bold tracking-tight sm:text-3xl">{team ? "Équipe" : "Ma journée"}</h1>
        {teamAllowed && <div className="flex rounded-full border border-line bg-surface p-1" role="group" aria-label="Interventions affichées">
          {[false, true].map(all => (
            <button type="button" key={String(all)} aria-pressed={team === all}
              onClick={() => { setWholeTeam(all); setSelected(undefined); }}
              className="focus-ring min-h-10 rounded-full px-3 text-xs font-semibold text-zinc-600 hover:bg-brand-50 aria-pressed:bg-brand-500 aria-pressed:text-on-accent">
              {all ? "Équipe" : "Moi"}
            </button>
          ))}
        </div>}
      </div>
      <div className="flex items-center justify-between gap-1">
        <Button size="icon" variant="secondary" className="size-11 shrink-0" aria-label="Jour précédent" onClick={() => selectDay(shiftDay(day, -1))}><ChevronLeft className="size-5" /></Button>
        <label className="focus-ring relative flex min-h-11 items-center gap-2 rounded-xl px-1 text-sm font-semibold focus-within:ring-2">
          <CalendarDays className="size-4 shrink-0 text-[var(--tone-color)]" />
          <span className="first-letter:uppercase">{dayLabel(day)}{day.slice(0, 4) !== today.slice(0, 4) && " " + day.slice(0, 4)}</span>
          <input type="date" aria-label="Date des interventions" className="absolute inset-0 h-full w-full cursor-pointer opacity-0" value={day}
            onClick={event => { try { event.currentTarget.showPicker?.(); } catch { /* Native mobile input handles the tap. */ } }}
            onChange={event => { if (event.target.value) selectDay(event.target.value); }} />
        </label>
        <Button size="icon" variant="secondary" className="size-11 shrink-0" aria-label="Jour suivant" onClick={() => selectDay(shiftDay(day, 1))}><ChevronRight className="size-5" /></Button>
      </div>
      {day !== today && <Button variant="secondary" className="w-full min-h-11" onClick={() => selectDay(today)}>Revenir à aujourd’hui</Button>}
      {running && <Button className="min-h-12 w-full" onClick={() => open(running)}>En cours · {customer(running)} <ChevronRight className="size-4" /></Button>}
      {!current ? (
        <div id="tournee" className="grid scroll-mt-24 justify-items-center gap-4 rounded-3xl border border-line bg-surface px-5 py-9 text-center">
          <span className="grid size-14 place-items-center rounded-full bg-[var(--tone-soft)] text-[var(--tone-color)]"><Route /></span>
          <h2 className="font-semibold">Aucune intervention ce jour</h2>
          {future && <Button className="min-h-12" onClick={() => open(future)}>Prochaine : {dayLabel(fieldDay(future))} <ChevronRight className="size-4" /></Button>}
          <Link className={buttonVariants({ variant: "secondary" })} href="/planning">Voir le planning</Link>
        </div>
      ) : (
        <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1.5fr)_minmax(280px,1fr)]">
          <FieldVisit key={current.id} job={current} today={day === today} userId={userId} onStart={() => setSelected(current.id)}
            onNext={next ? () => open(next) : undefined} />
          <section id="tournee" aria-label="Tournée" className="scroll-mt-24 rounded-3xl border border-line bg-surface p-4 sm:p-5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-bold">{finished === jobs.length ? "Journée terminée" : "Tournée"}</h2>
              <span className="text-xs font-semibold text-[var(--tone-color)]">{finished} / {jobs.length} terminée{finished > 1 ? "s" : ""}</span>
            </div>
            <div className="mb-3 mt-3 flex gap-1" aria-hidden="true">{jobs.map(job => <span key={job.id} className={cn("h-1 grow rounded-full", job.status === "completed" ? "bg-emerald-600" : job.status === "in_progress" ? "bg-amber-500" : "bg-brand-100")} />)}</div>
            {jobs.map(job => (
              <button key={job.id} type="button" onClick={() => open(job)} aria-current={job.id === current.id ? "step" : undefined}
                className="focus-ring flex min-h-16 w-full items-center gap-3 rounded-2xl p-3 text-left hover:bg-brand-50 aria-current:bg-[var(--tone-soft)]">
                <span className="text-sm font-bold tabular-nums">{formatDate(job.startAt, { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Paris" })}</span>
                <span className="min-w-0 flex-1"><span className="block truncate text-sm font-semibold">{customer(job)}</span>
                  <span className="block truncate text-xs text-zinc-600">{job.title} · {fieldDuration(job.plannedDurationMinutes)}</span>
                  {job.status === "in_progress" && <span className="text-xs font-semibold text-amber-700">En cours</span>}
                </span>
                {job.status === "completed" ? <Check className="size-5 text-emerald-700" aria-label="Terminée" /> : <ChevronRight className="size-4" />}
              </button>
            ))}
          </section>
        </div>
      )}
    </div>
  );
}

function FieldContent() {
  const requested = useSearchParams().get("intervention");
  const { workspace } = useWorkspace();
  const today = useSyncExternalStore(subscribeDay, todayKey, () => "");
  return today && <FieldSchedule key={workspace?.organizationId + ":" + requested} requested={requested} today={today} />;
}

export default function FieldPage() {
  return <Suspense><FieldContent /></Suspense>;
}

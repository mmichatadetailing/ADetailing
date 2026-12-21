import { financialDateKey } from "./periods";
import { filterPlanningForUser } from "./planning";
import type { Client, Intervention } from "./types";

export function fieldSchedule(jobs: Intervention[], userId: string | undefined, team: boolean) {
  return filterPlanningForUser(jobs, { userId, canViewTeam: team })
    .filter(job => job.startAt && Number.isFinite(Date.parse(job.startAt)) &&
      job.status !== "cancelled" && job.status !== "to_schedule")
    .sort((a, b) => Date.parse(a.startAt!) - Date.parse(b.startAt!));
}

export function fieldDay(job: Intervention) {
  return financialDateKey(job.startAt ?? "");
}

export function nextFieldJob(jobs: Intervention[]) {
  return jobs.find(job => job.status === "in_progress") ?? jobs.find(job => job.status !== "completed");
}

export function fieldCustomer(client?: Client) {
  return client?.company || [client?.firstName, client?.lastName].filter(Boolean).join(" ") || "Client non renseigné";
}

export function fieldDuration(minutes: number) {
  if (minutes < 60) return minutes + " min";
  return Math.floor(minutes / 60) + " h" + (minutes % 60 ? " " + String(minutes % 60).padStart(2, "0") : "");
}

export interface FieldTimer {
  elapsed: number;
  started: number | null;
}

export function parseTimer(raw: string | null): FieldTimer | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw);
    if (!Number.isSafeInteger(value.elapsed) || value.elapsed < 0 ||
        !(value.started === null || (Number.isSafeInteger(value.started) && value.started > 0))) return null;
    return { elapsed: value.elapsed, started: value.started };
  } catch { return null; }
}

export function elapsedMs(timer: FieldTimer, now: number) {
  return timer.elapsed + (timer.started === null ? 0 : Math.max(0, now - timer.started));
}

export function toggleTimer(timer: FieldTimer | null, now: number): FieldTimer {
  if (!timer || timer.started === null) return { elapsed: timer?.elapsed ?? 0, started: now };
  return { elapsed: elapsedMs(timer, now), started: null };
}

export function clockText(ms: number) {
  const seconds = Math.floor(ms / 1000);
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(value => value.toString().padStart(2, "0")).join(":");
}

// A worker who was only booked for part of the visit need not have stayed until the end.
export function fieldActuals(job: Intervention, minutes: number, overrides: Record<string, number>) {
  return {
    actualDurationMinutes: minutes,
    productCost: job.productCost,
    travelCost: job.travelCost,
    otherDirectCosts: job.otherDirectCosts,
    workerMinutes: Object.fromEntries(job.workers.map(worker => [
      worker.memberId,
      job.workers.length === 1 ? minutes : overrides[worker.memberId] ?? worker.actualMinutes ??
        (worker.plannedMinutes === job.plannedDurationMinutes ? minutes : Math.min(minutes, worker.plannedMinutes)),
    ])),
  };
}

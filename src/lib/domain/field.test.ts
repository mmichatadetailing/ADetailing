import { describe, expect, it } from "vitest";
import { demoSeed } from "@/lib/demo/seed";
import { clockText, elapsedMs, fieldActuals, fieldDay, fieldSchedule, nextFieldJob, parseTimer, toggleTimer } from "./field";

const job = demoSeed.interventions.find(item => item.workers.length === 2)!;

describe("journée terrain", () => {
  it("affiche les visites affectées et datées, heure de Paris, en priorisant celle en cours", () => {
    const running = { ...job, id: "running", startAt: "2026-07-31T22:30:00Z", status: "in_progress" as const };
    const external = { ...job, id: "team", workers: [] };
    const all = [running, job, external, { ...job, status: "cancelled" as const }, { ...job, startAt: undefined }];
    const mine = fieldSchedule(all, job.workers[0]!.memberId, false);
    expect(mine).toEqual([job, running]);
    expect(nextFieldJob(mine)).toBe(running);
    expect(fieldDay(running)).toBe("2026-08-01");
    expect(fieldSchedule(all, undefined, true)).toEqual([job, external, running]);
    expect(fieldSchedule(all, undefined, false)).toEqual([]);
  });

  it("décompte les pauses et supporte la veille et le rechargement du téléphone", () => {
    const start = toggleTimer(null, 1000);
    const paused = toggleTimer(start, 61000);
    expect(elapsedMs(paused, 100000)).toBe(60000);
    const resumed = toggleTimer(parseTimer(JSON.stringify(paused)), 100000);
    expect(clockText(elapsedMs(resumed, 3702000))).toBe("01:01:02");
    expect(parseTimer("{")).toBeNull();
    expect(parseTimer('{"elapsed":-1,"started":null}')).toBeNull();
  });

  it("préserve les coûts et les horaires individuels corrigés", () => {
    const [full, part] = job.workers;
    const duration = fieldActuals(job, 250, {});
    expect(duration.workerMinutes).toEqual({ [full!.memberId]: 250, [part!.memberId]: 180 });
    expect(fieldActuals(job, 240, { [part!.memberId]: 0 })).toMatchObject({
      productCost: job.productCost, travelCost: job.travelCost, otherDirectCosts: job.otherDirectCosts,
      workerMinutes: { [part!.memberId]: 0 },
    });
  });
});

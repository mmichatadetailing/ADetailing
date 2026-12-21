import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { syncQontoAccount } from "./qonto-sync-client";

const request = vi.fn<typeof fetch>();
const page = { visibilityState: "visible" };
const reply = (busy: boolean, pending: boolean) => Response.json({ busy, pending });
const actions = () => request.mock.calls.map(([, options]) => JSON.parse(String(options?.body)).action);

beforeEach(() => {
  vi.useFakeTimers();
  request.mockReset();
  page.visibilityState = "visible";
  vi.stubGlobal("document", page);
  vi.stubGlobal("fetch", request);
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

it("suit l’import concurrent en lecture seule et ne relance rien après sa réussite", async () => {
  request.mockResolvedValueOnce(reply(true, false)).mockResolvedValueOnce(reply(true, false)).mockResolvedValueOnce(reply(false, false));
  const result = syncQontoAccount("org", new AbortController().signal);
  await vi.advanceTimersByTimeAsync(6_000);
  expect(await result).toBe("done");
  expect(actions()).toEqual(["sync", "sync_status", "sync_status"]);
});
it("reprend les lots incomplets, sans lancer une boucle illimitée", async () => {
  request.mockImplementation(async () => reply(false, true));
  const result = syncQontoAccount("org", new AbortController().signal);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(await result).toBe("pending");
  expect(request).toHaveBeenCalledTimes(6);
});
it("interrompt la reprise en arrière-plan et ne confirme pas une réponse invalide", async () => {
  request.mockResolvedValueOnce(reply(false, true)).mockResolvedValueOnce(Response.json({}));
  const result = syncQontoAccount("org", new AbortController().signal);
  page.visibilityState = "hidden";
  await vi.advanceTimersByTimeAsync(1_500);
  expect(await result).toBe("pending");
  expect(request).toHaveBeenCalledTimes(1);
  await expect(syncQontoAccount("org", new AbortController().signal)).rejects.toThrow("confirmé");
});
it("n’envoie jamais le lot suivant pour un espace quitté", async () => {
  request.mockResolvedValueOnce(reply(false, true));
  const controller = new AbortController();
  const result = syncQontoAccount("org", controller.signal);
  const rejected = expect(result).rejects.toMatchObject({ name: "AbortError" });
  controller.abort();
  await vi.advanceTimersByTimeAsync(1_500);
  await rejected;
  expect(request).toHaveBeenCalledTimes(1);
});

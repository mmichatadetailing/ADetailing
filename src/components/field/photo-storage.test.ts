import { expect, it, vi } from "vitest";
import { visitPhotoStore } from "./photo-storage";

const bucket = vi.hoisted(() => ({ list: vi.fn(), upload: vi.fn(), download: vi.fn() }));
const from = vi.hoisted(() => vi.fn(() => bucket));
vi.mock("@/lib/supabase/client", () => ({ createSupabaseBrowserClient: () => ({ storage: { from } }) }));

it("utilise le dossier privé de la prestation et n’écrase jamais un fichier", async () => {
  const store = visitPhotoStore("entreprise/prestation", false);
  const image = new Blob(["photo"], { type: "image/jpeg" });
  bucket.upload.mockResolvedValueOnce({ error: null });
  await store.save("avant-123.jpg", image);
  expect(from).toHaveBeenCalledWith("intervention-photos");
  expect(bucket.upload).toHaveBeenCalledWith("entreprise/prestation/avant-123.jpg", image, { contentType: "image/jpeg", upsert: false });
  bucket.list.mockResolvedValueOnce({ data: [{ id: "1", name: "avant-123.jpg" }, { id: "2", name: "../autre/image.jpg" }] });
  expect(await store.list()).toEqual(["avant-123.jpg"]);
  expect(bucket.list).toHaveBeenCalledWith("entreprise/prestation", expect.objectContaining({ offset: 0 }));
  bucket.download.mockResolvedValueOnce({ data: image });
  expect(await store.load("avant-123.jpg")).toBe(image);
  expect(bucket.download).toHaveBeenCalledWith("entreprise/prestation/avant-123.jpg");
});

it("signale un envoi refusé au lieu d’annoncer un succès", async () => {
  bucket.upload.mockResolvedValueOnce({ error: new Error("Échec") });
  await expect(visitPhotoStore("org/job", false).save("apres-123.jpg", new Blob())).rejects.toThrow("Échec");
});

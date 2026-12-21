"use client";

import { Camera, ImagePlus, RefreshCw } from "lucide-react";
import Image from "next/image";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { useWorkspace } from "@/components/workspace-provider";
import type { Intervention } from "@/lib/domain/types";
import { preparePhoto, visitPhotoStore, type Phase } from "./photo-storage";

const phases = { avant: "Avant", apres: "Après" };
type Selection = { phase: Phase; name?: string; image?: Blob; preview?: string };

export function VisitPhotos({ job }: { job: Intervention }) {
  const { mode, workspace } = useWorkspace();
  if (mode !== "demo" && (!workspace || workspace.organizationId !== job.organizationId ||
    (!workspace.canManageBusiness && !job.workers.some(w => w.memberId === workspace.userId)))) return null;
  const folder = job.organizationId + "/" + job.id;
  return <Gallery key={folder} folder={folder} demo={mode === "demo"} />;
}

function Gallery({ folder, demo }: { folder: string; demo: boolean }) {
  const store = useMemo(() => visitPhotoStore(folder, demo), [folder, demo]);
  const [names, setNames] = useState<string[]>([]);
  const [reload, setReload] = useState(0);
  const [failed, setFailed] = useState(false);
  const [selection, setSelection] = useState<Selection>();
  const [pending, setPending] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const preview = selection?.preview;
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);
  useEffect(() => {
    let live = true;
    const load = () => {
      store.list().then(files => {
        if (live) {
          setFailed(false);
          setNames(old => [...new Set([...files, ...old])].sort());
        }
      }).catch(() => { if (live) setFailed(true); });
    };
    load();
    window.addEventListener("focus", load);
    return () => { live = false; window.removeEventListener("focus", load); };
  }, [store, reload]);

  async function pick(file?: File) {
    if (!file || !selection) return;
    setPending(true);
    try {
      const image = await preparePhoto(file);
      setSelection({ ...selection, name: selection.phase + "-" + Date.now() + "-" + crypto.randomUUID() + ".jpg", image, preview: URL.createObjectURL(image) });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Photo illisible.");
    } finally { setPending(false); }
  }

  async function upload() {
    if (!selection?.name || !selection.image || pending) return;
    const { name, image } = selection;
    setPending(true);
    try {
      await store.save(name, image);
      setNames(old => [...new Set([...old, name])].sort());
      setSelection(undefined);
      toast.success(demo ? "Photo enregistrée sur ce navigateur" : "Photo enregistrée");
    } catch { toast.error("Envoi non confirmé. Vérifiez le réseau et réessayez."); }
    finally { setPending(false); }
  }

  async function open(phase: Phase, name: string) {
    setPending(true);
    try { setSelection({ phase, preview: URL.createObjectURL(await store.load(name)) }); }
    catch { toast.error("Impossible d’ouvrir cette photo."); }
    finally { setPending(false); }
  }

  return (
    <section className="space-y-3 rounded-3xl border border-line bg-surface p-4 sm:p-5">
      <h3 className="flex items-center gap-2 text-sm font-bold"><Camera className="size-4 text-sky-700" /> Photos de la prestation</h3>
      {failed && <Button variant="secondary" onClick={() => setReload(value => value + 1)}>
        <RefreshCw className="size-4" /> Photos indisponibles · Réessayer
      </Button>}
      <div className="grid grid-cols-2 gap-3">
        {(["avant", "apres"] as const).map(phase => (
          <div className="grid content-start gap-2" key={phase}>
            <Button className="min-h-12" variant="secondary" disabled={pending} onClick={() => setSelection({ phase })}>
              <ImagePlus className="size-4" /> {phases[phase]}
            </Button>
            {names.filter(name => name.startsWith(phase + "-")).map((name, i) => (
              <Button variant="ghost" key={name} disabled={pending} onClick={() => open(phase, name)}>
                {phases[phase]} · Photo {i + 1}
              </Button>
            ))}
          </div>
        ))}
      </div>
      {selection && <Modal open onClose={() => !pending && setSelection(undefined)} title={"Photo · " + phases[selection.phase]}>
        <div className="grid gap-3">
          {preview ? <>
            <Image src={preview} alt={"Photo " + phases[selection.phase]} unoptimized width={800} height={600}
              className="max-h-[50dvh] w-full rounded-2xl object-contain" />
            {selection.name && <Button className="min-h-12" disabled={pending} onClick={upload}>{pending ? "Envoi…" : "Enregistrer la photo"}</Button>}
          </> : <>
            <input ref={camera} aria-label="Appareil photo" type="file" accept="image/*" capture="environment" hidden onChange={event => { void pick(event.target.files?.[0]); event.target.value = ""; }} />
            <input ref={fileInput} aria-label="Galerie" type="file" accept="image/*" hidden onChange={event => { void pick(event.target.files?.[0]); event.target.value = ""; }} />
            <Button className="min-h-12" disabled={pending} onClick={() => camera.current?.click()}><Camera className="size-5" /> Prendre une photo</Button>
            <Button className="min-h-12" disabled={pending} variant="secondary" onClick={() => fileInput.current?.click()}><ImagePlus className="size-5" /> Choisir dans la galerie</Button>
          </>}
        </div>
      </Modal>}
    </section>
  );
}

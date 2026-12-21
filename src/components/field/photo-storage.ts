import { createSupabaseBrowserClient } from "@/lib/supabase/client";

export type Phase = "avant" | "apres";
const namePattern = /^(avant|apres)-[\da-f-]+\.jpg$/;

// Store only the resized pixels, not original file names or EXIF location data.
export async function preparePhoto(file: File) {
  if (!file.type.startsWith("image/") || file.type === "image/svg+xml" || file.size > 30 * 1024 * 1024) {
    throw new Error("Choisissez une photo de moins de 30 Mo.");
  }
  const image = new Image();
  image.src = URL.createObjectURL(file);
  try {
    await image.decode();
    const scale = Math.min(1, 1800 / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error();
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error()), "image/jpeg", 0.84);
    });
  } catch {
    throw new Error("Photo illisible. Essayez une image JPEG ou PNG.");
  } finally {
    URL.revokeObjectURL(image.src);
  }
}

export function visitPhotoStore(folder: string, demo: boolean) {
  // A separate browser-only demo store. No production photo is cached here.
  const sandbox = () => caches.open("adetailing-demo-photos");
  const prefix = "/demo-photos/" + folder + "/";
  const privateBucket = () => createSupabaseBrowserClient().storage.from("intervention-photos");
  return {
    async list() {
      if (demo) {
        const keys = await (await sandbox()).keys();
        return keys.map(item => new URL(item.url).pathname).filter(path => path.startsWith(prefix))
          .map(path => path.slice(prefix.length)).filter(name => namePattern.test(name));
      }
      const names: string[] = [];
      for (let offset = 0; ; offset += 100) {
        const { data, error } = await privateBucket().list(folder, { limit: 100, offset, sortBy: { column: "name", order: "asc" } });
        if (error) throw error;
        names.push(...data.filter(file => file.id && namePattern.test(file.name)).map(file => file.name));
        if (data.length < 100) return names;
      }
    },
    async save(name: string, image: Blob) {
      if (demo) return (await sandbox()).put(prefix + name, new Response(image));
      const { error } = await privateBucket().upload(folder + "/" + name, image, { contentType: "image/jpeg", upsert: false });
      if (error) throw error;
    },
    async load(name: string) {
      if (demo) {
        const response = await (await sandbox()).match(prefix + name);
        if (!response) throw new Error();
        return response.blob();
      }
      const { data, error } = await privateBucket().download(folder + "/" + name);
      if (error || data.type !== "image/jpeg") throw new Error("Photo indisponible");
      return data;
    },
  };
}

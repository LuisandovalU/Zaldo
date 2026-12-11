/**
 * La foto de perfil de cada persona de Zaldo, para su panel.
 *
 * Sale de dos lados: la que el puente lee de su WhatsApp (con la función
 * oficial de Baileys, y solo si su privacidad deja verla), o la que la persona
 * sube en su panel, que siempre gana. Solo es la foto de quien usa Zaldo:
 * de sus clientes no se trae ninguna, porque nunca aceptaron salir en el
 * panel de otro.
 *
 * Las fotos viven en archivos aparte del libro (data/zaldo-fotos), con un
 * nombre que no deja ver el número. "Borra mis datos" también borra la foto.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Store } from "../store.js";

export type PhotoType = "image/jpeg" | "image/png" | "image/webp";
export const MAX_PHOTO_BYTES = 400_000;

export interface PhotoStore {
  read(owner: string): { bytes: Buffer; type: PhotoType } | null;
  write(owner: string, bytes: Buffer, type: PhotoType): void;
  remove(owner: string): void;
  /** Borra las fotos de quien ya no tiene foto en su perfil (por ejemplo, tras "borra mis datos"). */
  sweep(keep: string[]): void;
}

/** Qué imagen es, por sus primeros bytes. null: no es una imagen que aceptemos. */
export function imageType(bytes: Buffer): PhotoType | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (bytes.length >= 12 && bytes.subarray(0, 4).toString("latin1") === "RIFF" && bytes.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  return null;
}

const EXT: Record<PhotoType, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };

function fileKey(owner: string): string {
  return createHash("sha256").update(`zaldo-foto|${owner}`).digest("hex").slice(0, 32);
}

export function filePhotos(dir: string): PhotoStore {
  const find = (owner: string): { file: string; type: PhotoType } | null => {
    const key = fileKey(owner);
    for (const [type, ext] of Object.entries(EXT) as [PhotoType, string][]) {
      const file = join(dir, `${key}.${ext}`);
      if (existsSync(file)) return { file, type };
    }
    return null;
  };
  return {
    read(owner) {
      const found = find(owner);
      if (!found) return null;
      try {
        return { bytes: readFileSync(found.file), type: found.type };
      } catch {
        return null;
      }
    },
    write(owner, bytes, type) {
      mkdirSync(dir, { recursive: true });
      const old = find(owner);
      if (old) rmSync(old.file, { force: true });
      writeFileSync(join(dir, `${fileKey(owner)}.${EXT[type]}`), bytes);
    },
    remove(owner) {
      const old = find(owner);
      if (old) rmSync(old.file, { force: true });
    },
    sweep(keep) {
      if (!existsSync(dir)) return;
      const wanted = new Set(keep.map(fileKey));
      for (const name of readdirSync(dir)) {
        const key = name.split(".")[0] ?? "";
        if (!wanted.has(key)) rmSync(join(dir, name), { force: true });
      }
    },
  };
}

export function memoryPhotos(): PhotoStore {
  const files = new Map<string, { bytes: Buffer; type: PhotoType }>();
  return {
    read: (owner) => files.get(owner) ?? null,
    write: (owner, bytes, type) => void files.set(owner, { bytes, type }),
    remove: (owner) => void files.delete(owner),
    sweep: (keep) => {
      for (const owner of [...files.keys()]) if (!keep.includes(owner)) files.delete(owner);
    },
  };
}

function shaOf(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex").slice(0, 16);
}

/** Valida y guarda una foto. Devuelve el error para la persona, o null si quedó. */
export function savePhoto(store: Store, photos: PhotoStore, owner: string, bytes: Buffer, source: "whatsapp" | "propia", now: number): string | null {
  if (bytes.length > MAX_PHOTO_BYTES) return "La foto pesa demasiado.";
  const type = imageType(bytes);
  if (!type) return "Eso no es una foto JPG, PNG o WebP.";
  const profile = store.getProfile(owner);
  const sha = shaOf(bytes);
  if (profile.photo?.sha === sha && profile.photo.source === source && photos.read(owner)) return null;
  photos.write(owner, bytes, type);
  store.setProfile({ ...profile, photo: { source, at: now, sha } });
  return null;
}

export function dropPhoto(store: Store, photos: PhotoStore, owner: string): void {
  photos.remove(owner);
  const profile = store.getProfile(owner);
  if (profile.photo) {
    const { photo: _gone, ...rest } = profile;
    store.setProfile(rest);
  }
}

/**
 * Lo que manda el puente tras leer la foto de WhatsApp de quien le escribió.
 * image null: no tiene foto o su privacidad no la deja ver. Una foto subida
 * en el panel no se toca.
 */
export function applyBridgePhoto(store: Store, photos: PhotoStore, owner: string, image: string | null, now: number): void {
  const current = store.getProfile(owner).photo;
  if (current?.source === "propia") return;
  if (!image) {
    if (current) dropPhoto(store, photos, owner);
    return;
  }
  const bytes = Buffer.from(image, "base64");
  const error = savePhoto(store, photos, owner, bytes, "whatsapp", now);
  if (error) console.error("zaldo foto", error);
}

/** Quién tiene foto en su perfil: las demás se borran del disco. */
export function photoOwners(store: Store): string[] {
  return store.listProfiles().filter((profile) => !!profile.photo).map((profile) => profile.owner);
}

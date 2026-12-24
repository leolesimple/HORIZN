import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';

const MAX_COPIES = 100;

/** Écrit dans un seul dossier, sous un nom assaini, sans jamais remplacer un fichier existant. */
export function createDocumentSaver(directory: string | undefined) {
  const root = resolve((directory || '~/Downloads').replace(/^~(?=$|\/)/, homedir()));

  return async function saveDocument(fileName: string, data: Uint8Array): Promise<string> {
    const safe = basename(fileName).replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^\.+/, '') || 'document';
    const dot = safe.lastIndexOf('.');
    const [stem, extension] = dot > 0 ? [safe.slice(0, dot), safe.slice(dot)] : [safe, ''];
    await mkdir(root, { recursive: true });
    for (let copy = 1; copy <= MAX_COPIES; copy++) {
      const path = join(root, `${stem}${copy > 1 ? `-${copy}` : ''}${extension}`);
      try {
        await writeFile(path, data, { flag: 'wx' });
        return path;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      }
    }
    throw new Error(`Trop de fichiers nommés ${safe} dans ${root}`);
  };
}

import { createHash, randomUUID } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { load, JSON_SCHEMA } from 'js-yaml';
import SwaggerParser from '@apidevtools/swagger-parser';

export const revision = text => '"' + createHash('sha256').update(text).digest('hex') + '"';

export class SaveError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export async function saveContract(file, text, expected) {
  if (Buffer.byteLength(text) > 1024 * 1024) throw new SaveError(413, 'Maximum size is 1 MiB');
  try {
    const document = load(text, { schema: JSON_SCHEMA });
    if (!document?.openapi) throw Error();
    for (const example of Object.values(document.components?.examples ?? {})) {
      if (Object.hasOwn(example, "value") && Object.hasOwn(example, "externalValue")) {
        throw Error("Example value and externalValue are mutually exclusive");
      }
    }
    await SwaggerParser.validate(document, { resolve: { external: false } });
  } catch {
    throw new SaveError(422, 'Invalid OpenAPI document');
  }

  // GUI and stdio servers run in separate processes. Serialize compare-and-replace.
  const lock = file + '.lock';
  const temp = file + '.' + randomUUID();
  try {
    await writeFile(lock, String(process.pid), { flag: 'wx' });
  } catch (error) {
    if (error.code === 'EEXIST') throw new SaveError(409, 'Save in progress. Retry later.');
    throw error;
  }
  try {
    if (revision(await readFile(file, 'utf8')) !== expected) {
      throw new SaveError(412, 'Revision conflict. Read the file again and reconcile edits.');
    }
    await writeFile(temp, text, { flag: 'wx' });
    await rename(temp, file);
    return revision(text);
  } finally {
    await Promise.all([rm(temp, { force: true }), rm(lock, { force: true })]);
  }
}

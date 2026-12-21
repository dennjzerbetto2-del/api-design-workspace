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

// Security requirements reference schemes by name rather than by $ref.
function checkSecurityRequirements(api) {
  const schemes = api.components?.securitySchemes ?? {};
  const visited = new WeakSet();
  function check(requirements = []) {
    for (const requirement of requirements) {
      for (const name of Object.keys(requirement)) {
        if (!Object.hasOwn(schemes, name)) {
          throw new SaveError(422, 'Unknown security scheme in security requirements: ' + name);
        }
      }
    }
  }
  function paths(items = {}) {
    for (const [name, item] of Object.entries(items)) {
      if (name.startsWith('x-') || !item || visited.has(item)) continue;
      visited.add(item);
      for (const method of ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace']) {
        const operation = item[method];
        if (!operation) continue;
        check(operation.security);
        for (const callback of Object.values(operation.callbacks ?? {})) paths(callback);
      }
    }
  }
  check(api.security);
  paths(api.paths);
  paths(api.webhooks);
  paths(api.components?.pathItems);
  for (const callback of Object.values(api.components?.callbacks ?? {})) paths(callback);
}

export async function validateContract(text) {
  if (Buffer.byteLength(text) > 1024 * 1024) throw new SaveError(413, 'Maximum size is 1 MiB');
  try {
    const document = load(text, { schema: JSON_SCHEMA });
    if (!document?.openapi) throw Error();
    for (const example of Object.values(document.components?.examples ?? {})) {
      if (Object.hasOwn(example, "value") && Object.hasOwn(example, "externalValue")) {
        throw Error("Example value and externalValue are mutually exclusive");
      }
    }
    for (const link of Object.values(document.components?.links ?? {})) {
      if (Object.hasOwn(link, '$ref')) continue;
      if (Object.hasOwn(link, 'operationId') === Object.hasOwn(link, 'operationRef')) {
        throw Error('A link requires exactly one operation target');
      }
    }
    const api = await SwaggerParser.validate(document, { resolve: { external: false } });
    checkSecurityRequirements(api);
  } catch (error) {
    if (error instanceof SaveError) throw error;
    throw new SaveError(422, 'Invalid OpenAPI document');
  }

}

export async function saveContract(file, text, expected) {
  await validateContract(text);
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

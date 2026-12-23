import { AsyncLocalStorage } from 'node:async_hooks';
import { isDeepStrictEqual } from 'node:util';
import { load, JSON_SCHEMA } from 'js-yaml';
import { SaveError } from './contract.js';

export const toolContext = new AsyncLocalStorage();

export function auditSchema(postgres = false) {
  return `
    CREATE TABLE IF NOT EXISTS audit_events (
      id ${postgres ? 'BIGSERIAL' : 'INTEGER'} PRIMARY KEY,
      occurred TEXT NOT NULL, actor TEXT NOT NULL, actor_name TEXT, channel TEXT NOT NULL,
      action TEXT NOT NULL, space TEXT, destination TEXT, api_id TEXT, path TEXT, revision TEXT, details TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS audit_actor ON audit_events(actor,id);
    CREATE INDEX IF NOT EXISTS audit_actor_name ON audit_events(actor_name,id);
    CREATE INDEX IF NOT EXISTS audit_destination ON audit_events(destination,id);
    CREATE INDEX IF NOT EXISTS audit_space ON audit_events(space,id);
    CREATE INDEX IF NOT EXISTS audit_api ON audit_events(api_id,id);
    ${postgres ? `
      CREATE OR REPLACE FUNCTION immutable_audit() RETURNS trigger LANGUAGE plpgsql AS
        $$ BEGIN RAISE EXCEPTION 'Immutable audit'; END $$;
      CREATE OR REPLACE TRIGGER immutable_audit BEFORE UPDATE OR DELETE OR TRUNCATE ON audit_events
        FOR EACH STATEMENT EXECUTE FUNCTION immutable_audit();
    ` : `
      CREATE TRIGGER IF NOT EXISTS audit_update BEFORE UPDATE ON audit_events
        BEGIN SELECT RAISE(ABORT, 'Immutable audit'); END;
      CREATE TRIGGER IF NOT EXISTS audit_delete BEFORE DELETE ON audit_events
        BEGIN SELECT RAISE(ABORT, 'Immutable audit'); END;
    `}
  `;
}

// Keep only structural names. Never persist request bodies or YAML values.
export function changedSections(before, after) {
  if (before === after) return [];
  const parse = yaml => load(yaml, { schema: JSON_SCHEMA });
  const a = parse(before), b = parse(after);
  const changes = [];
  const keys = (x,y) => new Set([...Object.keys(x ?? {}), ...Object.keys(y ?? {})]);
  function add(x,y,label) {
    if (changes.length <= 50 && !isDeepStrictEqual(x,y))
      changes.push((x === undefined ? '+ ' : y === undefined ? '- ' : '~ ') + label.slice(0,200));
  }
  for (const section of ['openapi','info','servers','tags','security','externalDocs','jsonSchemaDialect'])
    add(a[section], b[section], section);
  for (const section of ['paths','webhooks']) {
    for (const path of keys(a[section], b[section])) {
      const x = a[section]?.[path], y = b[section]?.[path];
      for (const field of keys(x,y)) add(x?.[field], y?.[field], section + ' ' + path + ' · ' + field);
    }
  }
  for (const kind of keys(a.components,b.components)) {
    const x = a.components?.[kind], y = b.components?.[kind];
    for (const key of keys(x,y)) add(x?.[key], y?.[key], 'components/' + kind + '/' + key);
  }
  if (changes.length > 50) changes[50] = '…';
  return changes.length ? changes : ['Altre modifiche YAML'];
}

// Build the insert after the mutation, using the same transaction and stable draft ID.
export function auditInsert(event, result, postgres = false) {
  if (!event || result === undefined || result?.changes === 0 || result?.rowCount === 0) return;
  const { actor, channel, action, space, destination, path, details = {} } = event;
  const extra = { ...details };
  if (event.identity) {
    extra.subject = result.subject;
    extra.name = result.name;
    extra.enabled = !!result.enabled;
  }
  if (result?.version) extra.version = result.version;
  const params = [new Date().toISOString(), actor, actor, channel, action, space ?? null, destination ?? null];
  const base = `INSERT INTO audit_events(occurred,actor,actor_name,channel,action,space,destination,api_id,path,revision,details)
    SELECT ?,?,(SELECT name FROM identities WHERE subject=?),?,?,?, ?,`;
  if (event.readId) {
    return [[base + '?,?,?,?', [...params, event.readId, path, event.readTag, JSON.stringify(extra)]]];
  }
  const queries = [];
  if (!path) queries.push([base + 'NULL,NULL,NULL,?', [...params, JSON.stringify(extra)]]);
  if (path || action === 'rename_namespace') {
    const id = postgres ? 'id' : 'name';
    const where = path ? 'path=?' : "substr(path,1,length(?)+1)=? || '/'";
    const filter = path ? [path] : [destination,destination];
    const versioned = ['read_docs','read_version'].includes(action);
    const tag = versioned ? '(SELECT r.tag FROM releases r WHERE r.' + id + '=drafts.' + id + ' AND r.version=?)' : 'tag';
    queries.push([base + id + ',path,' + tag + ',? FROM drafts WHERE ' + where,
      [...params, ...(versioned ? [extra.version] : []), JSON.stringify(extra), ...filter]]);
  }
  return queries;
}

export async function auditPage(store, filters = {}) {
  const { actor, namespace, apiFile, apiId, before, limit = 50 } = filters;
  const params = [], where = [];
  const invalid = () => { throw new SaveError(400, 'Filtro audit non valido'); };
  for (const value of [actor,namespace,apiFile,apiId])
    if (value !== undefined && (typeof value !== 'string' || value.length > 1024 || value.includes('\0'))) invalid();
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) invalid();
  if (before !== undefined) {
    if (!Number.isSafeInteger(before) || before < 1) invalid();
    where.push('id < ?');
    params.push(before);
  }
  if (actor) {
    where.push('(actor=? OR actor_name=?)');
    params.push(actor,actor);
  }
  if (namespace !== undefined) {
    where.push('(space=? OR destination=?)');
    params.push(namespace,namespace);
  }
  if (apiFile || apiId) {
    if (apiFile && apiId) invalid();
    where.push('api_id=?');
    params.push(apiId || (await store.read(apiFile)).id);
  }
  const rows = await store.identityRows(`SELECT * FROM audit_events
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT ?`, [...params,limit + 1]);
  const events = rows.slice(0,limit).map(row => ({
    id: Number(row.id), occurred: row.occurred, actor: row.actor, actorName: row.actor_name,
    channel: row.channel, action: row.action, namespace: row.space, destination: row.destination,
    apiId: row.api_id, apiFile: row.path, revision: row.revision?.slice(1,-1) ?? null, details: JSON.parse(row.details)
  }));
  return { events, next: rows.length > limit ? events.at(-1).id : null };
}

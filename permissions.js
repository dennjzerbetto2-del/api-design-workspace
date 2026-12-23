import { listRevisions, readRevision, compareRevisions } from './revisions.js';
import { toolContext, auditPage } from './audit.js';
import { identityAction, managed, active } from './identities.js';
import { SaveError } from './contract.js';

export const roles = ['viewer', 'editor', 'publisher', 'admin'];
export const schema = `
  CREATE TABLE IF NOT EXISTS identities (
    subject TEXT PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1, generation TEXT NOT NULL, verifier TEXT NOT NULL UNIQUE,
    UNIQUE(kind, name)
  );
  CREATE TABLE IF NOT EXISTS namespace_roles (
    space TEXT NOT NULL, principal TEXT NOT NULL, role TEXT NOT NULL,
    PRIMARY KEY(space, principal)
  );
  CREATE TABLE IF NOT EXISTS permission_state (id INTEGER PRIMARY KEY, stamp TEXT NOT NULL);
`;
const denied = () => { throw new SaveError(403, 'Accesso negato al namespace'); };
const group = path => path.includes('/') ? path.split('/')[0] : '';

export function administrators(env) {
  if (env.RBAC_ADMINS === undefined) return [];
  const names = JSON.parse(env.RBAC_ADMINS);
  if (!Array.isArray(names) || !names.length || !names.every(name => typeof name === 'string' && name.trim()))
    throw Error('RBAC_ADMINS richiede un elenco JSON di identità');
  return names;
}

export function checkStamp(expected, actual) {
  if (expected !== undefined && expected !== (actual ?? null))
    throw new SaveError(409, 'Permessi modificati. Riprovare.');
}

// A single operation uses one version of the grants. Writes check it again
// inside the catalog transaction. Reads discard results if the policy changed.
export function scoped(store, principal, admins, generation, channel = 'GUI') {
  function track(db, action, fields) {
    db.auditEvent = { actor: principal || 'anonymous', channel, action: toolContext.getStore() ?? action, ...fields };
  }
  async function recordRead(db, path, action, version, draft) {
    track(db, action, { path, space: group(path), readId: draft?.id, readTag: draft?.tag, details: version ? { version: Number(version) } : {} });
    await db.recordRead();
  }
  async function policy() {
    const { stamp, grants } = await store.permissions(principal, admins.length > 0);
    if (managed(principal) && (!stamp || !await active(store, principal, generation))) denied();
    const global = !stamp || (!!principal && admins.includes(principal));
    const assigned = new Map(grants.map(row => [row.space, row.role]));
    const role = space => global ? 'admin' : assigned.get(space);
    const can = (space, minimum = 'viewer') => roles.indexOf(role(space)) >= roles.indexOf(minimum);
    const requireRole = (space, minimum) => { if (!can(space, minimum)) denied(); };
    const db = Object.create(store);
    db.permissionStamp = stamp;
    return { stamp, db, global, can, role, requireRole };
  }

  async function run(operation, checkAfter = true) {
    const access = await policy();
    const result = await operation(access);
    if (checkAfter) await store.verifyPermissions(access.stamp);
    return result;
  }

  async function repository() {
    return run(async ({ db, stamp, global, can, role }) => {
      const entries = (await db.entries()).filter(row => can(group(row.path)));
      const namespaces = (await db.namespaces()).filter(row => can(row.name));
      const spaces = ['', ...namespaces.map(row => row.name)].filter(name => can(name));
      return { entries, namespaces, access: { enabled: !!stamp, principal, global,
        roles: Object.fromEntries(spaces.map(name => [name, role(name)])) } };
    });
  }

  function file(method, minimum) {
    return (path, ...args) => run(async ({ db, requireRole }) => {
      const space = group(path);
      requireRole(space, minimum);
      if (method === 'create') {
        track(db, args[1] === 'import' ? 'import_api' : 'create_api', { path, space });
      } else if (method === 'save') {
        track(db, 'save_openapi', { path, space });
      } else if (method === 'publish') {
        track(db, 'publish_api', { path, space });
      }
      const result = await db[method](path, ...args);
      const tool = toolContext.getStore();
      if (method === 'read') {
        const requested = args[0]?.request && args[0].etag !== result.tag;
        if (requested || ['read_openapi','get_entry','list_entries','list_operations','validate_openapi'].includes(tool))
          await recordRead(db, path, 'read_openapi', null, result);
      }
      if (method === 'release' && tool === 'read_version') await recordRead(db, path, 'read_version', args[0]);
      return result;
    }, minimum === 'viewer');
  }
  return {
    repository,
    audit(filters) {
      return run(({ global }) => {
        if (!global) denied();
        return auditPage(store, filters);
      });
    },
    async entries() { return (await repository()).entries; },
    async namespaces() { return (await repository()).namespaces; },
    async list() { return (await repository()).entries.map(row => row.path); },
    async defaultPath() {
      const path = await store.defaultPath();
      (await policy()).requireRole(group(path));
      return path;
    },
    read: file('read', 'viewer'), history: file('history', 'viewer'), release: file('release', 'viewer'),
    create: file('create', 'editor'), save: file('save', 'editor'), publish: file('publish', 'publisher'),
    revisions(path, before, limit) {
      return run(async ({ db, requireRole }) => {
        requireRole(group(path));
        return listRevisions(db, await db.read(path), before, limit);
      });
    },
    revision(path, number) {
      return run(async ({ db, requireRole }) => {
        const space = group(path);
        requireRole(space);
        const draft = await db.read(path);
        const row = await readRevision(db, draft, number);
        track(db, 'read_revision', { path, space, readId: draft.id, readTag: '"' + row.revision + '"', details: { number } });
        await db.recordRead();
        return row;
      });
    },
    compare(path, from, to) {
      return run(async ({ db, requireRole }) => {
        const space = group(path);
        requireRole(space);
        const draft = await db.read(path);
        const left = await readRevision(db, draft, from);
        const right = await readRevision(db, draft, to);
        const result = compareRevisions(left, right);
        track(db, 'compare_revisions', { path, space, readId: draft.id, readTag: '"' + right.revision + '"', details: { fromRevision: from, toRevision: to } });
        await db.recordRead();
        return result;
      });
    },
    restore(path, number, expected) {
      return run(async ({ db, requireRole }) => {
        const space = group(path);
        requireRole(space, 'editor');
        const draft = await db.read(path);
        if (draft.tag !== expected) throw new SaveError(412, 'Bozza modificata. Ricarica prima di ripristinare.');
        const row = await readRevision(db, draft, number);
        if (row.yaml === draft.yaml) throw new SaveError(409, 'Il contenuto è già quello della bozza.');
        track(db, 'restore_revision', { path, space, details: { restoredFrom: number } });
        const tag = await db.save(path, row.yaml, expected);
        return { apiFile: path, restoredFrom: number, revision: tag.slice(1,-1) };
      }, false);
    },
    published(id, version, docs = false) {
      return run(async ({ db, requireRole }) => {
        const path = await db.publicationPath(id);
        if (!path) throw new SaveError(404, 'Versione non trovata');
        requireRole(group(path));
        const yaml = await db.published(id, version);
        await recordRead(db, path, docs ? 'read_docs' : 'read_version', version);
        return yaml;
      });
    },
    async manage(action, args) {
      const { global, db, requireRole } = await policy();
      if (action === 'move_api') {
        if (typeof args.apiFile !== 'string') denied();
        requireRole(group(args.apiFile), 'admin');
        requireRole(args.destination, 'admin');
      } else if (action === 'update_namespace') requireRole(args.name, 'admin');
      else if (!global) denied();
      if (action === 'move_api') {
        const path = (args.destination ? args.destination + '/' : '') + args.apiFile.split('/').at(-1);
        track(db, action, { space: group(args.apiFile), destination: args.destination, path, details: { from: args.apiFile } });
      } else track(db, action, { space: args.name, destination: action === 'rename_namespace' ? args.newName : null });
      return db.manage(action, args);
    },
    async directory(action, args = {}) {
      const { stamp, global, db } = await policy();
      if (!stamp || !global) denied();
      track(db, action, { identity: true });
      return identityAction(db, action, args);
    },
    async permissions(action, { space, subject, role }) {
      const { stamp, db, requireRole } = await policy();
      if (!stamp) throw new SaveError(403, 'Configurare RBAC_ADMINS');
      if (typeof space !== 'string' || (space && !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(space))) denied();
      requireRole(space, 'admin');
      if (action === 'list') {
        const grants = await db.assignments(space);
        await store.verifyPermissions(stamp);
        return { grants };
      }
      if (!['set','revoke'].includes(action) || typeof subject !== 'string' || !subject.trim() ||
          subject.length > 512 || subject.includes('\0') || (action === 'set' && !roles.includes(role)))
        throw new SaveError(400, 'Identità o ruolo non valido');
      if (admins.includes(subject)) throw new SaveError(409, 'Amministratore globale configurato esternamente');
      if (action === 'set' && managed(subject) && !(await db.identityRows('SELECT 1 FROM identities WHERE subject=?', [subject])).length)
        throw new SaveError(404, 'Identità non trovata');
      const previousRole = (await db.assignments(space)).find(row => row.subject === subject)?.role;
      track(db, action + '_namespace_roles', { space, details: { subject, previousRole, role: action === 'set' ? role : null } });
      await db.assign(space, subject, action === 'set' ? role : null);
      return { space, subject, role: action === 'set' ? role : null };
    }
  };
}

import { revisionSchema, snapshot } from './revisions.js';
import { auditSchema, auditInsert, changedSections } from './audit.js';
import { schema, checkStamp, administrators } from './permissions.js';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { revision, validateContract, SaveError } from './contract.js';

export const filename = /^(?:[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}\/)?[a-zA-Z0-9][a-zA-Z0-9_.-]{0,119}\.ya?ml$/;
export const namespacePattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
export const defaultApi = 'openapi.yaml';

export class Catalog {
  constructor(location = import.meta.dirname + '/workspace.sqlite') {
    this.db = new DatabaseSync(location);
    this.db.exec(`
      PRAGMA busy_timeout = 5000;
      ${schema}
      ${auditSchema()}
      CREATE TABLE IF NOT EXISTS drafts (
        name TEXT PRIMARY KEY, yaml TEXT NOT NULL, tag TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS releases (
        name TEXT REFERENCES drafts(name), version INTEGER NOT NULL,
        yaml TEXT NOT NULL, tag TEXT NOT NULL, created TEXT DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY(name, version), UNIQUE(name, tag)
      );
      CREATE TRIGGER IF NOT EXISTS immutable_update BEFORE UPDATE ON releases
        BEGIN SELECT RAISE(ABORT, 'Immutable release'); END;
      CREATE TRIGGER IF NOT EXISTS immutable_delete BEFORE DELETE ON releases
        BEGIN SELECT RAISE(ABORT, 'Immutable release'); END;
    `);
    this.transaction(() => {
      // Keep drafts.name as the immutable release key, including for legacy URLs.
      this.db.exec("CREATE TABLE IF NOT EXISTS namespaces (name TEXT PRIMARY KEY, description TEXT NOT NULL DEFAULT '')");
      if (!this.db.prepare('PRAGMA table_info(drafts)').all().some(column => column.name === 'path')) {
        this.db.exec(`ALTER TABLE drafts ADD COLUMN path TEXT;
          UPDATE drafts SET path=name;
          CREATE UNIQUE INDEX draft_path ON drafts(path);
          INSERT OR IGNORE INTO namespaces(name)
            SELECT substr(path,1,instr(path,'/')-1) FROM drafts WHERE instr(path,'/')>0`);
      }
      this.db.exec(revisionSchema());
      if (!this.db.prepare('SELECT 1 FROM drafts WHERE name=?').get(defaultApi)) {
        this.insert(defaultApi, readFileSync(new URL('./openapi.yaml', import.meta.url), 'utf8'));
      }
    });
  }

  transaction(run) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.verifyPermissions();
      const result = run();
      for (const [sql, params] of auditInsert(this.auditEvent, result) ?? [])
        this.db.prepare(sql).run(...params);
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  permissions(principal, activate) {
    if (activate && !this.db.prepare('SELECT 1 FROM permission_state').get()) this.db.prepare('INSERT OR IGNORE INTO permission_state VALUES (1,?)').run(crypto.randomUUID());
    const stamp = this.db.prepare('SELECT stamp FROM permission_state').get()?.stamp ?? null;
    const grants = principal && stamp ? this.db.prepare('SELECT space,role FROM namespace_roles WHERE principal=?').all(principal) : [];
    return { stamp, grants };
  }

  verifyPermissions(expected = this.permissionStamp) {
    if (expected !== undefined) checkStamp(expected, this.db.prepare('SELECT stamp FROM permission_state').get()?.stamp);
  }

  publicationPath(id) {
    return this.db.prepare('SELECT path FROM drafts WHERE name=?').get(id)?.path;
  }

  recordRead() {
    this.transaction(() => true);
  }

  identityRows(sql, params) {
    return this.db.prepare(sql).all(...params);
  }

  changeIdentity(sql, params, remove) {
    return this.transaction(() => {
      let row;
      try { row = this.db.prepare(sql).get(...params); }
      catch (error) {
        if (error.errcode === 2067) throw new SaveError(409, 'Nome già in uso');
        throw error;
      }
      if (remove && row) this.db.prepare('DELETE FROM namespace_roles WHERE principal=?').run(row.subject);
      if (row) this.bumpPermissions();
      return row;
    });
  }

  assignments(space) {
    return this.db.prepare('SELECT principal AS subject,role FROM namespace_roles WHERE space=? ORDER BY principal').all(space);
  }

  assign(space, principal, role) {
    this.transaction(() => {
      if (space && !this.db.prepare('SELECT 1 FROM namespaces WHERE name=?').get(space))
        throw new SaveError(404, 'Namespace inesistente');
      if (role) this.db.prepare('INSERT OR REPLACE INTO namespace_roles VALUES (?,?,?)').run(space, principal, role);
      else this.db.prepare('DELETE FROM namespace_roles WHERE space=? AND principal=?').run(space, principal);
      this.bumpPermissions();
      return true;
    });
  }

  bumpPermissions() {
    this.db.prepare('UPDATE permission_state SET stamp=?').run(crypto.randomUUID());
  }

  defaultPath() {
    return this.db.prepare('SELECT path FROM drafts WHERE path=? OR name=? ORDER BY path=? DESC LIMIT 1')
      .get(defaultApi, defaultApi, defaultApi).path;
  }

  entries() {
    return this.db.prepare('SELECT name AS id, path FROM drafts ORDER BY path').all();
  }

  list() {
    return this.entries().map(row => row.path);
  }

  namespaces() {
    return this.db.prepare(`SELECT n.name, n.description, count(d.name) AS count FROM namespaces n
      LEFT JOIN drafts d ON substr(d.path,1,instr(d.path,'/')-1)=n.name
      GROUP BY n.name ORDER BY n.name`).all();
  }

  manage(action, { name, description = '', newName, apiFile, destination }) {
    const valid = value => typeof value === 'string' && namespacePattern.test(value);
    const exists = value => this.db.prepare('SELECT 1 FROM namespaces WHERE name=?').get(value);
    return this.transaction(() => {
      this.bumpPermissions();
      if (action === 'move_api') {
        if (typeof apiFile !== 'string' || !filename.test(apiFile) || (destination !== '' && !valid(destination)))
          throw new SaveError(400, 'Percorso non valido');
        if (destination && !exists(destination)) throw new SaveError(404, 'Namespace di destinazione inesistente');
        const path = (destination ? destination + '/' : '') + apiFile.split('/').at(-1);
        if (this.db.prepare('SELECT 1 FROM drafts WHERE path=?').get(path)) throw new SaveError(409, 'Nome file già in uso');
        const row = this.db.prepare('UPDATE drafts SET path=? WHERE path=? RETURNING tag').get(path, apiFile);
        if (!row) throw new SaveError(404, 'API non trovata');
        return { apiFile: path, revision: row.tag.slice(1,-1) };
      }
      if (!valid(name) || typeof description !== 'string' || description.length > 500)
        throw new SaveError(400, 'Nome o descrizione non validi');
      if (action !== 'create_namespace' && !exists(name)) throw new SaveError(404, 'Namespace inesistente');
      switch (action) {
        case 'create_namespace':
          if (exists(name)) throw new SaveError(409, 'Namespace già presente');
          this.db.prepare('INSERT INTO namespaces VALUES (?,?)').run(name, description);
          break;
        case 'update_namespace':
          this.db.prepare('UPDATE namespaces SET description=? WHERE name=?').run(description, name);
          break;
        case 'rename_namespace':
          if (!valid(newName)) throw new SaveError(400, 'Nuovo nome non valido');
          if (exists(newName)) throw new SaveError(409, 'Namespace già presente');
          this.db.prepare('UPDATE namespace_roles SET space=? WHERE space=?').run(newName,name);
          this.db.prepare('UPDATE namespaces SET name=? WHERE name=?').run(newName, name);
          this.db.prepare("UPDATE drafts SET path=? || substr(path,instr(path,'/')) WHERE substr(path,1,instr(path,'/')-1)=?")
            .run(newName, name);
          return { name: newName };
        case 'delete_namespace':
          if (this.db.prepare("SELECT 1 FROM drafts WHERE substr(path,1,instr(path,'/')-1)=?").get(name))
            throw new SaveError(409, 'Sposta prima tutte le API del namespace');
          this.db.prepare('DELETE FROM namespace_roles WHERE space=?').run(name);
          this.db.prepare('DELETE FROM namespaces WHERE name=?').run(name);
          break;
        default: throw new SaveError(400, 'Operazione non valida');
      }
      return { name };
    });
  }

  snapshot(path) {
    const [sql, params] = snapshot(path, this.auditEvent);
    this.db.prepare(sql).run(...params);
  }

  insert(path, yaml) {
    if (path.includes('/')) this.db.prepare('INSERT OR IGNORE INTO namespaces(name) VALUES (?)').run(path.split('/')[0]);
    const id = this.db.prepare('SELECT 1 FROM drafts WHERE name=?').get(path) ? crypto.randomUUID() : path;
    const tag = this.db.prepare('INSERT OR IGNORE INTO drafts(name,path,yaml,tag) VALUES (?, ?, ?, ?) RETURNING tag')
      .get(id, path, yaml, revision(id + '\0' + yaml))?.tag;
    if (tag) this.snapshot(path);
    return tag;
  }

  async create(name, yaml) {
    if (!filename.test(name)) throw new SaveError(400, 'Nome YAML non valido');
    await validateContract(yaml);
    const tag = this.transaction(() => this.insert(name, yaml));
    if (!tag) throw new SaveError(409, 'Nome già in uso');
    return tag;
  }

  read(name) {
    const draft = this.db.prepare('SELECT name AS id, yaml, tag FROM drafts WHERE path=?').get(name);
    if (!draft) throw new SaveError(404, 'API non trovata');
    return draft;
  }

  async save(name, yaml, expected) {
    await validateContract(yaml);
    const previous = this.read(name);
    if (this.auditEvent) this.auditEvent.details = {
      ...this.auditEvent.details, previous: previous.tag.slice(1,-1), changes: changedSections(previous.yaml, yaml)
    };
    const tag = revision(previous.id + '\0' + yaml);
    const result = this.transaction(() => {
      const row = this.db.prepare('UPDATE drafts SET yaml=?, tag=? WHERE path=? AND tag=?')
        .run(yaml, tag, name, expected);
      if (row.changes) this.snapshot(name);
      return row;
    });
    if (!result.changes) throw new SaveError(412, 'Revision conflict. Read the draft again.');
    return tag;
  }

  async publish(name, expected) {
    const draft = this.read(name);
    if (draft.tag !== expected) throw new SaveError(412, 'Revision conflict');
    await validateContract(draft.yaml);
    // Compare and snapshot in one statement, even across GUI and MCP processes.
    const result = this.transaction(() => this.db.prepare(`INSERT INTO releases(name, version, yaml, tag)
      SELECT name, (SELECT coalesce(max(version),0)+1 FROM releases WHERE name=?), yaml, tag
      FROM drafts WHERE path=? AND tag=? ON CONFLICT(name, tag) DO NOTHING
      RETURNING name AS id, version, created`).get(draft.id, name, expected));
    if (!result) {
      if (this.read(name).tag !== expected) throw new SaveError(412, 'Revision conflict');
      throw new SaveError(409, 'Versione già pubblicata');
    }
    return result;
  }

  history(name) {
    return this.db.prepare('SELECT name AS id, version, created FROM releases WHERE name=(SELECT name FROM drafts WHERE path=?) ORDER BY version DESC').all(name);
  }

  release(name, version) {
    return this.published(this.read(name).id, version);
  }

  published(name, version) {
    const row = this.db.prepare('SELECT yaml FROM releases WHERE name=? AND version=?').get(name, version);
    if (!row) throw new SaveError(404, 'Versione non trovata');
    return row.yaml;
  }
}

export async function openCatalog(env = process.env) {
  const admins = administrators(env);
  let store;
  switch (env.DB_DRIVER ?? 'sqlite') {
    case 'sqlite': store = new Catalog(env.SQLITE_PATH); break;
    case 'postgres': {
      const { PostgresCatalog } = await import('./postgres.js');
      store = await new PostgresCatalog(env.DATABASE_URL).init();
      break;
    }
    default: throw Error('DB_DRIVER deve essere sqlite o postgres');
  }
  if (admins.length) await store.permissions(null, true);
  return store;
}

import { revisionSchema, snapshot } from './revisions.js';
import { auditSchema, auditInsert, changedSections } from './audit.js';
import { schema, checkStamp } from './permissions.js';
import { Pool } from 'pg';
import { readFileSync } from 'node:fs';
import { defaultApi, filename, namespacePattern } from './catalog.js';
import { revision, validateContract, SaveError } from './contract.js';

const missing = () => { throw new SaveError(404, 'API non trovata'); };
const conflict = () => { throw new SaveError(412, 'Revision conflict'); };
const timestamp = `to_char(created AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI:SS') AS created`;

function numbered(sql) {
  let index = 0;
  return sql.replaceAll('?', () => '$' + ++index);
}

export class PostgresCatalog {
  constructor(connectionString) {
    if (!connectionString) throw Error('DATABASE_URL obbligatorio per postgres');
    this.pool = new Pool({ connectionString, connectionTimeoutMillis: 10000 });
    this.pool.on('error', () => console.error('Connessione PostgreSQL interrotta'));
  }

  async write(run) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      // Serialize catalog mutations across GUI and MCP, including version allocation.
      await client.query('SELECT pg_advisory_xact_lock(601273991)');
      await this.verifyPermissions(this.permissionStamp, client);
      const result = await run(client);
      for (const [sql, params] of auditInsert(this.auditEvent, result, true) ?? [])
        await client.query(numbered(sql), params);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      if (error.code === '23505') throw new SaveError(409, 'Nome o versione già in uso');
      throw error;
    } finally { client.release(); }
  }

  async init() {
    await this.write(async db => {
      await db.query(`
        ${schema}
        ${auditSchema(true)}
        CREATE TABLE IF NOT EXISTS namespaces(name text PRIMARY KEY, description text NOT NULL DEFAULT '');
        CREATE TABLE IF NOT EXISTS drafts(id text PRIMARY KEY, path text UNIQUE NOT NULL, yaml text NOT NULL, tag text NOT NULL);
        CREATE TABLE IF NOT EXISTS releases(id text REFERENCES drafts(id), version integer NOT NULL,
          yaml text NOT NULL, tag text NOT NULL, created timestamptz NOT NULL DEFAULT now(),
          PRIMARY KEY(id, version), UNIQUE(id, tag));
        ${revisionSchema(true)}
        CREATE OR REPLACE FUNCTION immutable_release() RETURNS trigger LANGUAGE plpgsql AS
          $$ BEGIN RAISE EXCEPTION 'Immutable release'; END $$;
        CREATE OR REPLACE TRIGGER immutable_release BEFORE UPDATE OR DELETE ON releases
          FOR EACH ROW EXECUTE FUNCTION immutable_release();
      `);
      if (!(await db.query('SELECT 1 FROM drafts WHERE id=$1', [defaultApi])).rowCount)
        await this.insert(db, defaultApi, readFileSync(new URL('./openapi.yaml', import.meta.url), 'utf8'));
    });
    return this;
  }

  async permissions(principal, activate) {
    let stamp = (await this.pool.query('SELECT stamp FROM permission_state')).rows[0]?.stamp ?? null;
    if (activate && !stamp) {
      await this.write(db => db.query('INSERT INTO permission_state VALUES (1,$1) ON CONFLICT DO NOTHING', [crypto.randomUUID()]));
      stamp = (await this.pool.query('SELECT stamp FROM permission_state')).rows[0].stamp;
    }
    const grants = principal && stamp ? (await this.pool.query('SELECT space,role FROM namespace_roles WHERE principal=$1', [principal])).rows : [];
    return { stamp, grants };
  }

  async verifyPermissions(expected = this.permissionStamp, db = this.pool) {
    if (expected !== undefined) checkStamp(expected, (await db.query('SELECT stamp FROM permission_state')).rows[0]?.stamp);
  }

  async publicationPath(id) {
    return (await this.pool.query('SELECT path FROM drafts WHERE id=$1', [id])).rows[0]?.path;
  }

  async recordRead() {
    await this.write(() => true);
  }

  async identityRows(sql, params) {
    return (await this.pool.query(numbered(sql), params)).rows;
  }

  async changeIdentity(sql, params, remove) {
    return this.write(async db => {
      const [row] = (await db.query(numbered(sql), params)).rows;
      if (remove && row) await db.query('DELETE FROM namespace_roles WHERE principal=$1', [row.subject]);
      if (row) await this.bumpPermissions(db);
      return row;
    });
  }

  async assignments(space) {
    return (await this.pool.query('SELECT principal AS subject,role FROM namespace_roles WHERE space=$1 ORDER BY principal', [space])).rows;
  }

  async assign(space, principal, role) {
    await this.write(async db => {
      if (space && !(await db.query('SELECT 1 FROM namespaces WHERE name=$1', [space])).rowCount)
        throw new SaveError(404, 'Namespace inesistente');
      if (role) await db.query('INSERT INTO namespace_roles VALUES ($1,$2,$3) ON CONFLICT(space,principal) DO UPDATE SET role=excluded.role', [space, principal, role]);
      else await db.query('DELETE FROM namespace_roles WHERE space=$1 AND principal=$2', [space, principal]);
      await this.bumpPermissions(db);
      return true;
    });
  }

  async bumpPermissions(db) {
    await db.query('UPDATE permission_state SET stamp=$1', [crypto.randomUUID()]);
  }

  async defaultPath() {
    return (await this.pool.query('SELECT path FROM drafts WHERE path=$1 OR id=$1 ORDER BY (path=$1) DESC LIMIT 1', [defaultApi])).rows[0].path;
  }
  async entries() { return (await this.pool.query('SELECT id,path FROM drafts ORDER BY path COLLATE "C"')).rows; }
  async list() { return (await this.entries()).map(row => row.path); }
  async namespaces() {
    return (await this.pool.query(`SELECT n.name,n.description,count(d.id)::int AS count FROM namespaces n
      LEFT JOIN drafts d ON starts_with(d.path,n.name || '/') GROUP BY n.name ORDER BY n.name COLLATE "C"`)).rows;
  }

  async manage(action, { name, description = '', newName, apiFile, destination }) {
    const valid = value => typeof value === 'string' && namespacePattern.test(value);
    return this.write(async db => {
      await this.bumpPermissions(db);
      const exists = async key => (await db.query('SELECT 1 FROM namespaces WHERE name=$1', [key])).rowCount;
      if (action === 'move_api') {
        if (typeof apiFile !== 'string' || !filename.test(apiFile) || (destination !== '' && !valid(destination)))
          throw new SaveError(400, 'Percorso non valido');
        if (destination && !await exists(destination)) throw new SaveError(404, 'Namespace inesistente');
        const path = (destination ? destination + '/' : '') + apiFile.split('/').at(-1);
        if (path === apiFile) throw new SaveError(409, 'Nome file già in uso');
        const { rows } = await db.query('UPDATE drafts SET path=$1 WHERE path=$2 RETURNING tag', [path, apiFile]);
        if (!rows.length) missing();
        return { apiFile: path, revision: rows[0].tag.slice(1,-1) };
      }
      if (!valid(name) || typeof description !== 'string' || description.length > 500)
        throw new SaveError(400, 'Nome o descrizione non validi');
      if (action !== 'create_namespace' && !await exists(name)) throw new SaveError(404, 'Namespace inesistente');
      switch (action) {
        case 'create_namespace':
          await db.query('INSERT INTO namespaces VALUES ($1,$2)', [name, description]);
          break;
        case 'update_namespace':
          await db.query('UPDATE namespaces SET description=$2 WHERE name=$1', [name, description]);
          break;
        case 'rename_namespace':
          if (!valid(newName)) throw new SaveError(400, 'Nuovo nome non valido');
          if (await exists(newName)) throw new SaveError(409, 'Namespace già presente');
          await db.query('UPDATE namespace_roles SET space=$2 WHERE space=$1', [name,newName]);
          await db.query('UPDATE namespaces SET name=$2 WHERE name=$1', [name,newName]);
          await db.query("UPDATE drafts SET path=$2 || substr(path,length($1)+1) WHERE starts_with(path,$1 || '/')", [name,newName]);
          return { name: newName };
        case 'delete_namespace':
          if ((await db.query("SELECT 1 FROM drafts WHERE starts_with(path,$1 || '/') LIMIT 1", [name])).rowCount)
            throw new SaveError(409, 'Namespace non vuoto');
          await db.query('DELETE FROM namespace_roles WHERE space=$1', [name]);
          await db.query('DELETE FROM namespaces WHERE name=$1', [name]);
          break;
        default: throw new SaveError(400, 'Operazione non valida');
      }
      return { name };
    });
  }

  async snapshot(db, path) {
    const [sql, params] = snapshot(path, this.auditEvent, true);
    await db.query(numbered(sql), params);
  }

  async insert(db, path, yaml) {
    if (path.includes('/')) await db.query('INSERT INTO namespaces(name) VALUES ($1) ON CONFLICT DO NOTHING', [path.split('/')[0]]);
    const id = (await db.query('SELECT 1 FROM drafts WHERE id=$1', [path])).rowCount ? crypto.randomUUID() : path;
    const tag = revision(id + '\0' + yaml);
    await db.query('INSERT INTO drafts VALUES ($1,$2,$3,$4)', [id,path,yaml,tag]);
    await this.snapshot(db, path);
    return tag;
  }
  async create(path, yaml) {
    if (!filename.test(path)) throw new SaveError(400, 'Nome YAML non valido');
    await validateContract(yaml);
    return this.write(db => this.insert(db, path, yaml));
  }
  async read(path) {
    return (await this.pool.query('SELECT id,yaml,tag FROM drafts WHERE path=$1', [path])).rows[0] ?? missing();
  }
  async save(path, yaml, expected) {
    await validateContract(yaml);
    const previous = (await this.read(path));
    if (this.auditEvent) this.auditEvent.details = {
      ...this.auditEvent.details, previous: previous.tag.slice(1,-1), changes: changedSections(previous.yaml, yaml)
    };
    const tag = revision(previous.id + '\0' + yaml);
    await this.write(async db => {
      const row = await db.query('UPDATE drafts SET yaml=$1,tag=$2 WHERE path=$3 AND tag=$4', [yaml,tag,path,expected]);
      if (!row.rowCount) conflict();
      await this.snapshot(db, path);
      return row;
    });
    return tag;
  }
  async publish(path, expected) {
    const draft = await this.read(path);
    if (draft.tag !== expected) conflict();
    await validateContract(draft.yaml);
    return this.write(async db => {
      const { rows } = await db.query(`INSERT INTO releases(id,version,yaml,tag)
        SELECT id,(SELECT coalesce(max(version),0)+1 FROM releases WHERE id=d.id),yaml,tag
        FROM drafts d WHERE path=$1 AND tag=$2 RETURNING id,version,${timestamp}`, [path,expected]);
      return rows[0] ?? conflict();
    });
  }
  async history(path) {
    return (await this.pool.query(`SELECT id,version,${timestamp} FROM releases
      WHERE id=(SELECT id FROM drafts WHERE path=$1) ORDER BY version DESC`, [path])).rows;
  }
  async release(path, version) { return this.published((await this.read(path)).id, version); }
  async published(id, version) {
    const row = (await this.pool.query('SELECT yaml FROM releases WHERE id=$1 AND version::text=$2', [id,String(version)])).rows[0];
    if (!row) throw new SaveError(404, 'Versione non trovata');
    return row.yaml;
  }
}

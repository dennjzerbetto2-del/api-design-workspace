import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { revision, validateContract, SaveError } from './contract.js';

export const filename = /^(?:[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}\/)?[a-zA-Z0-9][a-zA-Z0-9_.-]{0,119}\.ya?ml$/;
export const defaultApi = 'openapi.yaml';

export class Catalog {
  constructor(location = import.meta.dirname + '/workspace.sqlite') {
    this.db = new DatabaseSync(location);
    this.db.exec(`
      PRAGMA busy_timeout = 5000;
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
    if (!this.list().includes(defaultApi)) {
      this.insert(defaultApi, readFileSync(new URL('./openapi.yaml', import.meta.url), 'utf8'));
    }
  }

  list() {
    return this.db.prepare('SELECT name FROM drafts ORDER BY name').all().map(row => row.name);
  }

  insert(name, yaml) {
    return this.db.prepare('INSERT OR IGNORE INTO drafts VALUES (?, ?, ?) RETURNING tag')
      .get(name, yaml, revision(name + '\0' + yaml))?.tag;
  }

  async create(name, yaml) {
    if (!filename.test(name)) throw new SaveError(400, 'Nome YAML non valido');
    await validateContract(yaml);
    const tag = this.insert(name, yaml);
    if (!tag) throw new SaveError(409, 'Nome già in uso');
    return tag;
  }

  read(name) {
    const draft = this.db.prepare('SELECT yaml, tag FROM drafts WHERE name=?').get(name);
    if (!draft) throw new SaveError(404, 'API non trovata');
    return draft;
  }

  async save(name, yaml, expected) {
    await validateContract(yaml);
    const tag = revision(name + '\0' + yaml);
    const result = this.db.prepare('UPDATE drafts SET yaml=?, tag=? WHERE name=? AND tag=?')
      .run(yaml, tag, name, expected);
    if (!result.changes) throw new SaveError(412, 'Revision conflict. Read the draft again.');
    return tag;
  }

  async publish(name, expected) {
    const draft = this.read(name);
    if (draft.tag !== expected) throw new SaveError(412, 'Revision conflict');
    await validateContract(draft.yaml);
    // Compare and snapshot in one statement, even across GUI and MCP processes.
    const result = this.db.prepare(`INSERT INTO releases(name, version, yaml, tag)
      SELECT name, (SELECT coalesce(max(version),0)+1 FROM releases WHERE name=?), yaml, tag
      FROM drafts WHERE name=? AND tag=? ON CONFLICT(name, tag) DO NOTHING
      RETURNING version, created`).get(name, name, expected);
    if (!result) {
      if (this.read(name).tag !== expected) throw new SaveError(412, 'Revision conflict');
      throw new SaveError(409, 'Versione già pubblicata');
    }
    return result;
  }

  history(name) {
    return this.db.prepare('SELECT version, created FROM releases WHERE name=? ORDER BY version DESC').all(name);
  }

  release(name, version) {
    const row = this.db.prepare('SELECT yaml FROM releases WHERE name=? AND version=?').get(name, version);
    if (!row) throw new SaveError(404, 'Versione non trovata');
    return row.yaml;
  }
}

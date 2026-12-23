import { diffLines } from 'diff';
import { changedSections } from './audit.js';
import { SaveError } from './contract.js';

export function revisionSchema(pg = false) {
  const id = pg ? 'id' : 'name';
  const date = pg ? "to_char(created AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"')" : "replace(created,' ','T') || 'Z'";
  const now = pg ? "to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"')" : "strftime('%Y-%m-%dT%H:%M:%SZ','now')";
  return `
    CREATE TABLE IF NOT EXISTS draft_revisions (
      api_id TEXT NOT NULL REFERENCES drafts(${id}), seq INTEGER NOT NULL,
      yaml TEXT NOT NULL, tag TEXT NOT NULL, created TEXT NOT NULL, actor TEXT, channel TEXT,
      action TEXT NOT NULL, restored_from INTEGER, PRIMARY KEY(api_id,seq)
    );
    ${pg ? `
      CREATE OR REPLACE FUNCTION immutable_revision() RETURNS trigger LANGUAGE plpgsql AS
        $$ BEGIN RAISE EXCEPTION 'Immutable revision'; END $$;
      CREATE OR REPLACE TRIGGER immutable_revision BEFORE UPDATE OR DELETE OR TRUNCATE ON draft_revisions
        FOR EACH STATEMENT EXECUTE FUNCTION immutable_revision();
    ` : `
      CREATE TRIGGER IF NOT EXISTS revision_update BEFORE UPDATE ON draft_revisions
        BEGIN SELECT RAISE(ABORT, 'Immutable revision'); END;
      CREATE TRIGGER IF NOT EXISTS revision_delete BEFORE DELETE ON draft_revisions
        BEGIN SELECT RAISE(ABORT, 'Immutable revision'); END;
    `}
    INSERT INTO draft_revisions(api_id,seq,yaml,tag,created,action)
      SELECT r.${id},version,yaml,tag,${date},'legacy_release' FROM releases r
      WHERE NOT EXISTS (SELECT 1 FROM draft_revisions WHERE api_id=r.${id});
    INSERT INTO draft_revisions(api_id,seq,yaml,tag,created,action)
      SELECT d.${id},coalesce((SELECT max(seq) FROM draft_revisions WHERE api_id=d.${id}),0)+1,
             d.yaml,d.tag,${now},'baseline' FROM drafts d
      WHERE d.tag <> coalesce((SELECT tag FROM draft_revisions WHERE api_id=d.${id} ORDER BY seq DESC LIMIT 1),'');
  `;
}

// Called inside the same transaction as the draft write and the audit insert.
export function snapshot(path, event, pg = false) {
  const id = pg ? 'id' : 'name';
  return [`INSERT INTO draft_revisions(api_id,seq,yaml,tag,created,actor,channel,action,restored_from)
    SELECT d.${id},coalesce((SELECT max(seq) FROM draft_revisions WHERE api_id=d.${id}),0)+1,
      d.yaml,d.tag,?,?,?,?,? FROM drafts d WHERE d.path=?
      AND d.tag <> coalesce((SELECT tag FROM draft_revisions WHERE api_id=d.${id} ORDER BY seq DESC LIMIT 1),'')`,
    [new Date().toISOString(), event?.actor ?? null, event?.channel ?? null,
      event?.action ?? 'baseline', event?.details?.restoredFrom ?? null, path]];
}

function number(value) {
  if (!Number.isSafeInteger(value) || value <= 0 || value > 2147483647)
    throw new SaveError(400, 'Numero di revisione non valido');
  return value;
}

export async function listRevisions(db, draft, before, limit = 50) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new SaveError(400, 'Limite non valido');
  const rows = await db.identityRows(`SELECT seq,tag,created,actor,channel,action,restored_from FROM draft_revisions
    WHERE api_id=? ${before == null ? '' : 'AND seq<?'} ORDER BY seq DESC LIMIT ?`,
    [draft.id, ...(before == null ? [] : [number(before)]), limit + 1]);
  const revisions = rows.slice(0,limit).map(row => ({
    number: row.seq, revision: row.tag.slice(1,-1), created: row.created, actor: row.actor,
    channel: row.channel, action: row.action, restoredFrom: row.restored_from
  }));
  return { revisions, next: rows.length > limit ? revisions.at(-1).number : null };
}

export async function readRevision(db, draft, seq) {
  const [row] = await db.identityRows('SELECT yaml,tag FROM draft_revisions WHERE api_id=? AND seq=?', [draft.id,number(seq)]);
  if (!row) throw new SaveError(404, 'Revisione non trovata');
  return { number: seq, revision: row.tag.slice(1,-1), yaml: row.yaml };
}

export function compareRevisions(from, to) {
  // Bound worst-case work on large unrelated documents. Preserve both originals.
  const parts = diffLines(from.yaml, to.yaml, { timeout: 500, maxEditLength: 2000 });
  const blocks = parts ?? [{ removed: true, value: from.yaml }, { added: true, value: to.yaml }];
  return {
    from: from.number, to: to.number, fullReplacement: !parts,
    changes: changedSections(from.yaml, to.yaml),
    blocks: blocks.map(part => ({ type: part.added ? 'added' : part.removed ? 'removed' : 'same', text: part.value }))
  };
}

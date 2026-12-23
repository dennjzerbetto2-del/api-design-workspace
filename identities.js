import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { SaveError } from './contract.js';

const derive = promisify(scrypt);
const digest = value => createHash('sha256').update(value).digest('hex');
const namePattern = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/;
const fields = 'subject,kind,name,enabled';
const missing = () => { throw new SaveError(404, 'Identità non trovata'); };
export const managed = value => /^(user|key):/.test(value);
export const operations = {
  list_users: ['user','list'], create_user: ['user','create'], update_user: ['user','update'],
  reset_password: ['user','rotate'], delete_user: ['user','delete'],
  list_api_keys: ['key','list'], create_api_key: ['key','create'], update_api_key: ['key','update'],
  rotate_api_key: ['key','rotate'], revoke_api_key: ['key','delete']
};

async function passwordHash(secret, salt) {
  return derive(secret, salt, 32, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 });
}

export async function identityAction(db, action, args) {
  if (!Object.hasOwn(operations, action)) throw new SaveError(400, 'Operazione non valida');
  const [kind, operation] = operations[action];
  if (operation === 'list') {
    const items = await db.identityRows(`SELECT ${fields} FROM identities WHERE kind=? ORDER BY name`, [kind]);
    return { items: items.map(row => ({ ...row, enabled: !!row.enabled })) };
  }
  let { name, subject, enabled } = args;
  const create = operation === 'create';
  if (!create && (typeof subject !== 'string' || !subject.startsWith(kind + ':'))) missing();
  if (create || (operation === 'update' && name !== undefined)) {
    if (typeof name !== 'string' || !namePattern.test(name)) throw new SaveError(400, 'Nome non valido');
  }
  if (operation === 'update' && ((enabled === undefined && name === undefined) ||
      (enabled !== undefined && typeof enabled !== 'boolean'))) throw new SaveError(400, 'Modifica non valida');
  const generation = randomUUID();
  let sql, params, secret;
  if (operation === 'delete') {
    sql = 'DELETE FROM identities WHERE subject=?';
    params = [subject];
  } else if (operation === 'update') {
    sql = 'UPDATE identities SET name=coalesce(?,name), enabled=coalesce(?,enabled), generation=? WHERE subject=?';
    params = [name ?? null, enabled === undefined ? null : Number(enabled), generation, subject];
  } else {
    if (create) subject = kind + ':' + randomUUID();
    secret = (kind === 'key' ? 'wk_' : '') + randomBytes(32).toString('base64url');
    const hash = kind === 'key' ? digest(secret) : (await passwordHash(secret, subject)).toString('hex');
    sql = create ? 'INSERT INTO identities(kind,name,verifier,generation,subject) VALUES (?,?,?,?,?)'
      : 'UPDATE identities SET verifier=?, generation=? WHERE subject=?';
    params = [...(create ? [kind, name] : []), hash, generation, subject];
  }
  const row = await db.changeIdentity(sql + ' RETURNING ' + fields, params, operation === 'delete');
  if (!row) missing();
  return { ...row, enabled: !!row.enabled, ...(secret ? { secret } : {}) };
}

export async function authenticateLocal(db, kind, value) {
  if (typeof value !== 'string') return;
  if (kind === 'apikey') {
    if (!/^wk_[\w-]{43}$/.test(value)) return;
    return (await db.identityRows("SELECT subject,generation FROM identities WHERE kind='key' AND enabled=1 AND verifier=?", [digest(value)]))[0];
  }
  if (!/^Basic /i.test(value)) return;
  const decoded = Buffer.from(value.slice(6), 'base64').toString('utf8');
  const i = decoded.indexOf(':');
  if (i < 1 || !namePattern.test(decoded.slice(0,i))) return;
  const [row] = await db.identityRows("SELECT subject,generation,verifier FROM identities WHERE kind='user' AND enabled=1 AND name=?", [decoded.slice(0,i)]);
  if (row && timingSafeEqual(await passwordHash(decoded.slice(i+1), row.subject), Buffer.from(row.verifier, 'hex')))
    return { subject: row.subject, generation: row.generation };
}

export async function active(db, subject, generation) {
  return !!(await db.identityRows('SELECT 1 FROM identities WHERE subject=? AND enabled=1 AND generation=?', [subject, generation])).length;
}

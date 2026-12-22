export function pointer(keys) {
  return '#/' + keys.map(k => encodeURIComponent(k.replaceAll('~', '~0').replaceAll('/', '~1'))).join('/');
}

function decode(ref) {
  if (typeof ref !== 'string' || !ref.startsWith('#/')) throw Error('Riferimento esterno non risolvibile nel file corrente.');
  const keys = decodeURIComponent(ref.slice(2)).split('/').map(k => {
    if (/~(?![01])/.test(k)) throw Error('Puntatore non valido.');
    return k.replaceAll('~1', '/').replaceAll('~0', '~');
  });
  const [root, section] = keys;
  if ((root === 'paths' && keys.length === 2) ||
      (root === 'components' && section === 'pathItems' && keys.length === 3) ||
      root.startsWith('x-') || (root === 'paths' && section?.startsWith('x-'))) return keys;
  throw Error('Il riferimento non punta a un Path Item supportato.');
}

// Include intermediate aliases, which sharedRoutes resolves to their final target.
export function referencesTo(api, keys) {
  const ref = pointer(keys);
  const items = [...Object.entries(api.paths ?? {}), ...Object.entries(api.components?.pathItems ?? {})
    .map(([name, item]) => ['components/pathItems/' + name, item])];
  return items.filter(([, item]) => {
    if (!item?.$ref) return false;
    try { return pointer(decode(item.$ref)) === ref; }
    catch { return false; }
  }).map(([name]) => name);
}

export function target(api, route) {
  let keys = ['paths', route];
  const visited = new Set();
  while (true) {
    let item = api;
    for (const key of keys) {
      if (!item || !Object.hasOwn(item, key)) throw Error('Destinazione mancante: ' + pointer(keys));
      item = item[key];
    }
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw Error('Path Item non valido.');
    if (visited.has(item)) throw Error('Riferimento circolare.');
    visited.add(item);
    if (!Object.hasOwn(item, '$ref')) return { keys, item };
    if (Object.keys(item).some(k => k !== '$ref' && !k.startsWith('x-'))) {
      throw Error('Il percorso combina $ref con campi locali. Risolvi la sovrapposizione prima di modificarlo.');
    }
    keys = decode(item.$ref);
  }
}

export function lookup(api, route) {
  try { return target(api, route); }
  catch (error) { return { error: error.message }; }
}

export function sharedRoutes(api, keys) {
  const ref = pointer(keys);
  return Object.keys(api.paths ?? {}).filter(route => {
    const resolved = lookup(api, route);
    return route.startsWith('/') && resolved.keys && pointer(resolved.keys) === ref;
  });
}

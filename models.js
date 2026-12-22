import { referencesTo, target, lookup, sharedRoutes } from './path-refs.js';
export const methods = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options', 'trace'];
export const categories = {
  paths: 'Endpoint', schemas: 'Schemi', parameters: 'Parametri', responses: 'Risposte',
  requestBodies: 'Corpi richiesta', headers: 'Header', examples: 'Esempi',
  securitySchemes: 'Sicurezza', links: 'Link', callbacks: 'Callback'
};

export function template(type, operationId = '') {
  const schema = { type: 'string' };
  const responses = { '200': { description: 'OK' } };
  return {
    pathItems: {},
    paths: { summary: '', responses },
    schemas: { type: 'object', properties: { id: schema } },
    parameters: { name: 'limit', in: 'query', required: false, schema: { type: 'integer' } },
    responses: { description: 'OK' },
    requestBodies: { required: true, content: { 'application/json': { schema: { type: 'object' } } } },
    headers: { description: '', schema },
    examples: { summary: '', value: { id: '1' } },
    securitySchemes: { type: 'apiKey', in: 'header', name: 'X-API-Key' },
    links: { operationId, description: '' },
    callbacks: { '{$request.query.callbackUrl}': { post: { summary: '', responses } } }
  }[type];
}

export function records(doc, category) {
  const root = doc.toJS();
  if (category !== 'paths') {
    return Object.keys(root.components?.[category] ?? {}).map(name => ({
      label: name, path: ['components', category, name]
    }));
  }
  return Object.keys(root.paths ?? {}).filter(route => route.startsWith('/')).flatMap(route => {
    const { item } = lookup(root, route);
    return methods.filter(method => item?.[method]).map(method => ({
      label: method.toUpperCase() + ' ' + route, path: ['paths', route, method]
    }));
  });
}

export function supportsPathItems(doc) {
  return /^3\.1\.\d+$/.test(doc.get('openapi'));
}

export function stage(doc, previous, next, value) {
  const copy = doc.clone();
  const api = doc.toJS();
  if (next?.[1] === 'pathItems' && !supportsPathItems(doc)) {
    throw Error('I percorsi riutilizzabili richiedono OpenAPI 3.1.');
  }
  if (previous?.[1] === 'pathItems' && previous[2] !== next?.[2]) {
    const routes = referencesTo(api, previous);
    if (routes.length) throw Error('Prima scollega i percorsi ' + routes.join(', '));
  }
  function resolved(path) {
    if (path?.[0] !== 'paths' || !api.paths?.[path[1]]) return path;
    return [...target(api, path[1]).keys, path[2]];
  }
  previous = resolved(previous);
  next = resolved(next);
  const moving = JSON.stringify(previous) !== JSON.stringify(next);
  if (next && moving && copy.hasIn(next)) throw Error('Questa voce esiste già.');
  if (previous && moving) {
    copy.deleteIn(previous);
    const parent = previous.slice(0, -1);
    const cleanup = parent[0] === 'components' && parent.length === 2 ||
      parent[0] === 'paths' && parent[1].startsWith('/') && sharedRoutes(api, parent).length === 1;
    if (cleanup && !copy.getIn(parent).items.length) copy.deleteIn(parent);
    if (cleanup && parent[0] === 'components' && !copy.get('components').items.length) copy.delete('components');
  }
  if (next) copy.setIn(next, copy.createNode(value));
  return copy;
}

// Change only the shared Path Item fields, preserving method nodes and extensions.
export function stagePath(doc, route, fields, create = false) {
  if (!/^\/[^?#\s]*$/.test(route)) throw Error('Usa un percorso che inizi con / e senza query.');
  const copy = doc.clone();
  const key = create ? ['paths', route] : target(doc.toJS(), route).keys;
  if (create && copy.hasIn(key)) throw Error('Percorso già presente. Selezionalo nella lista.');
  if (create) copy.setIn(key, copy.createNode({}));
  const item = copy.getIn(key);
  if (!item || item.has('$ref')) throw Error('Seleziona un percorso definito direttamente.');
  for (const name of ['summary', 'description', 'parameters', 'servers']) {
    if (fields[name] === undefined) item.delete(name);
    else item.set(name, copy.createNode(fields[name]));
  }
  return copy;
}

export function setReference(doc, route, ref, create) {
  if (!/^\/[^?#\s]*$/.test(route)) throw Error('Percorso non valido.');
  const copy = doc.clone();
  const key = ['paths', route];
  if (create && copy.hasIn(key)) throw Error('Percorso già presente.');
  if (create) copy.setIn(key, copy.createNode({ $ref: ref }));
  else copy.setIn([...key, '$ref'], ref);
  target(copy.toJS(), route);
  return copy;
}

export function detach(doc, route) {
  const copy = doc.clone();
  const api = doc.toJS();
  const { keys } = target(api, route);
  const item = copy.getIn(keys).clone();
  if (sharedRoutes(api, keys).length > 1) {
    const ids = new Set(records(doc, 'paths').map(({ path }) =>
      target(api, path[1]).item[path[2]].operationId));
    for (const method of methods) {
      const id = item.getIn([method, 'operationId']);
      if (!id) continue;
      let index = 1;
      while (ids.has(id + 'Copy' + index)) index++;
      item.setIn([method, 'operationId'], id + 'Copy' + index);
      ids.add(id + 'Copy' + index);
    }
  }
  for (const pair of doc.getIn(['paths', route]).items) {
    if (String(pair.key).startsWith('x-')) item.set(pair.key.value, pair.value?.clone());
  }
  copy.setIn(['paths', route], item);
  return copy;
}

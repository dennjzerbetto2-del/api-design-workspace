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
  return Object.entries(root.paths ?? {}).flatMap(([route, item]) =>
    methods.filter(method => item?.[method]).map(method => ({
      label: method.toUpperCase() + ' ' + route, path: ['paths', route, method]
    }))
  );
}

export function stage(doc, previous, next, value) {
  const copy = doc.clone();
  const moving = JSON.stringify(previous) !== JSON.stringify(next);
  if (next && moving && copy.hasIn(next)) throw Error('Questa voce esiste già.');
  if (previous && moving) {
    copy.deleteIn(previous);
    const parent = previous.slice(0, -1);
    if (!copy.getIn(parent).items.length) copy.deleteIn(parent);
  }
  if (next) copy.setIn(next, copy.createNode(value));
  return copy;
}

// Change only the shared Path Item fields, preserving method nodes and extensions.
export function stagePath(doc, route, fields, create = false) {
  if (!/^\/[^?#\s]*$/.test(route)) throw Error('Usa un percorso che inizi con / e senza query.');
  const copy = doc.clone();
  const key = ['paths', route];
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

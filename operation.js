import { globalForm } from './globals.js';

function node(parent, tag, text) {
  const item = document.createElement(tag);
  if (text !== undefined) item.textContent = text;
  parent.append(item);
  return item;
}

function section(parent, title) {
  const panel = node(parent, 'fieldset');
  node(panel, 'legend', title);
  return panel;
}

function input(parent, title, value = '', choices) {
  const label = node(parent, 'label', title);
  const control = node(label, choices ? 'select' : 'input');
  control.setAttribute('aria-label', title);
  if (choices) {
    for (const [key, text] of Object.entries(choices)) control.add(new Option(text, key));
    if (!Object.hasOwn(choices, value)) control.add(new Option(value, value));
  }
  control.value = value;
  return control;
}

function action(parent, title, run) {
  const button = node(parent, 'button', title);
  button.type = 'button';
  button.onclick = run;
}

function optional(obj, key, value) {
  if (value !== '' && value !== undefined) obj[key] = value;
  else delete obj[key];
}

export function operationForm(parent, operation, api, advanced, dirty) {
  const { parameters, requestBody, responses, security, ...other } = operation;
  const readOther = advanced(parent, other);
  const root = node(parent, 'div');
  root.className = 'operation-fields global-fields';

  function extra(panel, data) {
    const details = node(panel, 'details');
    node(details, 'summary', 'Altri campi');
    return advanced(details, data);
  }

  // Keep both drafts while switching between a local definition and a reference.
  function definition(panel, kind, title, original, render, absent = false) {
    const modes = { inline: 'Definizione locale', ref: 'Riferimento' };
    if (absent) modes.none = 'Assente';
    const initial = original?.$ref ? 'ref' : original ? 'inline' : 'none';
    const mode = input(panel, 'Tipo di ' + title, initial, modes);
    const local = node(panel, 'fieldset');
    const readLocal = render(local, original?.$ref ? undefined : original);
    const refs = node(panel, 'fieldset');
    const options = { '': 'Seleziona un componente' };
    for (const key of Object.keys(api.components?.[kind] ?? {})) {
      options['#/components/' + kind + '/' + key] = key;
    }
    const ref = input(refs, 'Valore ' + title, original?.$ref ?? '', options);
    const sync = () => {
      local.hidden = local.disabled = mode.value !== 'inline';
      refs.hidden = refs.disabled = mode.value !== 'ref';
    };
    mode.onchange = sync;
    sync();
    return () => {
      if (mode.value === 'none') return undefined;
      if (mode.value === 'inline') return readLocal();
      if (!ref.value) throw Error('Seleziona un riferimento per ' + title);
      return original?.$ref ? { ...original, $ref: ref.value } : { $ref: ref.value };
    };
  }

  function collection(panel, title, values, render) {
    const list = node(panel, 'div');
    const readers = new Map();
    function add(value) {
      const row = node(list, 'section');
      row.className = 'field';
      readers.set(row, render(row, value));
      action(row, 'Rimuovi ' + title, () => { readers.delete(row); row.remove(); dirty(); });
    }
    values.forEach(add);
    action(panel, '+ Aggiungi ' + title, () => { add(); dirty(); });
    return () => [...readers.values()].map(read => read());
  }

  function schemaForm(panel, schema, optionalSchema = false) {
    return definition(panel, 'schemas', 'schema', optionalSchema ? schema : schema ?? { type: 'string' }, (box, value = { type: 'string' }) => {
      const { type, ...rest } = value;
      const choice = input(box, 'Tipo schema', type ?? '', {
        '': 'Non specificato', string: 'Stringa', integer: 'Intero', number: 'Numero',
        boolean: 'Booleano', object: 'Oggetto', array: 'Array'
      });
      const more = extra(box, rest);
      return () => {
        const result = more();
        optional(result, 'type', choice.value);
        if (choice.value === 'array' && !result.items) result.items = { type: 'string' };
        return result;
      };
    }, optionalSchema);
  }

  function media(panel, content) {
    const read = collection(panel, 'formato', Object.entries(content ?? {}), (row, [mime, data] = ['application/json', { schema: { type: 'object' } }]) => {
      const name = input(row, 'Tipo di contenuto', mime);
      const { schema, ...rest } = data;
      const readSchema = schemaForm(row, schema, true);
      const more = extra(row, rest);
      return () => {
        const result = more();
        optional(result, 'schema', readSchema());
        return [name.value.trim(), result];
      };
    });
    return () => unique(read(), 'Formato');
  }

  function unique(pairs, label) {
    if (pairs.some(([key]) => !key) || new Set(pairs.map(([key]) => key)).size !== pairs.length) {
      throw Error(label + ' mancante o duplicato.');
    }
    return Object.fromEntries(pairs);
  }

  const params = collection(section(root, 'Parametri'), 'parametro', parameters ?? [], (row, data) =>
    definition(row, 'parameters', 'parametro', data ?? {}, (panel, value = {}) => {
      const { name, in: location, required, description, schema, ...rest } = value;
      const key = input(panel, 'Nome parametro', name);
      const place = input(panel, 'Posizione', location ?? 'query', {
        query: 'Query', path: 'Percorso', header: 'Header', cookie: 'Cookie'
      });
      const mandatory = input(panel, 'Parametro obbligatorio', String(required ?? false), { true: 'Sì', false: 'No' });
      const sync = () => {
        mandatory.disabled = place.value === 'path';
        if (mandatory.disabled) mandatory.value = 'true';
      };
      place.onchange = sync;
      sync();
      const desc = input(panel, 'Descrizione parametro', description);
      const readSchema = rest.content ? null : schemaForm(panel, schema);
      const more = extra(panel, rest);
      return () => {
        const result = { ...more(), name: key.value.trim(), in: place.value };
        if (!result.name) throw Error('Indica il nome del parametro.');
        if (mandatory.value === 'true' || required !== undefined) result.required = mandatory.value === 'true';
        optional(result, 'description', desc.value);
        if (readSchema) result.schema = readSchema();
        return result;
      };
    }));

  const body = definition(section(root, 'Corpo richiesta'), 'requestBodies', 'corpo richiesta', requestBody,
    (panel, value = { content: { 'application/json': { schema: { type: 'object' } } } }) => {
      const { description, required, content, ...rest } = value;
      const desc = input(panel, 'Descrizione corpo', description);
      const mandatory = input(panel, 'Corpo obbligatorio', String(required ?? false), { true: 'Sì', false: 'No' });
      const formats = media(panel, content);
      const more = extra(panel, rest);
      return () => {
        const result = { ...more(), content: formats() };
        if (!Object.keys(result.content).length) throw Error('Aggiungi un formato al corpo richiesta.');
        if (mandatory.value === 'true' || required !== undefined) result.required = mandatory.value === 'true';
        optional(result, 'description', desc.value);
        return result;
      };
    }, true);

  const entries = Object.entries(responses ?? {});
  const extensions = entries.filter(([key]) => key.startsWith('x-'));
  const replies = collection(section(root, 'Risposte'), 'risposta', entries.filter(([key]) => !key.startsWith('x-')),
    (row, [code, data] = ['', { description: '' }]) => {
      const status = input(row, 'Codice HTTP', code);
      const read = definition(row, 'responses', code || 'risposta', data, (panel, value = {}) => {
        const { description, content, ...rest } = value;
        const desc = input(panel, 'Descrizione risposta', description);
        const formats = media(panel, content);
        const more = extra(panel, rest);
        return () => {
          const result = { ...more(), description: desc.value };
          const types = formats();
          if (Object.keys(types).length) result.content = types;
          return result;
        };
      });
      return () => {
        const key = status.value.trim();
        if (!/^(default|[1-5](?:\d\d|XX))$/.test(key)) throw Error('Codice HTTP non valido.');
        return [key, read()];
      };
    });

  const auth = section(root, 'Sicurezza endpoint');
  const mode = input(auth, 'Sicurezza', security === undefined ? 'inherit' : security.length ? 'custom' : 'public', {
    inherit: 'Eredita dalla API', public: 'Accesso pubblico', custom: 'Requisiti specifici'
  });
  const rules = node(auth, 'fieldset');
  const readRules = globalForm(rules, 'security', { components: api.components, security }, advanced, dirty);
  rules.querySelector('p').textContent = 'È sufficiente una delle alternative. Gli schemi nella stessa alternativa sono richiesti insieme.';
  mode.onchange = () => { rules.hidden = rules.disabled = mode.value !== 'custom'; };
  mode.onchange();

  return () => {
    const result = readOther();
    for (const key of ['parameters', 'requestBody', 'responses', 'security']) {
      if (Object.hasOwn(result, key)) throw Error('Usa il modulo dedicato per ' + key);
    }
    const values = params();
    const seen = new Set();
    for (const param of values) {
      const resolved = param.$ref ? api.components?.parameters?.[param.$ref.split('/').at(-1)] : param;
      const id = resolved?.name ? JSON.stringify([resolved.in, resolved.name]) : param.$ref;
      if (seen.has(id)) throw Error('Parametro duplicato.');
      seen.add(id);
    }
    if (values.length) result.parameters = values;
    optional(result, 'requestBody', body());
    const pairs = replies();
    if (!pairs.length) throw Error('Aggiungi almeno una risposta.');
    result.responses = unique([...extensions, ...pairs], 'Codice HTTP');
    if (mode.value === 'public') result.security = [];
    if (mode.value === 'custom') {
      result.security = readRules();
      if (!result.security.length) throw Error('Aggiungi almeno una alternativa di sicurezza.');
    }
    return result;
  };
}

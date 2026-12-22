import { schema31 } from './schema-form.js';
import { methods } from './models.js';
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
  const control = node(label, choices ? 'select' : title.startsWith('Descrizione') ? 'textarea' : 'input');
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

export function operationForm(parent, operation, api, advanced, dirty, previous, shared = false) {
  const { parameters, requestBody, responses, security, callbacks, summary, operationId,
    description, deprecated, tags, servers, externalDocs, ...other } = operation;
  const root = node(parent, 'div');
  root.className = 'operation-fields global-fields';

  function extra(panel, data) {
    const details = node(panel, 'details');
    node(details, 'summary', 'Altri campi');
    return advanced(details, data);
  }

  if (shared) {
    const panel = section(root, 'Metadati percorso');
    const active = methods.filter(method => operation[method]).map(method => method.toUpperCase());
    node(panel, 'p', active.length ? 'Metodi del percorso · ' + active.join(', ') : 'Nessun metodo definito');
    const title = input(panel, 'Riepilogo percorso', summary);
    const desc = input(panel, 'Descrizione percorso', description);
    const hosts = optionalSection('servers', 'Server percorso', servers !== undefined, {
      off: 'Eredita dall’API', local: 'Server condivisi'
    });
    node(root, 'p', 'I singoli metodi possono ridefinire i server e i parametri con lo stesso nome e posizione.');
    const write = parameterEditor();
    return () => {
      const result = {};
      optional(result, 'summary', title.value);
      optional(result, 'description', desc.value);
      const values = hosts();
      if (values && !values.length && servers?.length !== 0) {
        throw Error('Aggiungi un server o seleziona Eredita dall’API.');
      }
      optional(result, 'servers', values);
      write(result);
      return result;
    };
  }

  const meta = section(root, 'Metadati endpoint');
  const id = input(meta, 'ID operazione', operationId);
  const title = input(meta, 'Riepilogo endpoint', summary);
  const desc = input(meta, 'Descrizione endpoint', description);
  const obsolete = input(meta, 'Deprecato', String(deprecated ?? ''), {
    '': 'Non specificato', true: 'Sì', false: 'No'
  });
  const readOther = extra(meta, other);

  const tagPanel = section(root, 'Tag endpoint');
  node(tagPanel, 'p', 'Scegli un tag globale o inserisci un nome per questa operazione.');
  const readTags = globalForm(tagPanel, 'tags', { tags }, advanced, dirty, api.tags ?? []);

  function optionalSection(key, label, active, choices) {
    const panel = section(root, label);
    const mode = input(panel, label, active ? 'local' : 'off', choices);
    const box = node(panel, 'fieldset');
    const read = globalForm(box, key, operation, advanced, dirty);
    mode.onchange = () => { box.hidden = box.disabled = mode.value === 'off'; };
    mode.onchange();
    return () => mode.value === 'local' ? read() : undefined;
  }
  const readServers = optionalSection('servers', 'Server endpoint', servers !== undefined, {
    off: 'Eredita dal percorso o dall’API', local: 'Server specifici'
  });
  const readDocs = optionalSection('externalDocs', 'Documentazione endpoint', externalDocs !== undefined, {
    off: 'Assente', local: 'Documentazione esterna'
  });

  function metadata(result) {
    const identifier = id.value.trim();
    if (identifier) {
      for (const [name, item] of Object.entries(api.components?.pathItems ?? {})) {
        for (const method of methods) {
          if (previous?.[0] === 'components' && previous[2] === name && previous[3] === method) continue;
          if (item?.[method]?.operationId === identifier) throw Error('ID operazione già usato da ' + method.toUpperCase() + ' in ' + name);
        }
      }
      for (const [route, item] of Object.entries(api.paths ?? {})) {
        for (const method of methods) {
          if (previous?.[1] === route && previous[2] === method) continue;
          if (item?.[method]?.operationId === identifier) throw Error('ID operazione già usato da ' + method.toUpperCase() + ' ' + route);
        }
      }
    }
    optional(result, 'operationId', identifier);
    optional(result, 'summary', title.value);
    optional(result, 'description', desc.value);
    if (obsolete.value) result.deprecated = obsolete.value === 'true';
    const names = readTags();
    if (names.length) result.tags = names;
    const hosts = readServers();
    if (hosts && !hosts.length && servers?.length !== 0) {
      throw Error('Aggiungi un server o seleziona la modalità di ereditarietà.');
    }
    optional(result, 'servers', hosts);
    optional(result, 'externalDocs', readDocs());
  }

  // Keep both drafts while switching between a local definition and a reference.
  function definition(panel, kind, title, original, render, absent = false) {
    const modes = { inline: 'Definizione locale', ref: 'Riferimento' };
    if (absent) modes.none = 'Assente';
    const initial = original?.$ref ? 'ref' : original !== undefined ? 'inline' : 'none';
    const mode = input(panel, 'Tipo di ' + title, initial, modes);
    const local = node(panel, 'fieldset');
    const readLocal = render(local, original?.$ref ? undefined : original);
    const refs = node(panel, 'fieldset');
    const options = { '': 'Seleziona un componente' };
    for (const key of Object.keys(api.components?.[kind] ?? {})) {
      options['#/components/' + kind + '/' + key] = key;
    }
    if (original?.$ref) options[original.$ref] ??= original.$ref;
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
      if (api.openapi?.startsWith('3.1.')) return schema31(box, value, advanced, dirty);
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

  function named(panel, kind, label, values, render) {
    const read = collection(panel, label, Object.entries(values ?? {}), (row, [key, data] = ['', {}]) => {
      const name = input(row, 'Nome ' + label, key);
      const entry = definition(row, kind, label, data, (box, value = {}) => render(box, value));
      return () => [name.value.trim(), entry()];
    });
    return () => {
      const pairs = read();
      if (kind === 'headers') unique(pairs.map(([k, v]) => [k.toLowerCase(), v]), 'Header');
      return pairs.length ? unique(pairs, 'Nome ' + label) : undefined;
    };
  }

  function examples(panel, single, multiple) {
    const box = section(panel, 'Esempi');
    const mode = input(box, 'Modalità esempi', single === undefined ? 'named' : 'single', {
      named: 'Esempi con nome', single: 'Esempio singolo'
    });
    const simple = node(box, 'fieldset');
    const readSingle = advanced(simple, { example: single === undefined ? '' : single }, true);
    const items = node(box, 'fieldset');
    const readMany = named(items, 'examples', 'esempio', multiple, (row, data) => {
      const { summary, description, externalValue, value, ...rest } = data;
      const title = input(row, 'Riepilogo esempio', summary);
      const desc = input(row, 'Descrizione esempio', description);
      const source = input(row, 'Origine esempio', externalValue !== undefined ? 'url' :
        value !== undefined || !Object.keys(data).length ? 'local' : 'none',
        { local: 'Valore locale', url: 'URL esterno', none: 'Solo descrizione' });
      const url = input(row, 'URL esempio', externalValue);
      const local = node(row, 'fieldset');
      const readValue = advanced(local, { value: value === undefined ? '' : value }, true);
      source.onchange = () => {
        url.parentElement.hidden = url.disabled = source.value !== 'url';
        local.hidden = local.disabled = source.value !== 'local';
      };
      source.onchange();
      return () => {
        const result = { ...rest };
        optional(result, 'summary', title.value);
        optional(result, 'description', desc.value);
        if (source.value === 'url') {
          if (!url.value.trim()) throw Error('Indica un URL per l’esempio.');
          result.externalValue = url.value.trim();
        }
        if (source.value === 'local') result.value = readValue().value;
        return result;
      };
    });
    mode.onchange = () => {
      simple.hidden = simple.disabled = mode.value !== 'single';
      items.hidden = items.disabled = mode.value !== 'named';
    };
    mode.onchange();
    return result => {
      if (mode.value === 'single') result.example = readSingle().example;
      else optional(result, 'examples', readMany());
    };
  }

  function headerForm(panel, data) {
    const { description, schema, example, examples: many, ...rest } = data;
    const desc = input(panel, 'Descrizione header', description);
    const readSchema = rest.content ? null : schemaForm(panel, schema);
    const writeExamples = examples(panel, example, many);
    const more = extra(panel, rest);
    return () => {
      const result = more();
      optional(result, 'description', desc.value);
      if (readSchema) result.schema = readSchema();
      writeExamples(result);
      return result;
    };
  }

  function linkForm(panel, data) {
    const { description, operationId, operationRef, parameters, ...rest } = data;
    const desc = input(panel, 'Descrizione link', description);
    const mode = input(panel, 'Destinazione link', operationRef ? 'operationRef' : 'operationId',
      { operationId: 'ID operazione', operationRef: 'Riferimento operazione' });
    const destination = input(panel, 'Operazione collegata', operationRef ?? operationId);
    const suggestions = node(panel, 'datalist');
    suggestions.id = 'operations-' + crypto.randomUUID();
    destination.setAttribute('list', suggestions.id);
    function suggest() {
      suggestions.replaceChildren();
      for (const [path, item] of Object.entries(api.paths ?? {})) {
        for (const method of methods) {
          if (!item[method]) continue;
          const ref = '#/paths/' + path.replaceAll('~', '~0').replaceAll('/', '~1') + '/' + method;
          const value = mode.value === 'operationId' ? item[method].operationId : ref;
          if (value) suggestions.append(new Option(method.toUpperCase() + ' ' + path, value));
        }
      }
    }
    suggest();
    mode.onchange = () => { destination.value = ''; suggest(); };
    const args = advanced(section(panel, 'Parametri link'), parameters ?? {});
    const more = extra(panel, rest);
    return () => {
      const result = more();
      if (!destination.value.trim()) throw Error('Indica la destinazione del link.');
      result[mode.value] = destination.value.trim();
      optional(result, 'description', desc.value);
      const values = args();
      if (Object.keys(values).length) result.parameters = values;
      return result;
    };
  }

  function callbackForm(panel, data) {
    const pairs = Object.entries(data);
    const extensions = pairs.filter(([key]) => key.startsWith('x-'));
    const read = collection(panel, 'espressione', pairs.length ? pairs.filter(([key]) => !key.startsWith('x-')) : [undefined],
      (row, [expression, item] = ['{$request.query.callbackUrl}', { post: { responses: { '204': { description: 'OK' } } } }]) => {
        const key = input(row, 'Espressione callback', expression);
        const first = methods.find(method => item[method]);
        const rest = { ...item };
        let build = () => ({});
        if (first) {
          delete rest[first];
          const method = input(row, 'Metodo callback', first, Object.fromEntries(methods.map(m => [m, m.toUpperCase()])));
          const { summary, ...operation } = item[first];
          const title = input(row, 'Riepilogo callback', summary);
          const readOperation = advanced(section(row, 'Operazione callback'), operation);
          build = () => {
            const result = readOperation();
            optional(result, 'summary', title.value);
            return { [method.value]: result };
          };
        }
        const more = extra(row, rest);
        return () => {
          const values = more();
          const primary = build();
          if (Object.keys(primary).some(k => Object.hasOwn(values, k))) throw Error('Metodo callback duplicato.');
          return [key.value.trim(), { ...values, ...primary }];
        };
      });
    return () => {
      const expressions = read();
      if (!expressions.length) throw Error('Aggiungi una espressione al callback.');
      return unique([...extensions, ...expressions], 'Espressione callback');
    };
  }

  function media(panel, content) {
    const read = collection(panel, 'formato', Object.entries(content ?? {}), (row, [mime, data] = ['application/json', { schema: { type: 'object' } }]) => {
      const name = input(row, 'Tipo di contenuto', mime);
      const { schema, example, examples: many, ...rest } = data;
      const readSchema = schemaForm(row, schema, true);
      const writeExamples = examples(row, example, many);
      const more = extra(row, rest);
      return () => {
        const result = more();
        writeExamples(result);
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

  function parameterEditor() {
    const params = collection(section(root, shared ? 'Parametri condivisi' : 'Parametri'), 'parametro', parameters ?? [], (row, data) =>
      definition(row, 'parameters', 'parametro', data ?? {}, (panel, value = {}) => {
        const { name, in: location, required, description, schema, example, examples: many, ...rest } = value;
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
        const writeExamples = examples(panel, example, many);
        const more = extra(panel, rest);
        return () => {
          const result = { ...more(), name: key.value.trim(), in: place.value };
          writeExamples(result);
          if (!result.name) throw Error('Indica il nome del parametro.');
          if (mandatory.value === 'true' || required !== undefined) result.required = mandatory.value === 'true';
          optional(result, 'description', desc.value);
          if (readSchema) result.schema = readSchema();
          return result;
        };
      }));

    return result => {
      const values = params();
      const seen = new Set();
      for (const param of values) {
        const resolved = param.$ref ? api.components?.parameters?.[param.$ref.split('/').at(-1)] : param;
        const id = resolved?.name ? JSON.stringify([resolved.in, resolved.name]) : param.$ref;
        if (seen.has(id)) throw Error('Parametro duplicato.');
        seen.add(id);
      }
      if (values.length) result.parameters = values;
    };
  }

  const writeParameters = parameterEditor();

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
        const { description, content, headers, links, ...rest } = value;
        const desc = input(panel, 'Descrizione risposta', description);
        const formats = media(panel, content);
        const readHeaders = named(section(panel, 'Header risposta'), 'headers', 'header', headers, headerForm);
        const readLinks = named(section(panel, 'Link risposta'), 'links', 'link', links, linkForm);
        const more = extra(panel, rest);
        return () => {
          const result = { ...more(), description: desc.value };
          optional(result, 'headers', readHeaders());
          optional(result, 'links', readLinks());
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

  const readCallbacks = named(section(root, 'Callback endpoint'), 'callbacks', 'callback', callbacks, callbackForm);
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
    for (const key of ['parameters', 'requestBody', 'responses', 'security', 'callbacks',
      'summary', 'operationId', 'description', 'deprecated', 'tags', 'servers', 'externalDocs']) {
      if (Object.hasOwn(result, key)) throw Error('Usa il modulo dedicato per ' + key);
    }
    metadata(result);
    optional(result, 'callbacks', readCallbacks());
    writeParameters(result);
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

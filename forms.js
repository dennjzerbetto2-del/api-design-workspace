import { operationForm } from './operation.js';
import { globalSections, globalForm, stageGlobal } from './globals.js';
import { parseDocument } from 'yaml';
import { methods, categories, records, stage, stagePath, template } from './models.js';

const byId = id => document.getElementById(id);
function element(tag, text, cls) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (cls) node.className = cls;
  return node;
}
function button(label, action) {
  const node = element('button', label);
  node.type = 'button';
  node.onclick = action;
  return node;
}
function options(select, choices) {
  for (const [value, label] of Object.entries(choices)) select.add(new Option(label, value));
}
const types = { string: 'Testo', number: 'Numero', boolean: 'Sì / No', object: 'Oggetto', array: 'Lista', null: 'Null', ref: 'Riferimento' };
const defaults = { string: '', number: 0, boolean: false, object: {}, array: [], null: null, ref: { $ref: '' } };

// Each control returns a reader. Values are collected only on confirmation.
function group(container, data, refs, dirty, fixed = false) {
  const list = Array.isArray(data);
  const rows = element('div');
  const readers = new Map();
  function append(key, value) {
    const field = element('div', undefined, 'field');
    const line = element('div', undefined, 'row');
    const name = element('input');
    name.value = key;
    name.placeholder = 'Nome campo';
    name.setAttribute('aria-label', 'Nome campo');
    name.required = true;
    name.readOnly = fixed;
    if (!list) line.append(name);
    const type = element('select');
    options(type, types);
    type.setAttribute('aria-label', 'Tipo di ' + key);
    type.value = value === null ? 'null' : Array.isArray(value) ? 'array'
      : typeof value === 'object' && typeof value.$ref === 'string' && Object.keys(value).length === 1
        ? 'ref' : typeof value;
    const remove = button('×', () => { readers.delete(field); field.remove(); dirty(); });
    remove.setAttribute('aria-label', 'Rimuovi ' + key);
    line.append(type);
    if (!fixed) line.append(remove);
    const body = element('div');
    field.append(line, body);
    rows.append(field);
    let read;
    function draw(initial) {
      body.replaceChildren();
      const kind = type.value;
      if (kind === 'array' || kind === 'object') {
        read = group(body, initial, refs, dirty);
        return;
      }
      if (kind === 'null') {
        read = () => null;
        return;
      }
      const input = element(kind === 'boolean' ? 'select' : kind === 'string' ? 'textarea' : 'input');
      input.setAttribute('aria-label', 'Valore ' + key);
      if (kind === 'boolean') options(input, { true: 'Sì', false: 'No' });
      if (kind === 'number') {
        input.type = 'number';
        input.step = 'any';
        input.required = true;
      }
      if (kind === 'ref') {
        input.setAttribute('list', refs.id);
        input.required = true;
        input.placeholder = 'Seleziona un componente';
      }
      input.value = kind === 'ref' ? initial.$ref : String(initial);
      if (kind === 'string') input.rows = initial.includes('\n') ? 4 : 1;
      body.append(input);
      read = () => {
        if (kind === 'number') return input.valueAsNumber;
        if (kind === 'boolean') return input.value === 'true';
        if (kind === 'ref') return { $ref: input.value };
        return input.value;
      };
    }
    name.oninput = () => {
      body.firstElementChild?.setAttribute('aria-label', 'Valore ' + name.value);
      type.setAttribute('aria-label', 'Tipo di ' + name.value);
    };
    type.onchange = () => { dirty(); draw(defaults[type.value]); };
    draw(value);
    readers.set(field, () => [name.value, read()]);
    return list ? type : name;
  }
  for (const [key, value] of Object.entries(data)) append(key, value);
  container.append(rows);
  if (!fixed) container.append(button(list ? '+ Elemento' : '+ Campo', () => {
    dirty();
    append(list ? String(readers.size) : '', '').focus();
  }));
  return () => {
    const pairs = [...readers.values()].map(read => read());
    if (list) return pairs.map(pair => pair[1]);
    if (new Set(pairs.map(pair => pair[0])).size !== pairs.length) throw Error('Nome campo duplicato.');
    return Object.fromEntries(pairs);
  };
}

export function initForms(editor, message) {
  const dialog = byId('forms');
  const category = byId('category');
  const status = byId('formStatus');
  const record = byId('record');
  const apply = byId('applyForms');
  const identifier = byId('identifier');
  const verb = byId('verb');
  const current = () => editor.specSelectors.specStr();
  let doc, original, path, read, pending, changed, section;
  const refs = element('datalist');
  refs.id = 'availableRefs';
  dialog.append(refs);
  options(category, { ...categories, sharedPaths: 'Percorsi condivisi', ...globalSections });
  options(verb, Object.fromEntries(methods.map(m => [m, m.toUpperCase()])));
  function dirty() {
    pending = true;
    status.textContent = 'Conferma la voce prima di applicare.';
  }
  record.oninput = dirty;
  function leave() {
    return !pending || confirm('Scartare le modifiche alla voce corrente?');
  }
  function show(selected = null) {
    section = category.value;
    path = selected;
    pending = false;
    apply.disabled = !changed;
    status.textContent = changed ? 'Bozza pronta. Applica e poi salva openapi.yaml.' : 'Conferma ogni voce per aggiungerla alla bozza.';
    const nav = byId('records');
    nav.replaceChildren();
    const global = Object.hasOwn(globalSections, section);
    byId('newItem').hidden = global;
    record.querySelector('.identity').hidden = global;
    identifier.disabled = global;
    const shared = section === 'sharedPaths';
    const api = doc.toJS();
    const entries = shared ? Object.entries(api.paths ?? {})
      .filter(([route, item]) => route.startsWith('/') && !item?.$ref)
      .map(([route]) => ({ label: route, path: ['paths', route] }))
      : global ? [] : records(doc, section);
    for (const item of entries) {
      const row = button(item.label, () => { if (leave()) show(item.path); });
      row.setAttribute('aria-current', JSON.stringify(path) === JSON.stringify(item.path));
      nav.append(row);
    }
    refs.replaceChildren();
    for (const [kind, entries] of Object.entries(api.components ?? {})) {
      for (const key of Object.keys(entries)) refs.append(new Option('#/components/' + kind + '/' + key));
    }
    const endpoint = section === 'paths';
    identifier.readOnly = shared && !!path;
    byId('formTitle').textContent = (path ? 'Modifica · ' : 'Nuovo · ') + (shared ? 'Percorso' : categories[section]);
    byId('methodLabel').hidden = !endpoint;
    byId('nameLabel').textContent = endpoint || shared ? 'Percorso' : 'Nome componente';
    identifier.value = path ? path[endpoint || shared ? 1 : 2] : '';
    identifier.placeholder = endpoint || shared ? '/projects' : 'Project';
    verb.value = path && endpoint ? path[2] : 'get';
    byId('deleteItem').hidden = !path;
    byId('deleteItem').textContent = shared ? 'Rimuovi impostazioni condivise' : 'Elimina voce';
    const content = byId('fields');
    content.replaceChildren();
    content.classList.remove('global-fields');
    record.scrollTop = 0;
    if (global) {
      byId('formTitle').textContent = globalSections[section];
      byId('deleteItem').hidden = section === 'info' || !doc.has(section);
      read = globalForm(content, section, api, (parent, value) => group(parent, value, refs, dirty), dirty);
      return;
    }
    const first = Object.values(api.paths ?? {}).flatMap(item => methods.map(m => item?.[m]?.operationId)).find(Boolean);
    const value = path ? path.reduce((obj, key) => obj[key], api) : shared ? {} : template(section, first);
    read = endpoint || shared
      ? operationForm(content, value, api, (panel, data, fixed) => group(panel, data, refs, dirty, fixed), dirty, path, shared)
      : group(content, value, refs, dirty);
    record.scrollTop = 0;
  }
  byId('visual').disabled = false;
  byId('visual').onclick = () => {
    original = current();
    doc = parseDocument(original);
    if (doc.errors.length) {
      message.textContent = 'Correggi lo YAML prima di aprire i moduli.';
      return;
    }
    category.value = 'paths';
    changed = false;
    show();
    dialog.showModal();
  };
  category.onchange = () => { if (leave()) show(); else category.value = section; };
  byId('newItem').onclick = () => { if (leave()) show(); };
  record.onsubmit = event => {
    event.preventDefault();
    try {
      if (Object.hasOwn(globalSections, section)) {
        doc = stageGlobal(doc, section, read());
        changed = true;
        show();
        return;
      }
      const key = identifier.value.trim();
      if (section === 'sharedPaths') {
        doc = stagePath(doc, key, read(), !path);
        changed = true;
        show(['paths', key]);
        return;
      }
      const endpoint = section === 'paths';
      if (endpoint ? !/^\/[^?#\s]*$/.test(key) : !/^[\w.-]+$/.test(key)) {
        throw Error(endpoint ? 'Usa un percorso che inizi con / e senza query.' : 'Usa lettere, numeri, punti, trattini o underscore.');
      }
      const next = endpoint ? ['paths', key, verb.value] : ['components', section, key];
      doc = stage(doc, path, next, read());
      changed = true;
      show(next);
    } catch (error) { status.textContent = error.message; }
  };
  byId('deleteItem').onclick = () => {
    if (section === 'sharedPaths') {
      if (!confirm('Rimuovere le impostazioni condivise di ' + path[1] + ' mantenendo tutti i metodi?')) return;
      doc = stagePath(doc, path[1], {});
      changed = true;
      show(path);
      return;
    }
    const label = path ? path.join(' / ') : globalSections[section];
    if (!confirm('Eliminare ' + label + '?')) return;
    doc = path ? stage(doc, path, null) : stageGlobal(doc, section, undefined);
    changed = true;
    show();
  };
  byId('closeForms').onclick = () => dialog.close();
  apply.onclick = async () => {
    if (pending) return dirty();
    const text = doc.toString({ lineWidth: 0 });
    dialog.inert = true;
    status.textContent = 'Verifica OpenAPI…';
    try {
      const response = await fetch('/validate', { method: 'POST', body: text });
      if (!dialog.open) return;
      if (!response.ok) throw Error('Contratto non valido. Controlla campi obbligatori e riferimenti.');
      if (original !== current()) throw Error('Editor modificato. Riapri i moduli.');
      editor.specActions.updateSpec(text);
      message.textContent = 'Modifiche da salvare';
      dialog.close();
    } catch (error) { status.textContent = error.message; }
    finally { dialog.inert = false; }
  };
  return dialog;
}

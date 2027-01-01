import { workspaceFetch as fetch } from './csrf-client.js';
import { schema31 } from './schema-form.js';
import { lookup, pointer, sharedRoutes } from './path-refs.js';
import { operationForm } from './operation.js';
import { globalSections, globalForm, stageGlobal } from './globals.js';
import { parseDocument } from 'yaml';
import { supportsPathItems, methods, categories, records, stage, stagePath, template, setReference, detach } from './models.js';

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

function pathItemForm(fields, value, api, advanced, dirty, path) {
  const routes = path ? sharedRoutes(api, path) : [];
  if (routes.length) fields.append(element('p', 'Le modifiche interessano ' + routes.join(', ')));
  if (Object.hasOwn(value, '$ref')) return advanced(fields, value);
  const shared = operationForm(fields, value, api, advanced, dirty, path, true);
  const extras = Object.entries(value).filter(([key]) =>
    !methods.includes(key) && !['summary', 'description', 'parameters', 'servers'].includes(key));
  const select = element('select');
  select.setAttribute('aria-label', 'Metodo da aggiungere');
  options(select, Object.fromEntries(methods.map(m => [m, m.toUpperCase()])));
  const entries = new Map();
  function refresh() {
    for (const option of select.options) option.disabled = entries.has(option.value);
    select.value = methods.find(m => !entries.has(m)) ?? '';
    add.disabled = !select.value;
  }
  function append(method, operation) {
    const panel = element('details');
    panel.open = !operation;
    panel.append(element('summary', method.toUpperCase()), button('Rimuovi ' + method.toUpperCase(), () => {
      entries.delete(method);
      panel.remove();
      refresh();
      dirty();
    }));
    fields.append(panel);
    entries.set(method, operationForm(panel, operation ?? template('paths'), api, advanced, dirty,
      path && [...path, method]));
    refresh();
  }
  const add = button('Aggiungi metodo', () => {
    append(select.value);
    dirty();
  });
  fields.append(element('h3', 'Operazioni'), select, add);
  for (const method of methods) if (value[method]) append(method, value[method]);
  return () => {
    const result = { ...Object.fromEntries(extras), ...shared() };
    const ids = new Set();
    for (const [method, read] of entries) {
      const operation = read();
      if (operation.operationId && ids.has(operation.operationId)) throw Error('ID operazione duplicato.');
      ids.add(operation.operationId);
      result[method] = operation;
    }
    return result;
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
  let doc, original, path, read, pending, changed, section, reference;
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
    status.textContent = changed ? 'Bozza pronta. Applica e poi salva la bozza.' : 'Conferma ogni voce per aggiungerla alla bozza.';
    const nav = byId('records');
    nav.replaceChildren();
    const global = Object.hasOwn(globalSections, section);
    byId('newItem').hidden = global;
    record.querySelector('.identity').hidden = global;
    identifier.disabled = global;
    const shared = section === 'sharedPaths';
    const api = doc.toJS();
    const entries = shared ? Object.entries(api.paths ?? {})
      .filter(([route]) => route.startsWith('/'))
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
    byId('formTitle').textContent = (path ? 'Modifica · ' : 'Nuovo · ') + (shared ? 'Percorso' : category.selectedOptions[0].text);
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
    reference = null;
    const item = (shared || endpoint) && path ? lookup(api, path[1]) : null;
    const ref = item && api.paths[path[1]].$ref;
    const panel = element('div', undefined, 'reference-panel');
    if (item?.keys) {
      const routes = sharedRoutes(api, item.keys);
      if (ref || routes.length > 1) {
        panel.append(element('p', 'Destinazione ' + pointer(item.keys)),
          element('p', 'Le modifiche interessano ' + routes.join(', ')));
      }
    }
    if (shared && (!path || ref)) {
      reference = element('input');
      reference.setAttribute('aria-label', 'Riferimento percorso');
      reference.placeholder = 'Lascia vuoto per un percorso locale';
      reference.value = ref || '';
      const choices = element('datalist');
      choices.id = 'pathTargets';
      reference.setAttribute('list', choices.id);
      for (const route of Object.keys(api.paths ?? {})) {
        if (route !== path?.[1] && route.startsWith('/')) choices.append(new Option(pointer(['paths', route])));
      }
      for (const key of Object.keys(api.components?.pathItems ?? {})) {
        choices.append(new Option(pointer(['components', 'pathItems', key])));
      }
      const label = element('label', 'Riferimento percorso');
      label.append(reference);
      panel.append(label, choices);
      if (path) {
        byId('deleteItem').textContent = 'Elimina riferimento';
        if (item.keys) panel.append(element('p', 'La copia assegna nuovi ID alle operazioni condivise.'), button('Crea copia indipendente', () => {
          if (!leave()) return;
          doc = detach(doc, path[1]);
          changed = true;
          show(path);
        }));
      }
    }
    if (panel.childNodes.length || item?.error) content.append(panel);
    if (item?.error) {
      panel.append(element('p', item.error));
      read = () => { throw Error(item.error); };
      return;
    }
    const fields = element('fieldset', undefined, 'path-fields');
    content.append(fields);
    if (reference) {
      reference.oninput = () => {
        fields.disabled = fields.hidden = reference.value.trim() !== (ref || '');
      };
    }
    const first = Object.values(api.paths ?? {}).flatMap(item => methods.map(m => item?.[m]?.operationId)).find(Boolean);
    const value = item ? (shared ? item.item : item.item[path[2]]) : path ? path.reduce((obj, key) => obj[key], api) : shared ? {} : template(section, first);
    const advanced = (panel, data, fixed) => group(panel, data, refs, dirty, fixed);
    if (section === 'schemas' && supportsPathItems(doc)) {
      read = schema31(fields, value, advanced, dirty);
      return;
    }
    if (section === 'pathItems') {
      read = pathItemForm(fields, value, api, advanced, dirty, path);
      return;
    }
    read = endpoint || shared
      ? operationForm(fields, value, api, advanced, dirty, endpoint && item ? [...item.keys, path[2]] : path, shared)
      : group(fields, value, refs, dirty);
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
    category.querySelector('option[value="pathItems"]')?.remove();
    if (supportsPathItems(doc)) category.add(new Option('Percorsi riutilizzabili', 'pathItems'));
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
        const ref = reference?.value.trim();
        if (reference && ref !== (path ? doc.getIn([...path, '$ref']) : '')) {
          if (!ref) throw Error('Per scollegare il riferimento usa Crea copia indipendente.');
          doc = setReference(doc, key, ref, !path);
        } else doc = stagePath(doc, key, read(), !path);
        changed = true;
        show(['paths', key]);
        return;
      }
      const endpoint = section === 'paths';
      if (endpoint ? !/^\/[^?#\s]*$/.test(key) : !/^[\w.-]+$/.test(key)) {
        throw Error(endpoint ? 'Usa un percorso che inizi con / e senza query.' : 'Usa lettere, numeri, punti, trattini o underscore.');
      }
      const next = endpoint ? ['paths', key, verb.value] : ['components', section, key];
      if (endpoint && key !== path?.[1] && doc.hasIn(['paths', key, '$ref']) &&
          !confirm('Modificare la definizione condivisa di ' + key + '?')) return;
      doc = stage(doc, path, next, read());
      changed = true;
      show(next);
    } catch (error) { status.textContent = error.message; }
  };
  byId('deleteItem').onclick = () => {
    if (section === 'sharedPaths') {
      if (doc.hasIn([...path, '$ref'])) {
        if (!confirm('Eliminare il riferimento ' + path[1] + ' mantenendo la destinazione?')) return;
        doc.deleteIn(path);
        changed = true;
        show();
        return;
      }
      if (!confirm('Rimuovere le impostazioni condivise di ' + path[1] + ' mantenendo tutti i metodi?')) return;
      doc = stagePath(doc, path[1], {});
      changed = true;
      show(path);
      return;
    }
    const label = path ? path.join(' / ') : globalSections[section];
    if (!confirm('Eliminare ' + label + '?')) return;
    try {
      doc = path ? stage(doc, path, null) : stageGlobal(doc, section, undefined);
    } catch (error) {
      status.textContent = error.message;
      return;
    }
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

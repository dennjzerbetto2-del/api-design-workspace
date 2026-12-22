export const globalSections = {
  info: 'Informazioni API', servers: 'Server', tags: 'Tag',
  security: 'Sicurezza globale', externalDocs: 'Documentazione esterna'
};

export function stageGlobal(doc, key, value) {
  const copy = doc.clone();
  if (value === undefined) {
    if (key === 'info') throw Error('Le informazioni API sono obbligatorie.');
    copy.delete(key);
  } else copy.set(key, copy.createNode(value));
  return copy;
}

export function securityRule(entries, anonymous) {
  if (anonymous) return {};
  if (!entries.length) throw Error('Seleziona uno schema o consenti esplicitamente l’accesso anonimo.');
  return Object.fromEntries(entries);
}

function node(tag, text) {
  const el = document.createElement(tag);
  if (text !== undefined) el.textContent = text;
  return el;
}

function control(parent, label, action) {
  const button = node('button', label);
  button.type = 'button';
  button.onclick = action;
  parent.append(button);
  return button;
}

function field(parent, title, initial = '', type = 'text') {
  const label = node('label', title);
  const input = node(type === 'textarea' ? 'textarea' : 'input');
  if (type !== 'textarea') input.type = type;
  if (type === 'checkbox') input.checked = !!initial;
  else input.value = initial;
  label.append(input);
  parent.append(label);
  return input;
}

function requirement(parent, data, schemes, fresh, dirty) {
  const anonymous = field(parent, 'Accesso anonimo', !fresh && !Object.keys(data).length, 'checkbox');
  const box = node('fieldset');
  box.append(node('legend', 'Schemi richiesti insieme'));
  parent.append(box);
  const choices = [];
  for (const name of new Set([...Object.keys(schemes), ...Object.keys(data)])) {
    const scheme = schemes[name];
    const checked = field(box, name + (scheme ? '' : ' (mancante)'), Object.hasOwn(data, name), 'checkbox');
    const scopes = field(box, 'Scope di ' + name + ' (uno per riga)', (data[name] ?? []).join('\n'), 'textarea');
    const sync = () => {
      scopes.parentElement.hidden = !checked.checked ||
        !(scheme?.$ref || ['oauth2', 'openIdConnect'].includes(scheme?.type) || data[name]?.length);
    };
    checked.onchange = sync;
    sync();
    choices.push({ name, checked, scopes });
  }
  if (!choices.length) box.append(node('p', 'Crea prima uno schema nella categoria Sicurezza.'));
  anonymous.onchange = () => { box.disabled = anonymous.checked; dirty(); };
  box.disabled = anonymous.checked;
  return () => securityRule(choices.filter(c => c.checked.checked).map(c => [
    c.name, c.scopes.value.split('\n').map(s => s.trim()).filter(Boolean)
  ]), anonymous.checked);
}

export function globalForm(container, section, api, advanced, dirty, tagChoices) {
  const source = api[section];
  const info = section === 'info';
  const security = section === 'security';
  const servers = section === 'servers';
  const title = security ? 'alternativa' : servers ? 'server' : 'tag';
  container.classList.add('global-fields');

  function details(parent, data, spec) {
    const extra = { ...data };
    const inputs = spec.map(([key, label, required]) => {
      delete extra[key];
      const input = field(parent, label, data[key], key === 'description' ? 'textarea' : 'text');
      input.required = !!required;
      return { key, input, required };
    });
    const panel = node('details');
    panel.append(node('summary', 'Altri campi'));
    parent.append(panel);
    const readExtra = advanced(panel, extra);
    return () => {
      const result = readExtra();
      for (const { key, input, required } of inputs) {
        if (Object.hasOwn(result, key)) throw Error('Campo duplicato: ' + key);
        if (required && !input.value.trim()) throw Error('Compila il campo ' + key);
        if (input.value || data[key] === '' && !required) result[key] = input.value;
      }
      return result;
    };
  }

  if (info || section === 'externalDocs') {
    return details(container, source ?? {}, info ? [
      ...(api.openapi?.startsWith('3.1.') ? [['summary', 'Riepilogo API']] : []),
      ['title', 'Titolo API', true], ['version', 'Versione API', true],
      ['description', 'Descrizione'], ['termsOfService', 'Termini di servizio']
    ] : [['url', 'URL documentazione', true], ['description', 'Descrizione']]);
  }

  if (security) container.append(node('p', 'Ogni alternativa è sufficiente. Una lista vuota non richiede autenticazione.'));
  if (tagChoices) {
    const suggestions = node('datalist');
    suggestions.id = 'operationTags';
    for (const tag of tagChoices) suggestions.append(new Option(tag.name));
    container.append(suggestions);
  }
  const list = node('div');
  container.append(list);
  const readers = new Map();
  function append(data, fresh) {
    const card = node('section');
    card.className = 'field';
    list.append(card);
    const actions = node('div');
    actions.className = 'row';
    card.append(actions);
    control(actions, '↑', () => {
      if (card.previousElementSibling) { list.insertBefore(card, card.previousElementSibling); dirty(); }
    }).setAttribute('aria-label', 'Sposta su');
    control(actions, '↓', () => {
      if (card.nextElementSibling) { list.insertBefore(card.nextElementSibling, card); dirty(); }
    }).setAttribute('aria-label', 'Sposta giù');
    control(actions, 'Rimuovi ' + title, () => { card.remove(); readers.delete(card); dirty(); });
    if (tagChoices) {
      const input = field(card, 'Tag endpoint', fresh ? '' : data);
      input.setAttribute('list', 'operationTags');
      input.required = true;
      readers.set(card, () => input.value.trim());
      return;
    }
    const read = security
      ? requirement(card, data, api.components?.securitySchemes ?? {}, fresh, dirty)
      : details(card, data, [
        servers ? ['url', 'URL server', true] : ['name', 'Nome tag', true],
        ['description', 'Descrizione']
      ]);
    readers.set(card, read);
  }
  for (const item of source ?? []) append(item, false);
  control(container, '+ Aggiungi ' + title, () => { append({}, true); dirty(); });
  return () => {
    const values = Array.from(list.children, card => readers.get(card)());
    if (tagChoices && values.includes('')) throw Error('Indica il nome del tag.');
    if (section === 'tags' && new Set(tagChoices ? values : values.map(v => v.name)).size !== values.length) {
      throw Error('I nomi dei tag devono essere univoci.');
    }
    return values;
  };
}

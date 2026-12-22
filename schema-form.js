function add(parent, tag, title) {
  const node = document.createElement(tag);
  if (title !== undefined) node.textContent = title;
  parent.append(node);
  return node;
}

function panel(parent, title) {
  const box = add(parent, 'details');
  add(box, 'summary', title);
  return box;
}

function field(parent, title, value = '', type = 'text') {
  const label = add(parent, 'label', title);
  const control = add(label, type === 'textarea' ? 'textarea' : 'input');
  if (type !== 'textarea') control.type = type;
  control.setAttribute('aria-label', title);
  control.value = value;
  return control;
}

// Each nested editor owns its keywords. Unknown vocabularies remain editable.
export function schema31(parent, schema, advanced, dirty) {
  const root = add(parent, 'div');
  root.className = 'global-fields schema31';
  if (typeof schema === 'boolean') {
    const allow = field(root, 'Accetta qualsiasi valore', '', 'checkbox');
    allow.checked = schema;
    return () => allow.checked;
  }
  const rest = { ...schema };
  const writes = [];
  function own(key, read) {
    delete rest[key];
    writes.push(result => {
      if (Object.hasOwn(result, key)) throw Error('Campo duplicato · ' + key);
      const value = read();
      if (value !== undefined) result[key] = value;
    });
  }
  const types = add(root, 'fieldset');
  add(types, 'legend', 'Tipi consentiti · nessuna selezione per tipo libero');
  const initial = [schema.type].flat().filter(Boolean);
  const checks = ['string','integer','number','boolean','object','array','null'].map(type => {
    const input = field(types, type, '', 'checkbox');
    input.checked = initial.includes(type);
    return [type, input];
  });
  own('type', () => {
    const selected = checks.filter(([,input]) => input.checked).map(([type]) => type);
    if (initial.length === selected.length && initial.every(type => selected.includes(type))) return schema.type;
    return selected.length > 1 ? selected : selected[0];
  });
  const constraints = panel(root, 'Vincoli e riferimento');
  for (const [key,label] of Object.entries({
    title: 'Titolo schema', description: 'Descrizione schema', format: 'Formato', pattern: 'Espressione regolare',
    $ref: 'Riferimento schema', minimum: 'Minimo', maximum: 'Massimo', minLength: 'Lunghezza minima',
    maxLength: 'Lunghezza massima', minItems: 'Elementi minimi', maxItems: 'Elementi massimi'
  })) {
    const numeric = /^(min|max)/.test(key);
    const input = field(constraints, label, schema[key], numeric ? 'number' : key === 'description' ? 'textarea' : 'text');
    if (numeric) input.step = 'any';
    if (key === '$ref') input.setAttribute('list', 'availableRefs');
    own(key, () => input.value === '' ? (schema[key] === '' ? '' : undefined) : numeric ? input.valueAsNumber : input.value);
  }
  for (const [key,title,empty] of [
    ['const','Valore costante',''], ['enum','Valori ammessi',[]],
    ['examples','Esempi multipli',[]], ['x-examples','Esempi proprietari',{}]
  ]) {
    const area = panel(root, title + ' · ' + key);
    const enabled = field(area, 'Usa ' + key, '', 'checkbox');
    enabled.checked = Object.hasOwn(schema,key);
    const box = add(area,'fieldset');
    let read;
    function sync() {
      box.hidden = box.disabled = !enabled.checked;
      if (enabled.checked && !read) {
        const value = Object.hasOwn(schema,key) ? schema[key] : empty;
        // Keep the type selector for constants and nonstandard extension values.
        const wrapped = key === 'const' || key === 'x-examples' && (!value || typeof value !== 'object');
        const collect = advanced(box, wrapped ? { [key]: value } : value, wrapped);
        read = () => wrapped ? collect()[key] : collect();
      }
    }
    enabled.onchange = sync;
    sync();
    own(key, () => enabled.checked ? read() : undefined);
  }

  const children = panel(root, 'Proprietà · ' + Object.keys(schema.properties ?? {}).length);
  children.open = !!schema.properties;
  const rows = new Map();
  function button(parent, title, click) {
    const control = add(parent,'button',title);
    control.type = 'button';
    control.onclick = () => { dirty(); click(); };
  }
  function property(name, value, fresh = false) {
    const row = panel(children, name || 'Nuova proprietà');
    row.className = 'field';
    const key = field(row,'Nome proprietà',name);
    key.required = true;
    const required = field(row,'Obbligatoria','', 'checkbox');
    required.checked = schema.required?.includes(name) ?? false;
    const read = schema31(row, value, advanced, dirty);
    rows.set(row, { key, required, read });
    button(row,'Elimina proprietà', () => { rows.delete(row); row.remove(); });
    row.open = fresh;
  }
  for (const [name,value] of Object.entries(schema.properties ?? {})) property(name,value);
  button(children, 'Aggiungi proprietà', () => property('', { type: 'string' }, true));
  own('properties', () => {
    const pairs = [...rows.values()].map(({key,read}) => [key.value,read()]);
    if (new Set(pairs.map(([name]) => name)).size !== pairs.length) throw Error('Proprietà duplicata.');
    return pairs.length || schema.properties ? Object.fromEntries(pairs) : undefined;
  });
  own('required', () => {
    const names = new Set((schema.required ?? []).filter(k => !Object.hasOwn(schema.properties ?? {},k)));
    for (const {key,required} of rows.values()) if (required.checked) names.add(key.value);
    const ordered = (schema.required ?? []).filter(k => names.delete(k));
    const result = [...ordered,...names];
    return result.length || schema.required?.length === 0 ? result : undefined;
  });
  const items = panel(root,'Schema degli elementi · items');
  const enabled = field(items,'Definisci elementi','', 'checkbox');
  enabled.checked = Object.hasOwn(schema,'items');
  const box = add(items,'fieldset');
  let readItem;
  function sync() {
    box.hidden = box.disabled = !enabled.checked;
    if (enabled.checked && !readItem) readItem = schema31(box, schema.items ?? {}, advanced, dirty);
  }
  enabled.onchange = sync;
  sync();
  own('items', () => enabled.checked ? readItem() : undefined);
  const other = advanced(panel(root,'Altri campi JSON Schema'), rest);
  return () => {
    const result = other();
    for (const write of writes) write(result);
    return result;
  };
}

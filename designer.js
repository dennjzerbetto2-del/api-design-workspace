import { parseDocument, parse, stringify, isMap, isSeq } from 'yaml';
import { locate, change } from './sections.js';

export function initDesigner(editor, message) {
  const ui = id => document.getElementById(id);
  const dialog = ui('designer');
  const current = () => editor.specSelectors.specStr();
  let doc, original, path, adding, pending, changed;

  function renderTree() {
    const tree = ui('tree');
    tree.replaceChildren();
    const filter = ui('filter').value.toLowerCase();
    function visit(node, keys) {
      const label = String(keys.at(-1) ?? 'OpenAPI');
      if (!filter || keys.join(' / ').toLowerCase().includes(filter)) {
        const button = document.createElement('button');
        button.textContent = label;
        button.style.paddingLeft = 8 + keys.length * 13 + 'px';
        button.setAttribute('aria-current', JSON.stringify(keys) === JSON.stringify(path));
        button.onclick = () => {
          if (!pending || confirm('Scartare le modifiche alla voce corrente?')) select(keys);
        };
        tree.append(button);
      }
      if (isMap(node)) {
        for (const pair of node.items) visit(pair.value, [...keys, String(pair.key)]);
      } else if (isSeq(node)) {
        node.items.forEach((item, index) => visit(item, [...keys, index]));
      }
    }
    visit(doc.contents, []);
  }

  function select(keys, create = false) {
    path = keys;
    adding = create;
    pending = false;
    const node = locate(doc, path);
    const collection = isMap(node) || isSeq(node);
    ui('feedback').textContent = '';
    ui('trail').textContent = ['OpenAPI', ...keys].join(' / ');
    ui('entry').textContent = create ? 'Nuova voce' : String(keys.at(-1) ?? 'Contratto');
    ui('add').hidden = !collection || create;
    ui('remove').hidden = !keys.length || create;
    ui('keyLabel').hidden = !create || !isMap(node);
    ui('key').value = '';
    ui('edit').hidden = !create && !keys.length;
    const plain = !create && !collection && typeof node?.value === 'string';
    ui('format').textContent = plain ? 'Testo' : 'Valore YAML';
    ui('value').value = create ? '' : plain ? node.value : stringify(node).trimEnd();
    ui('apply').disabled = !changed;
    renderTree();
  }

  ui('design').disabled = false;
  ui('design').onclick = () => {
    original = current();
    doc = parseDocument(original);
    if (doc.errors.length) {
      message.textContent = 'Correggi lo YAML prima di aprire la struttura.';
      return;
    }
    changed = false;
    ui('filter').value = '';
    select([]);
    dialog.showModal();
  };
  ui('filter').oninput = renderTree;
  ui('edit').oninput = () => { pending = true; };
  ui('add').onclick = () => {
    if (!pending || confirm('Scartare le modifiche alla voce corrente?')) select(path, true);
  };
  ui('reset').onclick = () => select(path);
  ui('edit').onsubmit = event => {
    event.preventDefault();
    try {
      const parent = locate(doc, path);
      const key = isSeq(parent) ? parent.items.length : ui('key').value.trim();
      if (adding && key === '') throw Error('Inserisci la chiave.');
      const next = adding ? [...path, key] : path;
      const raw = ui('value').value;
      const value = ui('format').textContent === 'Testo' ? raw : parse(raw);
      change(doc, { action: adding ? 'add' : 'replace', path: next, value });
      changed = true;
      select(next);
    } catch (error) {
      ui('feedback').textContent = error.message;
    }
  };
  ui('remove').onclick = () => {
    if (!confirm('Eliminare ' + path.join(' / ') + '?')) return;
    change(doc, { action: 'remove', path });
    changed = true;
    select(path.slice(0, -1));
  };
  ui('cancel').onclick = () => dialog.close();
  ui('apply').onclick = () => {
    if (pending) {
      ui('feedback').textContent = 'Conferma o ripristina la voce corrente.';
      return;
    }
    if (original !== current()) {
      ui('feedback').textContent = 'Editor modificato. Riapri la struttura.';
      return;
    }
    editor.specActions.updateSpec(doc.toString({ lineWidth: 0 }));
    message.textContent = 'Modifiche da salvare';
    dialog.close();
  };
  return dialog;
}

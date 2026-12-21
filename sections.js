import { isMap, isSeq } from 'yaml';

export function locate(doc, path) {
  let node = doc.contents;
  for (const key of path) {
    checkKey(node, key);
    if (!node.has(key)) throw Error('Missing entry: ' + key);
    node = node.get(key, true);
  }
  return node;
}

function checkKey(node, key) {
  if (isMap(node) && typeof key === 'string') return;
  if (isSeq(node) && Number.isSafeInteger(key) && key >= 0) return;
  throw Error('Use string keys for maps and numeric indexes for lists');
}

export function change(doc, { action, path, value }) {
  if (!path.length) throw Error('A non-empty path is required');
  const parent = locate(doc, path.slice(0, -1));
  const key = path.at(-1);
  checkKey(parent, key);
  if (action === 'add') {
    if (parent.has(key)) throw Error('Entry already exists');
    if (isSeq(parent) && key !== parent.items.length) throw Error('Append at the end of the list');
  } else if (!parent.has(key)) throw Error('Entry not found');
  if (action === 'remove') {
    parent.delete(key);
  } else {
    if (value === undefined) throw Error('A value is required');
    parent.set(key, doc.createNode(value));
  }
}

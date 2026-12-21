import { isMap, isSeq } from 'yaml';

export function locate(doc, path) {
  let node = doc.contents;
  for (const segment of path) {
    const key = resolveKey(node, segment);
    if (!node.has(key)) throw Error('Missing entry: ' + key);
    node = node.get(key, true);
  }
  return node;
}

function resolveKey(node, key) {
  if (isMap(node) && typeof key === 'string') {
    // YAML may parse unquoted HTTP status codes as numeric keys.
    if (node.has(key)) return key;
    const match = node.items.find(pair => String(pair.key) === key);
    return match ? match.key.value : key;
  }
  if (isSeq(node) && Number.isSafeInteger(key) && key >= 0) return key;
  throw Error('Use string keys for maps and numeric indexes for lists');
}

export function change(doc, { action, path, value }) {
  if (!path.length) throw Error('A non-empty path is required');
  const parent = locate(doc, path.slice(0, -1));
  const key = resolveKey(parent, path.at(-1));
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

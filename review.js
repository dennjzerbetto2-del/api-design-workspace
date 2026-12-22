import Ajv from 'ajv/dist/2020.js';
import formats from 'ajv-formats';
import { isDeepStrictEqual } from 'node:util';
import { load, JSON_SCHEMA } from 'js-yaml';
import { pointer } from './path-refs.js';

const map = (obj, fn) => Object.entries(obj ?? {}).forEach(([key, value]) => fn(value, key));
const methods = ['get','post','put','patch','delete','options','head','trace'];
const parse = text => load(text, { schema: JSON_SCHEMA });

export function compare(before, after) {
  const changes = [];
  function visit(a, b, path) {
    if (isDeepStrictEqual(a, b)) return;
    if ([a,b].every(v => v && typeof v === 'object' && !Array.isArray(v))) {
      for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
        visit(Object.hasOwn(a,key) ? a[key] : undefined, Object.hasOwn(b,key) ? b[key] : undefined, [...path,key]);
      }
      return;
    }
    const key = path.at(-1);
    const kind = a === undefined ? 'Aggiunta' : b === undefined ? 'Rimozione' : 'Modifica';
    const risk = (b === undefined && (path.length === 2 && path[0] === 'paths' ||
      methods.includes(key) || ['schemas','properties','responses','parameters'].includes(path.at(-2)))) ||
      ['type','const','$ref','security','pattern','minimum','maximum','maxLength','minLength','parameters'].includes(key) ||
      (key === 'required' && (b === true || Array.isArray(b) && b.some(v => !a?.includes(v)))) ||
      (key === 'enum' && (a === undefined || Array.isArray(a) && b && a.some(v => !b.includes(v))));
    const short = v => v === undefined ? '—' : JSON.stringify(v).slice(0,160);
    changes.push({ path: pointer(path), kind, risk: !!risk, before: short(a), after: short(b) });
  }
  visit(before, after, []);
  return changes;
}

export function review(text, previous) {
  const doc = parse(text);
  const warnings = [], edges = [], seen = new WeakSet();
  let checked = 0;
  const ajv = formats(new Ajv({ strict: false, validateFormats: true, ownProperties: true, addUsedSchema: false }));
  const schemas = doc.components?.schemas ?? {};
  function check(schema, entries, path) {
    if (!entries.length) return;
    try {
      // Retain the component namespace for local references and recursive schemas.
      const validate = ajv.compile({ components: { schemas }, allOf: [schema] });
      for (const [label, value] of entries) {
        checked++;
        if (!validate(value)) {
          const error = validate.errors[0];
          warnings.push(pointer([...path,...label]) + error.instancePath + ' · ' + error.message);
        }
      }
    } catch (error) {
      warnings.push(pointer(path) + ' · Verifica non disponibile · ' + error.message.slice(0,180));
    }
  }
  function inspect(schema, path) {
    if (!schema || typeof schema !== 'object' || seen.has(schema)) return;
    seen.add(schema);
    if (typeof schema.$ref === 'string') edges.push({ from: pointer(path), to: schema.$ref });
    const samples = [];
    if ('example' in schema) samples.push([['example'],schema.example]);
    if (Array.isArray(schema.examples)) schema.examples.forEach((v,i) => samples.push([['examples',String(i)],v]));
    map(schema['x-examples'], (v,k) => samples.push([['x-examples',k],v]));
    if (doc.openapi.startsWith('3.1.')) {
      try {
        if (!ajv.validateSchema(schema)) warnings.push(pointer(path) + ' · ' + ajv.errorsText());
      } catch {
        warnings.push(pointer(path) + ' · Dialetto da verificare manualmente');
      }
    }
    check(schema, samples, path);
    for (const key of ['properties','patternProperties','$defs','dependentSchemas','oneOf','allOf','anyOf','prefixItems']) {
      map(schema[key], (v,k) => inspect(v,[...path,key,k]));
    }
    for (const key of ['items','contains','not','if','then','else','additionalProperties','unevaluatedProperties']) {
      inspect(schema[key], [...path,key]);
    }
  }
  map(schemas,(v,k) => inspect(v,['components','schemas',k]));
  function walk(node, path) {
    if (!node || typeof node !== 'object' || seen.has(node)) return;
    seen.add(node);
    if (Object.hasOwn(node,'schema')) {
      inspect(node.schema,[...path,'schema']);
      const samples = [];
      if (Object.hasOwn(node,'example')) samples.push([['example'],node.example]);
      map(node.examples, (ex,k) => {
        if (ex?.$ref?.startsWith('#/components/examples/')) ex = doc.components?.examples?.[ex.$ref.split('/').pop()];
        if (ex && Object.hasOwn(ex,'value')) samples.push([['examples',k,'value'],ex.value]);
      });
      check(node.schema,samples,path);
    }
    map(node,(v,k) => {
      if (!['schema','example','examples','value','schemas'].includes(k) && !k.startsWith('x-')) walk(v,[...path,k]);
    });
  }
  walk(doc,[]);
  if (doc.info.termsOfService === '') warnings.push('info.termsOfService vuoto');
  if (doc.info.contact?.url && !URL.canParse(doc.info.contact.url)) warnings.push('info.contact.url senza URL assoluto');
  if (!Object.keys(doc.components?.securitySchemes ?? {}).length) warnings.push('Nessuno schema di sicurezza dichiarato');
  const params = new Map();
  for (const route of Object.keys(doc.paths ?? {})) {
    for (const [,name] of route.matchAll(/\{([^}]+)\}/g)) {
      const other = params.get(name.toLowerCase());
      if (other && name !== other) warnings.push('Maiuscole nei parametri · ' + other + ' / ' + name);
      params.set(name.toLowerCase(),name);
    }
  }
  return { checked, warnings, edges, changes: previous ? compare(parse(previous),doc) : [] };
}

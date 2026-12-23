import { toolContext } from './audit.js';
import { operations } from './identities.js';
import { scoped, administrators, roles } from './permissions.js';
import { target as pathTarget, lookup, sharedRoutes } from './path-refs.js';
import { locate, change } from './sections.js';
import { parseDocument, isMap, stringify } from 'yaml';
import { z } from 'zod';
import { openCatalog, filename, namespacePattern } from './catalog.js';
import { validateContract } from './contract.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

export function createServer(store, env = process.env, principal = 'stdio:local', generation) {
  const catalog = scoped(store, principal, administrators(env), generation, principal === 'stdio:local' ? 'MCP stdio' : 'MCP HTTP');
  const apiFile = z.string().regex(filename).optional().describe('Draft filename from list_apis, default openapi.yaml');
  const server = new McpServer({ name: 'api-design-workspace', version: '0.1.0' });

  function register(name, options, handler) {
    return server.registerTool(name, options, (...args) => toolContext.run(name, async () => {
      if (options.inputSchema?.apiFile !== apiFile) return handler(...args);
      return handler({ ...args[0], apiFile: args[0].apiFile ?? await catalog.defaultPath() });
    }));
  }

  function tool(name, description, run) {
    register(name, { description, inputSchema: { apiFile }, annotations: { readOnlyHint: true } }, async ({ apiFile }) => ({
      content: [{ type: 'text', text: await run(apiFile) }]
    }));
  }

  register('list_apis', {
    description: 'List available YAML drafts for apiFile', annotations: { readOnlyHint: true }
  }, async () => ({ content: [{ type: 'text', text: JSON.stringify(await catalog.list()) }] }));

  const namedApi = z.string().regex(filename).describe('YAML filename, optionally prefixed with a namespace, e.g. Provisioning/orders.yaml');
  const writeNew = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };

  function jsonResult(value) {
    return { content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value };
  }

  for (const [action, [kind, operation]] of Object.entries(operations)) {
    const name = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/);
    const inputSchema = operation === 'list' ? {} : operation === 'create' ? { name }
      : { subject: z.string().startsWith(kind + ':'),
        ...(operation === 'update' ? { name: name.optional(), enabled: z.boolean().optional() } : {}) };
    const issue = ['create','rotate'].includes(operation);
    register(action, {
      description: action.replaceAll('_', ' ') + '. Global administrators only.' +
        (issue ? ' Returns the new secret once. Only call on explicit request.' : ''),
      inputSchema, annotations: { readOnlyHint: operation === 'list', destructiveHint: !['create','list'].includes(operation) }
    }, async args => jsonResult(await catalog.directory(action, args)));
  }

  const space = z.string().regex(namespacePattern);
  register('my_permissions', {
    description: 'Current verified identity and visible namespace roles.', annotations: { readOnlyHint: true }
  }, async () => jsonResult((await catalog.repository()).access));
  const namespace = z.union([space, z.literal('')]).describe('Namespace or empty string for root');
  register('list_audit_log', {
    description: 'List audit events newest first. Filter by actor, namespace, current apiFile or permanent apiId. Use next as before.',
    annotations: { readOnlyHint: true },
    inputSchema: {
      actor: z.string().optional(), namespace: namespace.optional(), apiFile: namedApi.optional(),
      apiId: z.string().optional(), before: z.number().int().positive().optional(),
      limit: z.number().int().min(1).max(100).optional()
    }
  }, async args => jsonResult(await catalog.audit(args)));
  const subject = z.string().min(1).max(512);
  for (const [action, fields] of [
    ['list', {}], ['set', { subject, role: z.enum(roles) }], ['revoke', { subject }]
  ]) {
    register(action + '_namespace_roles', {
      description: action + ' namespace role assignments. Requires namespace administrator.',
      inputSchema: { namespace, ...fields },
      annotations: { readOnlyHint: action === 'list', destructiveHint: action !== 'list' }
    }, async ({ namespace, ...args }) => jsonResult(await catalog.permissions(action, { space: namespace, ...args })));
  }
  const description = z.string().max(500);
  register('list_namespaces', {
    description: 'List named namespaces including empty ones, descriptions and API counts.',
    annotations: { readOnlyHint: true }
  }, async () => jsonResult({ namespaces: await catalog.namespaces() }));

  function namespaceTool(action, label, inputSchema) {
    register(action, {
      description: label, inputSchema, annotations: { ...writeNew, destructiveHint: action !== 'create_namespace' }
    }, async args => jsonResult(await catalog.manage(action, args)));
  }
  namespaceTool('create_namespace', 'Create an empty namespace.', { name: space, description: description.optional() });
  namespaceTool('update_namespace', 'Set the namespace description.', { name: space, description });
  namespaceTool('rename_namespace', 'Rename a namespace and update its API paths.', { name: space, newName: space });
  namespaceTool('delete_namespace', 'Remove an empty namespace.', { name: space });
  namespaceTool('move_api', 'Move a draft and its history, retaining published URLs.', {
    apiFile: namedApi, destination: z.union([space, z.literal('')]).describe('Existing namespace or empty string for root')
  });

  async function newDraft(apiFile, yaml) {
    const tag = await catalog.create(apiFile, yaml);
    return jsonResult({ apiFile, revision: tag.slice(1, -1) });
  }

  register('create_api', {
    description: 'Create a new empty OpenAPI 3.1 draft. Does not publish or overwrite.',
    annotations: writeNew,
    inputSchema: {
      apiFile: namedApi, title: z.string().trim().min(1).optional(),
      version: z.string().trim().min(1).default('1.0.0').describe('OpenAPI info.version')
    }
  }, ({ apiFile, title, version }) => newDraft(apiFile, stringify({
    openapi: '3.1.0', info: { title: title ?? apiFile.split('/').at(-1).replace(/\.ya?ml$/, ''), version }, paths: {}
  })));

  register('import_api', {
    description: 'Import complete YAML text into a new draft. Does not publish or overwrite.',
    annotations: writeNew,
    inputSchema: { apiFile: namedApi, yaml: z.string().min(1) }
  }, ({ apiFile, yaml }) => newDraft(apiFile, yaml));

  function publication(apiFile, row) {
    return { apiFile, version: row.version, created: row.created.replace(' ', 'T') + 'Z',
      url: (env.WEB_ORIGIN || 'http://127.0.0.1:8080') + '/published/' + encodeURIComponent(row.id) + '/' + row.version + '.yaml' };
  }

  register('publish_api', {
    description: 'Publish an immutable local snapshot of the exact saved draft revision. Only publish on explicit request.',
    annotations: writeNew,
    inputSchema: { apiFile: namedApi, revision: z.string().regex(/^[a-f0-9]{64}$/) }
  }, async ({ apiFile, revision }) => {
    const row = await catalog.publish(apiFile, '"' + revision + '"');
    return jsonResult(publication(apiFile, row));
  });

  const sequence = z.number().int().positive().max(2147483647);
  register('list_revisions', {
    description: 'List saved draft revisions newest first. Use next as before. Independent of published versions.',
    annotations: { readOnlyHint: true },
    inputSchema: { apiFile, before: sequence.optional(), limit: z.number().int().min(1).max(100).optional() }
  }, async ({ apiFile, before, limit }) => jsonResult(await catalog.revisions(apiFile, before, limit)));
  register('read_revision', {
    description: 'Read the original YAML of a numbered draft revision.',
    annotations: { readOnlyHint: true }, inputSchema: { apiFile, number: sequence }
  }, async ({ apiFile, number }) => {
    const { yaml, revision } = await catalog.revision(apiFile, number);
    return { content: [{ type: 'text', text: yaml }], structuredContent: { apiFile, number, revision } };
  });
  register('compare_revisions', {
    description: 'Compare two draft revisions by number, returning structural changes and exact YAML line blocks.',
    annotations: { readOnlyHint: true }, inputSchema: { apiFile, from: sequence, to: sequence }
  }, async ({ apiFile, from, to }) => jsonResult(await catalog.compare(apiFile, from, to)));
  register('restore_revision', {
    description: 'Restore a numbered revision as a new draft without publishing. Requires the current revision from read_openapi. Only on explicit request.',
    annotations: { ...writeNew, destructiveHint: true },
    inputSchema: { apiFile: namedApi, number: sequence, revision: z.string().regex(/^[a-f0-9]{64}$/) }
  }, async ({ apiFile, number, revision }) => jsonResult(await catalog.restore(apiFile, number, '"' + revision + '"')));

  register('list_versions', {
    description: 'List immutable local publications newest first. URLs require the GUI server.',
    annotations: { readOnlyHint: true },
    inputSchema: { apiFile }
  }, async ({ apiFile }) => {
    await catalog.read(apiFile);
    return jsonResult({ versions: (await catalog.history(apiFile)).map(row => publication(apiFile, row)) });
  });

  register('read_version', {
    description: 'Read the exact published YAML by publication number, independent of the current draft.',
    annotations: { readOnlyHint: true },
    inputSchema: { apiFile, version: z.number().int().positive() }
  }, async ({ apiFile, version }) => ({
    content: [{ type: 'text', text: await catalog.release(apiFile, version) }],
    structuredContent: { apiFile, version }
  }));

  register('read_openapi', {
    inputSchema: { apiFile },
    description: 'Read YAML and its revision for save_openapi',
    annotations: { readOnlyHint: true }
  }, async ({ apiFile }) => {
    const { yaml: text, tag } = await catalog.read(apiFile);
    return {
      content: [{ type: 'text', text }],
      structuredContent: { revision: tag.slice(1, -1) }
    };
  });

  register('save_openapi', {
    description: 'Replace the selected draft with the complete edited YAML after validation. Read first.',
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    inputSchema: {
      apiFile, yaml: z.string().describe('Complete updated OpenAPI document'),
      revision: z.string().regex(/^[a-f0-9]{64}$/).describe('Revision from read_openapi')
    }
  }, async ({ apiFile, yaml, revision }) => {
    const tag = await catalog.save(apiFile, yaml, '"' + revision + '"');
    return {
      content: [{ type: 'text', text: 'Saved ' + apiFile + ' ' + tag }],
      structuredContent: { revision: tag.slice(1, -1) }
    };
  });

  tool('validate_openapi', 'Validate the saved single-file contract', async apiFile => {
    const { yaml } = await catalog.read(apiFile);
    await validateContract(yaml);
    const api = parseDocument(yaml).toJS();
    return api.info.title + ' ' + api.info.version + ' OK';
  });

  tool('list_operations', 'List HTTP methods, paths and operation IDs', async apiFile => {
    const api = parseDocument((await catalog.read(apiFile)).yaml).toJS();
    return JSON.stringify(Object.keys(api.paths ?? {}).filter(path => path.startsWith('/')).flatMap(path => {
      const { item } = lookup(api, path);
      return methods.filter(method => item?.[method]).map(method => ({
        method: method.toUpperCase(), path, operationId: item[method].operationId
      }));
    }));
  });

  const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'];
  const target = {
    path: z.string().regex(/^\/[^?#\s]*$/).describe('OpenAPI path, e.g. /projects/{id}'),
    method: z.enum([...methods, ...methods.map(m => m.toUpperCase())]),
    revision: z.string().regex(/^[a-f0-9]{64}$/).describe('Revision from read_openapi or the last edit')
  };
  const fields = z.record(z.string(), z.json());

  async function editContract(apiFile, expected, label, apply) {
    const { yaml: source, tag } = await catalog.read(apiFile);
    if (tag !== '"' + expected + '"') throw Error('Revision conflict. Read the file again.');
    const doc = parseDocument(source);
    if (doc.errors.length) throw doc.errors[0];
    apply(doc);
    const text = doc.toString({ lineWidth: 0 });
    const saved = await catalog.save(apiFile, text, tag);
    return {
      content: [{ type: 'text', text: 'Saved ' + label + ' ' + saved }],
      structuredContent: { revision: saved.slice(1, -1) }
    };
  }

  function updateFields(doc, key, changes) {
    const node = doc.getIn(key);
    if (!isMap(node)) throw Error('Expected an inline object');
    if (!Object.keys(changes).length) throw Error('Provide at least one field');
    for (const [field, value] of Object.entries(changes)) {
      if (value === null) node.delete(field);
      else node.set(field, doc.createNode(value));
    }
  }

  function endpointTool(action, description, inputSchema) {
    register(action + '_endpoint', {
      description: description + ' Local path references edit the shared target for all aliases.',
      annotations: { readOnlyHint: false, destructiveHint: action !== 'add', openWorldHint: false },
      inputSchema: { apiFile, ...target, ...inputSchema }
    }, async ({ apiFile, path, method, revision: expected, operation, changes }) =>
      editContract(apiFile, expected, method.toUpperCase() + ' ' + path, doc => {
        const api = doc.toJS();
        const parent = api.paths?.[path] ? pathTarget(api, path).keys : ['paths', path];
        const key = [...parent, method.toLowerCase()];
        const item = doc.getIn(parent);
        if (item !== undefined && (!isMap(item) || item.has('$ref'))) {
          throw Error('Only inline path items are supported');
        }
        const exists = doc.hasIn(key);
        if (action === 'add') {
          if (exists) throw Error('Endpoint already exists');
          doc.setIn(key, doc.createNode(operation));
        } else {
          if (!exists) throw Error('Endpoint not found');
          if (action === 'delete') {
            doc.deleteIn(key);
            if (!item.items.length && parent[0] === 'paths' && parent[1].startsWith('/') &&
                sharedRoutes(api, parent).length === 1) doc.deleteIn(parent);
          } else {
            updateFields(doc, key, changes);
          }
        }
      }));
  }

  endpointTool('add', 'Create a new operation with its complete OpenAPI operation object.', { operation: fields });
  endpointTool('update', 'Replace supplied top-level operation fields. Null removes a field. Nested objects replace the whole field.', { changes: fields });
  endpointTool('delete', 'Remove only the specified HTTP operation.', {});

  function componentTool(kind, action, description, inputSchema) {
    const section = kind === 'requestBody' ? 'requestBodies' : kind + 's';
    const toolName = kind.replace(/[A-Z]/g, letter => '_' + letter.toLowerCase());
    const label = kind[0].toUpperCase() + kind.slice(1);
    register(action + '_' + toolName, {
      description,
      annotations: { readOnlyHint: false, destructiveHint: action !== 'add', openWorldHint: false },
      inputSchema: {
        apiFile, name: z.string().regex(/^[a-zA-Z0-9._-]+$/).describe('Key under components.' + section),
        revision: target.revision,
        ...inputSchema
      }
    }, async ({ apiFile, name, revision: expected, changes, ...values }) =>
      editContract(apiFile, expected, kind + ' ' + name, doc => {
        const key = ['components', section, name];
        if (action === 'add') {
          if (doc.hasIn(key)) throw Error(label + ' already exists');
          doc.setIn(key, doc.createNode(values[kind]));
          return;
        }
        if (!doc.hasIn(key)) throw Error(label + ' not found');
        if (action === 'update') {
          updateFields(doc, key, changes);
        } else {
          doc.deleteIn(key);
          // Keep sibling entries and other component categories intact.
          for (const parent of [['components', section], ['components']]) {
            if (!doc.getIn(parent).items.length) doc.deleteIn(parent);
          }
        }
      }));
  }

  componentTool('schema', 'add', 'Create a named OpenAPI schema under components.schemas.', { schema: fields });
  componentTool('schema', 'update', 'Replace provided top-level schema fields. Null removes a field. Supply complete nested fields.', { changes: fields });
  componentTool('schema', 'delete', 'Remove a schema if the resulting OpenAPI document remains valid.', {});

  componentTool('parameter', 'add', 'Create a reusable parameter. name is the component key, parameter.name is the HTTP parameter name.', { parameter: fields });
  componentTool('parameter', 'update', 'Update top-level parameter fields by component key. Null removes a field. Nested objects replace the whole field.', { changes: fields });
  componentTool('parameter', 'delete', 'Remove an unused reusable parameter by component key.', {});

  componentTool('response', 'add', 'Create a reusable OpenAPI response by component name, not HTTP status code.', { response: fields });
  componentTool('response', 'update', 'Replace supplied top-level response fields. Null removes a field. Supply complete nested fields.', { changes: fields });
  componentTool('response', 'delete', 'Remove an unused reusable response by component name.', {});

  componentTool('requestBody', 'add', 'Create a reusable OpenAPI request body under components.requestBodies. Include content in requestBody.', { requestBody: fields });
  componentTool('requestBody', 'update', 'Update top-level request body fields. Null removes a field. Supply the entire content map when changing it.', { changes: fields });
  componentTool('requestBody', 'delete', 'Remove an unused reusable request body by component name.', {});

  componentTool('header', 'add', 'Create a reusable OpenAPI header under components.headers. The HTTP name belongs in the response headers map.', { header: fields });
  componentTool('header', 'update', 'Replace supplied top-level header fields. Null removes a field. Supply complete nested fields.', { changes: fields });
  componentTool('header', 'delete', 'Remove an unused reusable header by component name.', {});

  componentTool('example', 'add', 'Create a reusable OpenAPI Example Object under components.examples with value or externalValue.', { example: fields });
  componentTool('example', 'update', 'Replace provided top-level example fields. Supply the entire value. Null removes a field.', { changes: fields });
  componentTool('example', 'delete', 'Remove an unused reusable example by component name.', {});

  componentTool('securityScheme', 'add', 'Define a reusable security scheme without credentials. This does not apply it to operations.', { securityScheme: fields });
  componentTool('securityScheme', 'update', 'Update top-level security scheme fields. Null removes a field. Supply complete nested fields.', { changes: fields });
  componentTool('securityScheme', 'delete', 'Remove an unused security scheme by component name.', {});

  componentTool('link', 'add', 'Create a reusable OpenAPI link with either operationId or operationRef under components.links.', { link: fields });
  componentTool('link', 'update', 'Replace provided top-level link fields. Null removes a field. Supply complete nested fields.', { changes: fields });
  componentTool('link', 'delete', 'Remove an unused reusable link by component name.', {});

  componentTool('callback', 'add', 'Create a reusable callback under components.callbacks. Map runtime expressions to OpenAPI Path Items.', { callback: fields });
  componentTool('callback', 'update', 'Replace the complete Path Item for each supplied expression. Null removes an expression.', { changes: fields });
  componentTool('callback', 'delete', 'Remove an unused reusable callback by component name.', {});

  // Literal path segments avoid escaping slashes in routes and media types.
  const segments = z.array(z.union([z.string(), z.number().int().nonnegative()]))
    .describe('String keys or zero-based array indexes, e.g. ["paths","/projects","get"]');

  for (const list of [true, false]) {
    register(list ? 'list_entries' : 'get_entry', {
      description: list ? 'List keys or indexes under any OpenAPI section. Use [] for root.'
        : 'Read one OpenAPI entry by path, including metadata, operations and components.',
      annotations: { readOnlyHint: true },
      inputSchema: { apiFile, path: segments }
    }, async ({ apiFile, path }) => {
      const { yaml: source, tag } = await catalog.read(apiFile);
      const doc = parseDocument(source);
      if (doc.errors.length) throw doc.errors[0];
      const node = locate(doc, path);
      let value;
      if (list) {
        if (isMap(node)) value = node.items.map(pair => String(pair.key));
        else if (Array.isArray(node.items)) value = node.items.map((_, i) => i);
        else throw Error('Expected a map or list');
      } else {
        value = doc.toJS();
        for (const key of path) value = value[key];
      }
      const result = { revision: tag.slice(1, -1), value };
      return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result };
    });
  }

  register('edit_entries', {
    description: 'Atomically edit OpenAPI entries including info, servers, tags, externalDocs and security. Parent must exist. Append at list length. Replace takes the complete value. Remove shifts later indexes.',
    annotations: { readOnlyHint: false, destructiveHint: true },
    inputSchema: {
      apiFile, revision: target.revision,
      edits: z.array(z.object({
        action: z.enum(['add', 'replace', 'remove']),
        path: segments.min(1),
        value: z.json().optional()
      })).min(1).max(100)
    }
  }, ({ apiFile, revision, edits }) => editContract(apiFile, revision, 'entries', doc => {
    for (const edit of edits) change(doc, edit);
  }));

  return server;
}

if (import.meta.main) {
  await createServer(await openCatalog()).connect(new StdioServerTransport());
}

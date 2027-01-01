import { workspaceFetch as fetch } from './csrf-client.js';
import { initRevisions } from './revision-ui.js';
import { initAudit } from './audit-ui.js';
import { directory } from './directory.js';
import { stringify, parse } from 'yaml';
import { renderPreview } from './preview.js';

const byId = id => document.getElementById(id);
export let selected = new URLSearchParams(location.search).get('api') || 'openapi.yaml';
let api = '/apis/' + encodeURIComponent(selected);
export let draft = api + '/draft';

export async function refreshReader(text) {
  if (byId('reader').hidden || byId('readerYaml').textContent === text) return;
  byId('readerYaml').textContent = text;
  const container = document.createElement('div');
  byId('readerPreview').replaceChildren(container);
  try { await renderPreview(container, parse(text)); }
  catch { container.textContent = 'Anteprima non disponibile.'; }
}

export async function initWorkspace(identity, isDirty, getRevision, getText) {
  initAudit();
  if (identity) initRevisions(() => api, isDirty, getRevision);
  const selector = byId('apiFile');
  const create = byId('createApi');
  const releases = byId('releases');
  const publish = byId('publish');
  const feedback = byId('releaseStatus');
  const namespace = byId('namespace');
  const destination = byId('destination');
  const group = name => name.includes('/') ? name.split('/')[0] : '';
  const basename = name => name.split('/').at(-1);
  const dialog = byId('spaceDialog');
  const managed = byId('managedSpace');
  const target = byId('moveTarget');
  const moving = byId('moveFile');
  const status = byId('spaceStatus');
  const spaceName = byId('spaceName');
  const description = byId('spaceDescription');
  let current = group(selected);
  let files = [];
  let spaces = [];
  const roleDialog = byId('roleDialog');
  const roleSpace = byId('roleSpace');
  const roleStatus = byId('roleStatus');
  const labels = { viewer: 'Lettore', editor: 'Editor', publisher: 'Pubblicatore', admin: 'Amministratore' };
  let access;
  const roleOf = key => Object.hasOwn(access.roles, key) ? access.roles[key] : null;
  const writable = key => ['editor', 'publisher', 'admin'].includes(roleOf(key));
  const admin = key => roleOf(key) === 'admin';
  const names = directory(subject => {
    byId('roles').click();
    byId('subject').value = subject;
  });
  let roleRequest = 0;
  async function grants(action = 'list', subject, role) {
    const id = ++roleRequest;
    const space = roleSpace.value;
    roleStatus.textContent = '';
    if (action === 'list') byId('grants').replaceChildren();
    try {
      const result = await fetch('/roles/' + action, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ space, subject, role })
      });
      if (!result.ok) throw Error(await result.text());
      const data = await result.json();
      if (id !== roleRequest || roleSpace.value !== space) return;
      if (action !== 'list') {
        byId('subject').value = '';
        await refreshNames();
        if (roleDialog.open) await grants();
        return;
      }
      const accounts = access.global ? await names() : new Map();
      if (id !== roleRequest || roleSpace.value !== space) return;
      if (!data.grants.length) roleStatus.textContent = 'Nessun ruolo assegnato.';
      for (const grant of data.grants) {
        const row = document.createElement('li');
        row.append((accounts.get(grant.subject) || grant.subject) + ' · ' + labels[grant.role] + ' ');
        const edit = document.createElement('button');
        edit.textContent = 'Modifica';
        edit.onclick = () => {
          byId('subject').value = grant.subject;
          byId('role').value = grant.role;
        };
        const revoke = document.createElement('button');
        revoke.textContent = 'Revoca';
        revoke.onclick = () => {
          if (confirm('Revocare il ruolo di ' + grant.subject + '?')) grants('revoke', grant.subject);
        };
        row.append(edit, revoke);
        byId('grants').append(row);
      }
    } catch (error) { roleStatus.textContent = error.message; }
  }
  byId('roleForm').onsubmit = event => {
    event.preventDefault();
    grants('set', byId('subject').value.trim(), byId('role').value);
  };
  roleSpace.onchange = () => {
    const subject = byId('subject').value;
    byId('roleForm').reset();
    byId('subject').value = subject;
    grants();
  };
  byId('roles').onclick = () => {
    roleSpace.value = admin(current) ? current : roleSpace.options[0].value;
    byId('roleForm').reset();
    roleDialog.showModal();
    roleSpace.onchange();
  };
  let snapshot;
  let request = 0;
  const position = byId('menuPosition');
  const filter = byId('fileFilter');
  const list = byId('fileList');
  function layout(left) {
    document.body.classList.toggle('sidebar', left);
    position.textContent = left ? 'Menu in alto' : 'Menu a sinistra';
    window.dispatchEvent(new Event('resize'));
  }
  position.onclick = () => {
    const left = !document.body.classList.contains('sidebar');
    layout(left);
    try { localStorage.setItem('repositoryLayout', left ? 'left' : 'top'); }
    catch { /* Storage may be disabled. */ }
  };
  try { layout(localStorage.getItem('repositoryLayout') === 'left'); }
  catch { layout(false); }

  function renderTree() {
    const query = filter.value.trim().toLowerCase();
    const groups = new Map(Object.keys(access.roles).map(key => [key, []]));
    for (const path of files) groups.get(group(path))?.push(path);
    const opened = new Set([...list.querySelectorAll('details[open]')].map(node => node.dataset.group));
    list.replaceChildren();
    for (const [key, paths] of groups) {
      const title = key || 'Generale (senza namespace)';
      const matches = title.toLowerCase().includes(query);
      const visible = matches ? paths : paths.filter(path => path.toLowerCase().includes(query));
      if (!matches && !visible.length) continue;
      const folder = document.createElement('details');
      folder.dataset.group = key;
      folder.open = !!query || key === current || opened.has(key);
      const summary = document.createElement('summary');
      const count = document.createElement('small');
      count.textContent = visible.length;
      summary.append(count, title);
      folder.append(summary);
      for (const path of visible) {
        const button = document.createElement('button');
        button.textContent = basename(path);
        button.title = path;
        if (path === selected) button.setAttribute('aria-current', 'page');
        button.onclick = () => {
          if (path !== selected && canLeave()) location.assign('?api=' + encodeURIComponent(path));
        };
        folder.append(button);
      }
      const add = document.createElement('button');
      add.textContent = '+ Nuova API';
      add.setAttribute('aria-label', 'Nuova API in ' + title);
      add.onclick = () => openCreation(key);
      if (writable(key)) folder.append(add);
      list.append(folder);
    }
    if (!list.childElementCount) list.textContent = 'Nessun risultato';
  }
  filter.oninput = renderTree;
  function showDetails() {
    const row = spaces.find(space => space.name === managed.value);
    spaceName.value = row?.name || '';
    description.value = row?.description || '';
    byId('addSpace').hidden = !!row || !access.global;
    byId('describeSpace').hidden = !row;
    byId('renameSpace').hidden = byId('removeSpace').hidden = !row || !access.global;
    byId('removeSpace').disabled = !!row?.count;
    status.textContent = '';
  }
  managed.onchange = showDetails;
  async function refreshNames() {
    const sequence = ++request;
    const response = await fetch('/repository');
    if (response.status === 401 && !byId('logout').hidden) {
      location.reload();
      return;
    }
    if (!response.ok) throw Error();
    const data = await response.json();
    if (sequence !== request || snapshot === JSON.stringify(data)) return;
    snapshot = JSON.stringify(data);
    const previousDescription = spaces.find(row => row.name === managed.value)?.description;
    spaces = data.namespaces;
    if (managed.value && description.value === previousDescription) {
      description.value = spaces.find(row => row.name === managed.value)?.description ?? '';
    }
    files = data.entries.map(row => row.path);
    const path = data.entries.find(row => row.id === identity)?.path;
    if (path && path !== selected) {
      // Follow the same draft without reloading unsaved editor text.
      selected = path;
      current = group(path);
      api = '/apis/' + encodeURIComponent(path);
      draft = api + '/draft';
      window.history.replaceState(null, '', '?api=' + encodeURIComponent(path));
      if (releases.open) byId('releaseName').textContent = path;
    }
    access = data.access;
    if (identity && !path) {
      location.replace('/');
      return;
    }
    if (!identity && files.length) {
      location.replace('/?api=' + encodeURIComponent(files[0]));
      return;
    }
    const groups = ['', ...spaces.map(row => row.name)].filter(name => roleOf(name));
    if (!identity) current = groups[0] ?? '';
    const admins = groups.filter(admin);
    byId('identity').hidden = !access.enabled;
    byId('identity').textContent = [access.principal || 'Anonimo', labels[roleOf(current)] || 'Nessun accesso'].join(' · ');
    byId('audit').hidden = !access.global;
    if (!access.global) byId('auditPanel').close();
    byId('auditSpaces').replaceChildren(...groups.map(key => new Option(key || 'Generale', key || '/')));
    byId('auditFiles').replaceChildren(...files.map(path => new Option(path, path)));
    byId('directory').hidden = !access.enabled || !access.global;
    byId('roles').hidden = !access.enabled || !admins.length;
    const chosen = roleSpace.value;
    roleSpace.replaceChildren(...admins.map(key => new Option(key || 'Generale', key)));
    if (admins.includes(chosen)) roleSpace.value = chosen;
    else roleDialog.close();
    for (const id of ['save', 'visual', 'design']) byId(id).hidden = !identity || !writable(current);
    const reader = identity && roleOf(current) === 'viewer';
    byId('swagger-editor').hidden = !!reader;
    byId('reader').hidden = !reader;
    if (reader) {
      byId('designer').close();
      byId('forms').close();
      refreshReader(getText());
    } else window.dispatchEvent(new Event('resize'));
    byId('revisionHistory').hidden = !identity;
    byId('restoreRevision').hidden = !identity || !writable(current);
    byId('publication').hidden = !identity;
    publish.hidden = !['publisher','admin'].includes(roleOf(current));
    byId('newApi').hidden = !groups.some(writable);
    byId('manageSpaces').hidden = !access.global && !admins.some(Boolean);
    byId('moveApi').disabled = admins.length < 2;
    if (!admins.length) dialog.close();
    const options = () => groups.map(key => new Option(key || 'Generale (senza namespace)', key));
    namespace.replaceChildren(...options());
    namespace.value = current;
    byId('spaces').replaceChildren(...spaces.filter(row => writable(row.name)).map(row => new Option(row.name, row.name)));
    selector.replaceChildren(...files.filter(name => group(name) === current)
      .map(name => new Option(basename(name), name)));
    selector.value = selected;
    renderTree();
    const previous = managed.value;
    const file = moving.value;
    const destination = target.value;
    managed.replaceChildren(...(access.global ? [new Option('+ Nuovo namespace', '')] : []),
      ...spaces.filter(row => admin(row.name)).map(row => new Option(row.name + ' · ' + row.count + ' API', row.name)));
    if (spaces.some(row => row.name === previous)) managed.value = previous;
    moving.replaceChildren(...files.filter(name => admin(group(name))).map(name => new Option(name, name)));
    moving.value = files.includes(file) ? file : selected;
    target.replaceChildren(...options().filter(option => admin(option.value)));
    if (groups.includes(destination)) target.value = destination;
    if (dialog.open && previous && !managed.value) showDetails();
    byId('removeSpace').disabled = !!spaces.find(row => row.name === managed.value)?.count;
  }
  byId('manageSpaces').onclick = () => {
    managed.value = admin(current) ? current : managed.options[0]?.value || '';
    moving.value = admin(current) ? selected : moving.options[0]?.value || '';
    target.value = [...target.options].find(option => option.value !== group(moving.value))?.value || '';
    showDetails();
    dialog.showModal();
  };
  function bind(button, action, values) {
    const control = byId(button);
    control.onclick = async () => {
      const args = values();
      if (action === 'delete_namespace' && !confirm('Eliminare il namespace vuoto ' + args.name + '?')) return;
      control.disabled = true;
      status.textContent = '';
      try {
        const response = await fetch('/repository/' + action, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(args)
        });
        if (!response.ok) throw Error(await response.text());
        const result = await response.json();
        await refreshNames();
        managed.value = action === 'delete_namespace' ? '' : result.name ?? group(result.apiFile);
        showDetails();
        if (result.apiFile) moving.value = result.apiFile;
        status.textContent = result.apiFile ? 'API spostata in ' + result.apiFile : 'Namespace aggiornati.';
      } catch (error) {
        status.textContent = error.message;
      } finally {
        control.disabled = button === 'removeSpace' && !!spaces.find(row => row.name === managed.value)?.count;
      }
    };
  }
  bind('addSpace', 'create_namespace', () => ({ name: spaceName.value, description: description.value }));
  bind('describeSpace', 'update_namespace', () => ({ name: managed.value, description: description.value }));
  bind('renameSpace', 'rename_namespace', () => ({ name: managed.value, newName: spaceName.value }));
  bind('removeSpace', 'delete_namespace', () => ({ name: managed.value }));
  bind('moveApi', 'move_api', () => ({ apiFile: moving.value, destination: target.value }));
  await refreshNames();
  byId('save').textContent = 'Salva ' + basename(selected);
  namespace.onchange = () => {
    const next = files.find(name => group(name) === namespace.value);
    if (next && canLeave()) location.assign('?api=' + encodeURIComponent(next));
    else {
      if (!next && writable(namespace.value) && canLeave()) {
        destination.value = namespace.value;
        create.showModal();
      }
      namespace.value = current;
    }
  };
  function canLeave() {
    return !identity || !byId('save').disabled && (!isDirty() || confirm('Scartare le modifiche non salvate?'));
  }
  selector.onchange = () => {
    if (canLeave()) location.assign('?api=' + encodeURIComponent(selector.value));
    else selector.value = selected;
  };
  function openCreation(key) {
    if (!canLeave()) return;
    destination.value = key;
    create.showModal();
  }
  byId('newApi').onclick = () => openCreation(writable(current) ? current : Object.keys(access.roles).find(writable));
  byId('importFile').onchange = event => {
    const file = event.target.files[0];
    if (file) byId('filename').value = file.name;
  };
  byId('creation').onsubmit = async event => {
    event.preventDefault();
    const filename = byId('filename').value.trim();
    const name = destination.value ? destination.value + '/' + filename : filename;
    const file = byId('importFile').files[0];
    const error = byId('createError');
    const submit = byId('createDraft');
    submit.disabled = true;
    try {
      if (file?.size > 1048576) throw Error('Il documento supera 1 MiB.');
      const body = file ? await file.text() : stringify({
        openapi: '3.1.0', info: { title: filename.replace(/\.ya?ml$/, ''), version: '1.0.0' }, paths: {}
      });
      const result = await fetch('/apis/' + encodeURIComponent(name), { method: 'POST', headers: { 'X-Draft-Source': file ? 'import' : 'create' }, body });
      if (!result.ok) throw Error(result.status === 409 ? 'Nome già in uso.' : 'Controlla il nome e la validità del documento OpenAPI.');
      location.assign('?api=' + encodeURIComponent(name));
    } catch (e) { error.textContent = e.message; }
    finally { submit.disabled = false; }
  };

  const baseline = byId('baseline');
  const report = byId('report');
  let reviewRequest = 0;
  async function review() {
    const id = ++reviewRequest;
    report.textContent = 'Analisi in corso…';
    try {
      const result = await fetch(api + '/review?version=' + baseline.value, { method: 'POST', body: getText() });
      if (!result.ok) throw Error();
      const { checked, warnings, edges, changes } = await result.json();
      if (id !== reviewRequest) return;
      report.textContent = checked + ' esempi verificati · ' + warnings.length + ' avvisi';
      function section(title, rows, expanded) {
        const panel = document.createElement('details');
        panel.open = expanded;
        const summary = document.createElement('summary');
        summary.textContent = title + ' (' + rows.length + ')';
        const list = document.createElement('ul');
        for (const row of rows) {
          const item = document.createElement('li');
          if (row.risk) item.className = 'risk';
          if (row.from) {
            item.className = 'relation';
            for (const text of [row.from, '→', row.to]) {
              const node = document.createElement('span');
              node.textContent = text;
              item.append(node);
            }
          } else item.textContent = row.text;
          list.append(item);
        }
        panel.append(summary, list);
        report.append(panel);
      }
      if (warnings.length) section('Avvisi di qualità', warnings.map(text => ({ text })), true);
      if (baseline.value) section('Differenze · ' + changes.filter(c => c.risk).length + ' potenzialmente incompatibili',
        changes.map(c => ({ risk: c.risk, text: (c.risk ? '⚠ ' : '') + c.kind + ' · ' + c.path + ' · ' + c.before + ' → ' + c.after })), true);
      section('Relazioni tra schemi', edges, false);
    } catch {
      if (id === reviewRequest) report.textContent = 'Analisi non disponibile. Controlla la validità della bozza.';
    }
  }
  baseline.onchange = review;
  let historyRequest = 0;
  async function history() {
    const request = ++historyRequest;
    const list = byId('versions');
    const response = await fetch(api + '/releases');
    if (!response.ok) throw Error();
    const rows = await response.json();
    if (request !== historyRequest) return;
    if (list.childElementCount === rows.length && list.textContent) return;
    list.replaceChildren();
    baseline.replaceChildren(...rows.map(row => new Option('Versione ' + row.version, row.version)));
    if (!rows.length) baseline.add(new Option('Nessuna versione precedente', ''));
    review();
    if (!rows.length) list.textContent = 'Nessuna versione pubblicata.';
    for (const row of rows) {
      const link = document.createElement('a');
      link.textContent = 'Versione ' + row.version + ' · ' + row.created + ' UTC';
      link.href = '/published/' + encodeURIComponent(row.id) + '/' + row.version + '.yaml';
      link.target = '_blank';
      link.rel = 'noopener';
      const docs = document.createElement('a');
      docs.href = '/docs/' + encodeURIComponent(row.id) + '/' + row.version;
      docs.textContent = 'Documentazione · v' + row.version;
      docs.target = '_blank';
      docs.rel = 'noopener';
      const rowLinks = document.createElement('div');
      rowLinks.append(link, docs);
      list.append(rowLinks);
    }
  }
  byId('publication').onclick = async () => {
    byId('releaseName').textContent = selected;
    feedback.textContent = isDirty() ? 'Salva la bozza prima di pubblicare.' : '';
    publish.disabled = isDirty() || byId('save').disabled;
    byId('versions').replaceChildren();
    report.replaceChildren();
    releases.showModal();
    try { await history(); }
    catch { feedback.textContent = 'Cronologia non disponibile.'; }
  };
  publish.onclick = async () => {
    if (isDirty()) return;
    publish.disabled = true;
    try {
      const result = await fetch(api + '/releases', {
        method: 'POST', headers: { 'If-Match': getRevision() }
      });
      feedback.textContent = result.ok ? 'Versione pubblicata.' :
        result.status === 409 ? 'Questa bozza è già pubblicata.' :
        result.status === 412 ? 'Bozza modificata altrove. Ricarica prima di pubblicare.' :
        'Pubblicazione non riuscita. Controlla la bozza.';
      await history();
    } catch { feedback.textContent = 'Verifica la cronologia prima di riprovare.'; }
  };

  // Keep the catalog current without touching the editor or interrupting a draft.
  async function refreshCatalog() {
    try {
      if (!document.hidden) {
        await refreshNames();
        if (releases.open) await history();
      }
    } catch { /* Retry on the next tick without discarding the last visible data. */ }
    finally { setTimeout(refreshCatalog, 2000); }
  }
  setTimeout(refreshCatalog, 2000);
}

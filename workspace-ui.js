import { stringify } from 'yaml';

const byId = id => document.getElementById(id);
export const selected = new URLSearchParams(location.search).get('api') || 'openapi.yaml';
const api = '/apis/' + encodeURIComponent(selected);
export const draft = api + '/draft';

export async function initWorkspace(isDirty, getRevision, getText) {
  const selector = byId('apiFile');
  const create = byId('createApi');
  const releases = byId('releases');
  const publish = byId('publish');
  const feedback = byId('releaseStatus');
  const namespace = byId('namespace');
  const destination = byId('destination');
  const group = name => name.includes('/') ? name.split('/')[0] : '';
  const basename = name => name.split('/').at(-1);
  const current = group(selected);
  let files = [];
  async function refreshNames() {
    const response = await fetch('/apis');
    if (!response.ok) throw Error();
    const names = await response.json();
    if (names.length === files.length && names.every((name, i) => files[i] === name)) return;
    files = names;
    const groups = [...new Set(files.map(group))].sort();
    namespace.replaceChildren(...groups.map(key => new Option(key || 'Generale (senza namespace)', key)));
    namespace.value = current;
    byId('spaces').replaceChildren(...groups.filter(Boolean).map(key => new Option(key, key)));
    selector.replaceChildren(...files.filter(name => group(name) === current)
      .map(name => new Option(basename(name), name)));
    selector.value = selected;
  }
  await refreshNames();
  byId('save').textContent = 'Salva ' + basename(selected);
  namespace.onchange = () => {
    const next = files.find(name => group(name) === namespace.value);
    if (next && canLeave()) location.assign('?api=' + encodeURIComponent(next));
    else namespace.value = current;
  };
  function canLeave() {
    return !byId('save').disabled && (!isDirty() || confirm('Scartare le modifiche non salvate?'));
  }
  selector.onchange = () => {
    if (canLeave()) location.assign('?api=' + encodeURIComponent(selector.value));
    else selector.value = selected;
  };
  byId('newApi').onclick = () => {
    if (!canLeave()) return;
    destination.value = current;
    create.showModal();
  };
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
      const result = await fetch('/apis/' + encodeURIComponent(name), { method: 'POST', body });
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
      link.href = '/published/' + encodeURIComponent(selected) + '/' + row.version + '.yaml';
      link.target = '_blank';
      link.rel = 'noopener';
      const docs = document.createElement('a');
      docs.href = '/docs/' + encodeURIComponent(selected) + '/' + row.version;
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
      if (!document.hidden) await (releases.open ? history() : refreshNames());
    } catch { /* Retry on the next tick without discarding the last visible data. */ }
    finally { setTimeout(refreshCatalog, 2000); }
  }
  setTimeout(refreshCatalog, 2000);
}

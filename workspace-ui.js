import { stringify } from 'yaml';

const byId = id => document.getElementById(id);
export const selected = new URLSearchParams(location.search).get('api') || 'openapi.yaml';
const api = '/apis/' + encodeURIComponent(selected);
export const draft = api + '/draft';

export async function initWorkspace(isDirty, getRevision) {
  const selector = byId('apiFile');
  const create = byId('createApi');
  const releases = byId('releases');
  const publish = byId('publish');
  const feedback = byId('releaseStatus');
  async function refreshNames() {
    const response = await fetch('/apis');
    if (!response.ok) throw Error();
    const names = await response.json();
    if (names.length === selector.length && names.every((name, i) => selector.options[i].value === name)) return;
    selector.replaceChildren(...names.map(name => new Option(name, name)));
    selector.value = selected;
  }
  await refreshNames();
  byId('save').textContent = 'Salva ' + selected;
  function canLeave() {
    return !byId('save').disabled && (!isDirty() || confirm('Scartare le modifiche non salvate?'));
  }
  selector.onchange = () => {
    if (canLeave()) location.assign('?api=' + encodeURIComponent(selector.value));
    else selector.value = selected;
  };
  byId('newApi').onclick = () => {
    if (canLeave()) create.showModal();
  };
  byId('importFile').onchange = event => {
    const file = event.target.files[0];
    if (file) byId('filename').value = file.name;
  };
  byId('creation').onsubmit = async event => {
    event.preventDefault();
    const name = byId('filename').value.trim();
    const file = byId('importFile').files[0];
    const error = byId('createError');
    const submit = byId('createDraft');
    submit.disabled = true;
    try {
      if (file?.size > 1048576) throw Error('Il documento supera 1 MiB.');
      const body = file ? await file.text() : stringify({
        openapi: '3.1.0', info: { title: name.replace(/\.ya?ml$/, ''), version: '1.0.0' }, paths: {}
      });
      const result = await fetch('/apis/' + encodeURIComponent(name), { method: 'POST', body });
      if (!result.ok) throw Error(result.status === 409 ? 'Nome già in uso.' : 'Controlla il nome e la validità del documento OpenAPI.');
      location.assign('?api=' + encodeURIComponent(name));
    } catch (e) { error.textContent = e.message; }
    finally { submit.disabled = false; }
  };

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
    if (!rows.length) list.textContent = 'Nessuna versione pubblicata.';
    for (const row of rows) {
      const link = document.createElement('a');
      link.textContent = 'Versione ' + row.version + ' · ' + row.created + ' UTC';
      link.href = '/published/' + encodeURIComponent(selected) + '/' + row.version + '.yaml';
      link.target = '_blank';
      link.rel = 'noopener';
      list.append(link);
    }
  }
  byId('publication').onclick = async () => {
    byId('releaseName').textContent = selected;
    feedback.textContent = isDirty() ? 'Salva la bozza prima di pubblicare.' : '';
    publish.disabled = isDirty() || byId('save').disabled;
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

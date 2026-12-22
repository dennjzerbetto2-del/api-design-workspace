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
  const names = await (await fetch('/apis')).json();
  for (const name of names) selector.add(new Option(name, name));
  selector.value = selected;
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

  async function history() {
    const list = byId('versions');
    list.replaceChildren();
    const response = await fetch(api + '/releases');
    if (!response.ok) throw Error();
    const rows = await response.json();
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
}

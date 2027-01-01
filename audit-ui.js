import { workspaceFetch as fetch } from './csrf-client.js';
const el = id => document.getElementById(id);
const label = name => name === '' ? 'Generale' : name;
const when = new Intl.DateTimeFormat('it-IT', { dateStyle: 'short', timeStyle: 'medium' });

export function initAudit() {
  const panel = el('auditPanel');
  const results = el('auditResults');
  const status = el('auditStatus');
  const form = el('auditFilters');
  const more = el('auditMore');
  let filters, next, sequence = 0;
  function cell(row, text) {
    const node = document.createElement('td');
    node.textContent = text;
    row.append(node);
    return node;
  }
  function display(event) {
    const row = document.createElement('tr');
    const { details, actor, actorName, namespace, destination, apiFile, apiId } = event;
    cell(row, when.format(new Date(event.occurred))).title = event.occurred;
    const user = cell(row, actorName ? actorName + ' · ' + actor : actor);
    user.title = actor;
    cell(row, event.channel);
    cell(row, event.action);
    cell(row, destination == null ? label(namespace) ?? '—' : label(namespace) + ' → ' + label(destination));
    const file = cell(row, apiFile || '—');
    if (apiId) {
      file.textContent = '';
      const button = document.createElement('button');
      button.textContent = apiFile;
      button.title = 'Storico completo · ' + apiId;
      button.onclick = () => {
        form.reset();
        el('auditApi').value = 'id:' + apiId;
        form.requestSubmit();
      };
      file.append(button);
    }
    const lines = [
      details.name, details.subject, details.previousRole ? details.previousRole + ' → ' + (details.role || 'revocato') : details.role, details.from && 'Da ' + details.from,
      details.enabled == null ? '' : details.enabled ? 'Attivo' : 'Sospeso',
      details.restoredFrom && 'Ripristino da r' + details.restoredFrom,
      details.number && 'Revisione ' + details.number,
      details.fromRevision && 'r' + details.fromRevision + ' → r' + details.toRevision,
      details.version && 'Versione ' + details.version, ...(details.changes || [])
    ].filter(Boolean);
    if (event.revision) lines.push([details.previous, event.revision].filter(Boolean).map(tag => tag.slice(0,10)).join(' → '));
    cell(row, lines.join('\n') || '—').title = [details.previous, event.revision].filter(Boolean).join(' → ');
    results.append(row);
  }
  async function load(before) {
    const id = ++sequence;
    status.textContent = 'Caricamento…';
    more.hidden = true;
    if (!before) results.replaceChildren();
    try {
      const response = await fetch('/audit', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...filters, before, limit: 30 })
      });
      if (!response.ok) throw Error();
      const page = await response.json();
      if (sequence !== id) return;
      page.events.forEach(display);
      next = page.next;
      more.hidden = !next;
      status.textContent = results.childElementCount ? 'Eventi visualizzati · ' + results.childElementCount : 'Nessun evento.';
    } catch {
      if (sequence === id) status.textContent = 'Registro non disponibile. Verifica filtri e autorizzazioni.';
    }
  }
  form.onsubmit = event => {
    event.preventDefault();
    const actor = el('auditActor').value.trim();
    const space = el('auditNamespace').value.trim();
    const path = el('auditApi').value.trim();
    filters = { actor: actor || undefined, namespace: space === '/' ? '' : space || undefined,
      ...(path.startsWith('id:') ? { apiId: path.slice(3) } : { apiFile: path || undefined }) };
    load();
  };
  more.onclick = () => load(next);
  el('auditClear').onclick = () => { form.reset(); form.requestSubmit(); };
  el('audit').onclick = () => {
    panel.showModal();
    form.requestSubmit();
  };
  panel.onclose = () => { sequence++; results.replaceChildren(); };
}

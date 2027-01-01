import { workspaceFetch as fetch } from './csrf-client.js';
const el = id => document.getElementById(id);
const date = new Intl.DateTimeFormat('it-IT', { dateStyle: 'short', timeStyle: 'medium' });

export function initRevisions(getApi, isDirty, getRevision) {
  const panel = el('revisionPanel');
  const from = el('revisionFrom');
  const to = el('revisionTo');
  const more = el('olderRevisions');
  const restore = el('restoreRevision');
  const status = el('revisionStatus');
  const content = el('revisionContent');
  const summary = el('revisionSummary');
  const close = el('closeRevisions');
  const controls = el('revisionControls');
  let rows, next, api, request = 0, pageRequest = 0, expected;
  async function query(route, options) {
    const response = await fetch(api + route, options);
    if (!response.ok) throw Error(({
      403: 'Permesso insufficiente.', 404: 'Revisione non disponibile. Riapri lo storico.',
      409: 'Contenuto già presente nella bozza.', 412: 'Bozza modificata altrove. Chiudi lo storico e attendi la sincronizzazione.',
      422: 'La revisione non supera la validazione OpenAPI.'
    })[response.status] || 'Operazione non riuscita. Riprova.');
    return response.json();
  }
  function guard() {
    if (isDirty() || el('save').disabled) return 'Salva le modifiche locali prima di ripristinare.';
    if (getApi() !== api || expected !== getRevision() || expected !== '"' + rows[0].revision + '"')
      return 'Bozza modificata altrove. Chiudi lo storico e attendi la sincronizzazione.';
    if (rows.find(row => row.number === Number(from.value))?.revision === rows[0].revision)
      return 'La revisione scelta coincide con la bozza corrente.';
    return '';
  }
  async function display(single = false) {
    const id = ++request;
    restore.disabled = true;
    restore.textContent = 'Ripristina r' + from.value;
    status.textContent = 'Caricamento…';
    content.replaceChildren();
    summary.textContent = '';
    try {
      const result = await query(single ? '/revisions/' + from.value : '/compare?from=' + from.value + '&to=' + to.value);
      if (id !== request) return;
      if (single) {
        content.textContent = result.yaml;
        summary.textContent = 'YAML integrale · r' + from.value;
      } else {
        summary.textContent = result.changes.join('  ·  ') || 'Contenuto identico';
        if (result.fullReplacement) summary.textContent += ' · Confronto esteso ai due documenti completi';
        for (const block of result.blocks) {
          const line = document.createElement('span');
          line.className = block.type;
          const sign = block.type === 'added' ? '+ ' : block.type === 'removed' ? '− ' : '  ';
          line.textContent = block.text.replace(/^(?=.)/gm, sign);
          content.append(line);
        }
      }
      content.scrollTop = Math.max(0, (content.querySelector('.added,.removed')?.offsetTop || 0) - 70);
      const warning = guard();
      status.textContent = restore.hidden ? 'Sola lettura' : warning;
      restore.disabled = !!warning;
    } catch (error) { if (id === request) status.textContent = error.message; }
  }
  async function load(older) {
    const id = ++pageRequest;
    more.disabled = true;
    try {
      const page = await query('/revisions' + (older ? '?before=' + next : ''));
      if (id !== pageRequest) return;
      next = page.next;
      more.hidden = !next;
      for (const row of page.revisions) {
        const label = ['r' + row.number + (rows.length ? '' : ' · attuale'), date.format(new Date(row.created)),
          row.actor, row.channel, row.restoredFrom ? 'da r' + row.restoredFrom : row.action].filter(Boolean).join(' · ');
        rows.push(row);
        for (const selector of [from, to]) selector.add(new Option(label, row.number));
      }
      if (!older) {
        from.selectedIndex = rows.length > 1 ? 1 : 0;
        controls.disabled = false;
        await display(rows.length === 1);
      }
    } catch (error) { if (id === pageRequest) status.textContent = error.message; }
    finally { if (id === pageRequest) more.disabled = false; }
  }
  el('revisionHistory').onclick = () => {
    api = getApi();
    expected = getRevision();
    rows = [];
    next = null;
    from.replaceChildren();
    to.replaceChildren();
    controls.disabled = true;
    more.hidden = true;
    content.replaceChildren();
    summary.textContent = '';
    status.textContent = 'Caricamento…';
    panel.showModal();
    load(false);
  };
  from.onchange = to.onchange = () => display();
  el('showRevision').onclick = () => display(true);
  el('showDifference').onclick = () => display();
  more.onclick = () => load(true);
  panel.oncancel = event => { if (close.disabled) event.preventDefault(); };
  close.onclick = () => panel.close();
  panel.onclose = () => { request++; pageRequest++; content.replaceChildren(); };
  restore.onclick = async () => {
    const warning = guard();
    if (warning) { status.textContent = warning; return; }
    if (restore.hidden || !confirm('Ripristinare r' + from.value + ' come nuova bozza? Le versioni pubblicate resteranno invariate.')) return;
    controls.disabled = close.disabled = true;
    try {
      await query('/revisions/' + from.value + '/restore', { method: 'POST', headers: { 'If-Match': expected } });
      try { sessionStorage.setItem('restored', from.value); } catch { /* Reload even without browser storage. */ }
      location.reload();
    } catch (error) {
      status.textContent = error.message;
      controls.disabled = close.disabled = false;
    }
  };
}

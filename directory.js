import { workspaceFetch as fetch } from './csrf-client.js';
const el = id => document.getElementById(id);
async function request(action, body = {}) {
  const response = await fetch('/directory/' + action, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  });
  if (!response.ok) throw Error(response.status === 403 ? 'Accesso negato.' : await response.text());
  return response.json();
}

export function directory(selectRole) {
  const panel = el('directoryPanel');
  const list = el('accountList');
  const kind = el('accountType');
  const name = el('accountName');
  const message = el('accountStatus');
  const secret = el('issuedSecret');
  const actions = el('accountActions');
  let sequence = 0;
  let items = [];
  function render() {
    list.replaceChildren(...items.map(item => new Option(
      item.name + (item.enabled ? '' : ' · sospeso'), item.subject)));
    if (items.length) list.selectedIndex = 0;
    actions.hidden = !items.length;
    list.hidden = !items.length;
    const user = kind.value === 'user';
    el('rotate').textContent = user ? 'Reimposta password' : 'Ruota chiave';
    el('removeAccount').textContent = user ? 'Elimina utente' : 'Revoca chiave';
    el('createAccount').textContent = user ? 'Crea utente' : 'Crea chiave';
    list.onchange();
  }
  function selected() { return items.find(item => item.subject === list.value); }
  list.onchange = () => {
    el('toggleAccount').textContent = selected()?.enabled ? 'Sospendi' : 'Riattiva';
    el('accountId').textContent = list.value;
  };
  async function refresh(id = '') {
    const current = ++sequence;
    const result = await request(kind.value === 'user' ? 'list_users' : 'list_api_keys');
    if (sequence !== current || !panel.open) return;
    items = result.items;
    render();
    if (id && items.some(item => item.subject === id)) list.value = id;
    list.onchange();
  }
  function clearSecret() {
    secret.value = '';
    el('secretBox').hidden = true;
  }
  function load() {
    clearSecret();
    name.value = '';
    items = [];
    render();
    message.textContent = '';
    refresh().catch(error => { message.textContent = error.message; });
  }
  kind.onchange = load;
  panel.onclose = clearSecret;
  panel.oncancel = event => {
    if (el('accountControls').disabled) event.preventDefault();
  };
  el('directory').onclick = () => {
    panel.showModal();
    load();
  };
  async function change(action, args) {
    clearSecret();
    message.textContent = '';
    el('accountControls').disabled = el('closeDirectory').disabled = true;
    try {
      const result = await request(action, args);
      if (result.secret && panel.open) {
        secret.value = result.secret;
        el('secretBox').hidden = false;
      }
      name.value = '';
      message.textContent = 'Operazione completata · ' + result.name;
      await refresh(result.subject);
    } catch (error) { message.textContent = error.message; }
    finally { el('accountControls').disabled = el('closeDirectory').disabled = false; }
  }
  el('createIdentity').onsubmit = event => {
    event.preventDefault();
    change(kind.value === 'user' ? 'create_user' : 'create_api_key', { name: name.value.trim() });
  };
  const update = args => change(kind.value === 'user' ? 'update_user' : 'update_api_key',
    { subject: list.value, ...args });
  el('renameAccount').onclick = () => {
    const value = prompt('Nuovo nome', selected().name);
    if (value && value !== selected().name) update({ name: value.trim() });
  };
  el('toggleAccount').onclick = () => update({ enabled: !selected().enabled });
  el('rotate').onclick = () => {
    if (confirm('Invalidare la credenziale attuale di ' + selected().name + '?'))
      change(kind.value === 'user' ? 'reset_password' : 'rotate_api_key', { subject: list.value });
  };
  el('removeAccount').onclick = () => {
    if (confirm('Eliminare ' + selected().name + ' e tutti i suoi ruoli?'))
      change(kind.value === 'user' ? 'delete_user' : 'revoke_api_key', { subject: list.value });
  };
  el('assignAccount').onclick = () => {
    panel.close();
    selectRole(list.value);
  };
  return async () => {
    const groups = await Promise.all(['list_users','list_api_keys'].map(action => request(action)));
    const names = new Map(groups.flatMap(group => group.items.map(item => [item.subject,
      (item.kind === 'user' ? 'Utente' : 'API key') + ' · ' + item.name])));
    el('accountOptions').replaceChildren(...Array.from(names, ([id,label]) => new Option(label, id)));
    return names;
  };
}

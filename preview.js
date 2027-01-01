import { workspaceFetch as fetch } from './csrf-client.js';
import { parse } from 'yaml';

function script(src) {
  return new Promise((resolve, reject) => {
    const tag = document.createElement('script');
    tag.onload = resolve;
    tag.onerror = reject;
    tag.src = src;
    document.head.append(tag);
  });
}

let loading;
export async function renderPreview(root, spec) {
  if (!loading) {
    const style = document.createElement('link');
    style.rel = 'stylesheet';
    style.href = '/ui/swagger-ui.css';
    document.head.append(style);
    loading = script('/ui/swagger-ui-bundle.js');
  }
  await loading;
  return window.SwaggerUIBundle({
    domNode: root, spec, validatorUrl: null, supportedSubmitMethods: [],
    deepLinking: location.pathname.startsWith('/docs/'), filter: true,
    requestInterceptor: () => { throw Error('Riferimenti esterni disabilitati'); }
  });
}

// Only mount Swagger Editor's native menu. Validation and rendering stay on 3.1.
function menu31(read, replace) {
  const toolbar = window.SwaggerEditorBundle({
    dom_id: '#menu31',
    presets: [window.SwaggerEditorStandalonePreset],
    layout: 'MenuLayout',
    url: '', validatorUrl: null, queryConfigEnabled: false,
    oas3GeneratorUrl: null, swagger2GeneratorUrl: null,
    plugins: [() => ({
      statePlugins: { spec: { wrapActions: { validateSpec: () => () => {} } } },
      components: {
        MenuLayout: ({ React, getComponent }) => React.createElement(getComponent('Topbar', true))
      },
      wrapComponents: {
        Topbar: (Original, { React }) => props => React.createElement(Original, {
          ...props,
          specSelectors: { ...props.specSelectors, specStr: read },
          specActions: { ...props.specActions, updateSpec: replace }
        })
      }
    })]
  });
  // Insert needs the parsed tree. File and Edit read the exact Ace text above.
  // Avoid persisting the draft through Swagger Editor's global localStorage key.
  return spec => toolbar.specActions.updateJsonSpec(spec);
}

export async function editor31(source, savedText) {
  await script('/ace/ace.js');
  await script('/ace/mode-yaml.js');
  const root = document.getElementById('swagger-editor');
  root.className = 'split31';
  root.innerHTML = '<div id="menu31"></div><div id="yaml31"></div><section><p id="validation31" role="status"></p><div id="preview31"></div></section>';
  const ace = window.ace.edit('yaml31', { useWorker: false, mode: 'ace/mode/yaml', wrap: true, fontSize: 14, tabSize: 2 });
  const result = document.getElementById('validation31');
  const preview = document.getElementById('preview31');
  let timer, menuText, sequence = 0, current = source;
  function refresh(text) {
    const id = ++sequence;
    clearTimeout(timer);
    result.textContent = 'Verifica OpenAPI…';
    timer = setTimeout(async () => {
      try {
        const spec = parse(text);
        syncMenu(spec ?? {});
        menuText = text;
        const response = await fetch('/validate', { method: 'POST', body: text });
        if (!response.ok) throw Error(await response.text());
        if (sequence !== id) return;
        const container = document.createElement('div');
        preview.replaceChildren(container);
        await renderPreview(container, spec);
        if (sequence === id) result.textContent = 'OpenAPI ' + spec.openapi + ' · Documento valido';
      } catch (error) {
        if (sequence !== id) return;
        preview.replaceChildren();
        result.textContent = 'Anteprima non disponibile · ' + error.message;
      }
    }, 350);
  }
  const syncMenu = menu31(() => current, (text, origin) => {
    if (origin === 'insert' && menuText !== current) {
      document.querySelector('output').textContent = 'Controlla lo YAML e riprova dopo la verifica.';
      return;
    }
    if (origin !== 'insert' && text !== current && (!text || current !== savedText()) &&
        !confirm('Sostituire il contenuto corrente dell’editor?')) return;
    updateSpec(text);
    document.querySelector('output').textContent = 'Modifiche da salvare nella bozza corrente';
  });
  let loadingText = false;
  function updateSpec(text) {
    loadingText = true;
    ace.setValue(text, -1);
    loadingText = false;
    current = text;
    refresh(text);
  }
  ace.on('change', () => {
    if (!loadingText) refresh(current = ace.getValue());
  });
  updateSpec(source);
  return { specSelectors: { specStr: () => current }, specActions: { updateSpec } };
}

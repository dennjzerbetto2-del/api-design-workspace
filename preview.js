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

export async function editor31(source) {
  await script('/ace/ace.js');
  await script('/ace/mode-yaml.js');
  const root = document.getElementById('swagger-editor');
  root.className = 'split31';
  root.innerHTML = '<div id="yaml31"></div><section><p id="validation31" role="status"></p><div id="preview31"></div></section>';
  const ace = window.ace.edit('yaml31', { useWorker: false, mode: 'ace/mode/yaml', wrap: true, fontSize: 14, tabSize: 2 });
  const result = document.getElementById('validation31');
  const preview = document.getElementById('preview31');
  let timer, sequence = 0, current = source;
  function refresh(text) {
    const id = ++sequence;
    clearTimeout(timer);
    result.textContent = 'Verifica OpenAPI…';
    timer = setTimeout(async () => {
      try {
        const response = await fetch('/validate', { method: 'POST', body: text });
        if (!response.ok) throw Error(await response.text());
        const spec = parse(text);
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

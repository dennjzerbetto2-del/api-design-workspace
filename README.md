# API Design Workspace

POC locale con Swagger Editor (Apache 2.0), OpenAPI 3.0.3 e server MCP dedicato.
GET /projects è un esempio di contratto senza backend.

## Avvio con Node.js 24.2 o successivo

```sh
npm ci
npm test
npm start
```

Apri http://127.0.0.1:8080 per modificare lo YAML e leggere l'anteprima.
Esporta lo YAML dal menu File e sostituisci openapi.yaml nella radice del
repository. Controlla il diff e rilancia npm test. Il test di esempio
si aspetta che GET /projects mantenga operationId listProjects.

## Client MCP

Inserisci questa voce nella configurazione di un client compatibile con
mcpServers, adattando il percorso assoluto. Il client avvia il processo
su stdio anche a GUI spenta.

```json
{
  "mcpServers": {
    "api-design": {
      "command": "node",
      "args": ["/percorso/api-design-workspace/server.js"]
    }
  }
}
```

Chiedi al client di elencare le operazioni con list_operations, leggere
il documento con read_openapi o verificarlo con validate_openapi.
Ogni chiamata rilegge il file salvato. Le modifiche nel browser restano
locali fino all'esportazione. Usa un singolo documento con percorsi
definiti direttamente in paths. I riferimenti esterni non vengono risolti.

## Test nel browser

GitHub Actions esegue i test HTTP/MCP e Chromium sulle PR e sui push a main.
Per riprodurre il test grafico dopo npm ci, esegui
`npx playwright install --with-deps chromium --only-shell` e
`npm run test:gui`. Il test usa una porta temporanea e modifica solo
la copia in memoria del contratto di esempio.

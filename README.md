# API Design Workspace

POC locale con Swagger Editor (Apache 2.0), OpenAPI 3.0 e 3.1, SQLite o PostgreSQL e server MCP dedicato.
GET /projects è un esempio di contratto senza backend.

## Avvio con Node.js 24.2 o successivo

```sh
npm ci
npm test
npm start
```

Apri http://127.0.0.1:8080 per modificare lo YAML e leggere l'anteprima.
Con le impostazioni predefinite, al primo avvio della GUI o del server MCP il catalogo importa `openapi.yaml`
in `workspace.sqlite` nella radice del progetto. Da quel momento il database
è la fonte condivisa. I salvataggi non modificano il file iniziale e le
modifiche manuali a quel file non aggiornano il catalogo. Il database è
escluso da Git. Con entrambi i processi fermi, copialo per fare un backup.

## Configurazione del database e degli accessi

Le tre applicazioni leggono le variabili d'ambiente. Per usare un file locale
copia `.env.example` in `.env`, limita i permessi al proprietario e avvia
i processi desiderati dalla radice del progetto. I comandi npm ordinari
usano l'ambiente già esportato.

```sh
node --env-file=.env gui.js
node --env-file=.env server.js
node --env-file=.env mcp-http.js
```

| Processo | Accesso |
|---|---|
| `npm start` | GUI su `127.0.0.1:8080`, accesso locale libero di default |
| `npm run mcp` | MCP stdio per client locali autorizzati a eseguire il processo |
| `npm run mcp:http` | Streamable HTTP stateless, POST su `http://127.0.0.1:8081/mcp`, credenziali obbligatorie |

### Database

Imposta lo stesso database per tutti i processi. `DB_DRIVER=sqlite` usa
`workspace.sqlite` o il file indicato da `SQLITE_PATH`. Con
`DB_DRIVER=postgres` imposta `DATABASE_URL` su un database dedicato
PostgreSQL 14 o successivo, ad esempio
`postgresql://utente:password@localhost:5432/workspace`. Usa un ruolo
dedicato con permessi di creazione nello schema e TLS con certificato
verificato per connessioni remote. Al primo avvio vengono create le tabelle,
la protezione delle pubblicazioni e la bozza iniziale. Il cambio di driver
non trasferisce dati esistenti. Per i test usa `TEST_DATABASE_URL` solo
con un database di prova separato e vuoto. Il test scrive dati persistenti.

### Autenticazione indipendente

Scegli una modalità per servizio. Le variabili mancanti o modalità
sconosciute bloccano l'avvio. Prima di attivare i ruoli ogni identità ammessa ha accesso all'intero
catalogo, incluse scrittura e pubblicazione. Il controllo web si applica
anche a documentazione, versioni pubblicate, risorse statiche ed endpoint GUI.
`WEB_AUTH=none` disabilita il controllo web. MCP su stdio resta locale
e il trasporto HTTP viene avviato solo esplicitamente.

| Modalità | GUI | MCP HTTP |
|---|---|---|
| `managed` | Moduli password e API key | Basic e X-API-Key dal registro condiviso |
| `basic` | `WEB_USER`, `WEB_PASSWORD` e finestra del browser | `MCP_USER`, `MCP_PASSWORD` con header Authorization Basic |
| `apikey` | `WEB_API_KEY` tramite modulo di login o header X-API-Key | `MCP_API_KEY` tramite header X-API-Key |
| `openid` | `WEB_OIDC_ISSUER`, `WEB_OIDC_CLIENT_ID`, `WEB_OIDC_CLIENT_SECRET` | `MCP_OIDC_ISSUER`, `MCP_OIDC_AUDIENCE`, `MCP_OIDC_JWKS_URI`, `MCP_OIDC_SCOPE` (predefinito `mcp`) |

Per OpenID Connect web registra un client confidenziale con discovery HTTPS,
Authorization Code, PKCE S256 e callback `http://127.0.0.1:8080/auth/callback`
oppure `WEB_ORIGIN` seguito da `/auth/callback`. Limita gli utenti ammessi
presso il provider. Le sessioni web per API key e OpenID sono locali a una
istanza, durano al massimo un'ora e terminano al riavvio. **Esci** revoca la
sessione locale. La sessione del provider resta indipendente.

Per MCP usa un client capace di inviare `Authorization: Bearer <access_token>`.
Il client ottiene il token dal provider. Configura una audience dedicata
all'API, diversa dal client web. Servono JWT RS256 o ES256 con firma valida
sulle chiavi JWKS HTTPS configurate, emittente e audience attesi, scadenza,
soggetto e scope richiesto. Non inviare l'ID token del login web.
Il server non fornisce un flusso interattivo di acquisizione token MCP.

Per accesso remoto usa un reverse proxy HTTPS davanti alle porte loopback.
Imposta `WEB_ORIGIN` e/o `MCP_ORIGIN` all'origine HTTPS esatta, senza slash
finale. Il proxy deve preservare Host, sovrascrivere X-Forwarded-Proto con
https e limitare i tentativi di accesso. Configura `WEB_ORIGIN` anche sul
processo MCP per generare i link pubblicati corretti. Tieni i segreti fuori
dal codice e usa credenziali separate e casuali per i due servizi.


#### Protezioni HTTP

Le richieste web che modificano lo stato devono provenire dall'origine
configurata. In aggiunta, le sessioni con cookie (`apikey`, `managed` e
`openid`) richiedono un token CSRF associato alla sessione e rigenerato al
login. Il modulo di login invia il token nascosto; la GUI usa in automatico
l'header `X-Workspace-CSRF` ricevuto da una risposta autenticata. I client
HTTP che usano una sessione devono ripetere questo header sulle scritture
(incluso logout); l'autenticazione diretta tramite header continua a
funzionare senza token di sessione. OpenID mantiene PKCE, state e nonce.
Le credenziali d'ambiente sono confrontate in tempo costante tramite buffer
di uguale dimensione, senza hash; le credenziali oltre 16384 unità UTF-16
sono rifiutate (oltre ai limiti HTTP). Le password degli utenti del registro restano protette
con scrypt. Non sono necessarie migrazioni dei dati.

Il rate limiting è attivo anche in modalità web senza login. In caso di
superamento il server risponde `429` con `Retry-After`. I limiti sono per
processo e per finestra temporale (`RATE_LIMIT_WINDOW_MS`, default 60000).
I massimali globali coprono tutti i client; gli altri si applicano
all'indirizzo IP del peer diretto (dietro un reverse proxy possono essere
condivisi da più utenti). L'applicazione non usa `X-Forwarded-For` per la
scelta del budget: applicare limiti per IP utente anche al proxy HTTPS.

| Variabile | Default per finestra |
|---|---:|
| `WEB_RATE_LIMIT` | 1800 |
| `MCP_RATE_LIMIT` | 600 |
| `WEB_AUTH_FAILURE_LIMIT`, `MCP_AUTH_FAILURE_LIMIT` | 60 ciascuno |
| `WEB_LOGIN_LIMIT` (login form/callback) | 20 |
| `WEB_LOGOUT_LIMIT` | 120 |
| `WEB_HEAVY_LIMIT`, `MCP_HEAVY_LIMIT` | 240 ciascuno |

I limiti accettano interi positivi fino a 100000; la finestra può essere
tra 100 e 3600000 ms. Regolare i valori in base al traffico reale e alle
repliche. La revisione dei contratti ammette al massimo quattro lavori
contemporanei per processo. I file Swagger serviti sono limitati agli asset
browser necessari; metadata e sorgenti non necessari non sono pubblicati.

### Utenti locali e API key

Gli amministratori globali configurati in `RBAC_ADMINS` gestiscono il
registro comune a GUI e MCP. La configurazione seguente abilita il login
web con password o API key e l'accesso MCP HTTP con Basic o X-API-Key.
Sostituisci i segnaposto con segreti distinti. Mantieni almeno un accesso
amministrativo esterno al registro e configura lo stesso database e lo
stesso elenco di amministratori su tutti i processi.

```dotenv
WEB_AUTH=managed
WEB_USER=admin
WEB_PASSWORD=<password-iniziale>
MCP_AUTH=managed
MCP_API_KEY=<chiave-iniziale>
RBAC_ADMINS=["web:basic:admin","mcp:apikey:default"]
```

Con `managed`, le credenziali iniziali singole per servizio sono facoltative.
Per questa modalità non si usano le mappe `*_ACCOUNTS`. Le modalità
`basic` e `apikey` accettano anche le rispettive credenziali del registro,
oltre alle credenziali configurate nell'ambiente. I login OpenID continuano
a dipendere dal provider. Le identità esterne e quelle configurate nelle
variabili d'ambiente si gestiscono alla fonte. MCP stdio conserva la propria
identità `stdio:local`.

1. In **Utenti e API key** scegli il tipo, inserisci un nome e crea
   l'identità. Sono ammessi da 1 a 64 caratteri ASCII, con lettera o cifra
   iniziale e poi lettere, cifre, punti, trattini o underscore.
2. Copia subito la password generata o la chiave e conservala in un gestore
   di segreti. Il valore viene restituito solo alla creazione o al rinnovo.
   Evita la registrazione delle risposte MCP che contengono credenziali.
3. Premi **Assegna ruoli**, scegli il namespace e assegna il ruolo. Ripeti
   per ogni gruppo desiderato. Utenti e chiavi sono identità indipendenti
   senza accesso iniziale. Un ruolo assegnato vale su entrambi i servizi
   quando il metodo di autenticazione è abilitato.

Il registro conserva un verificatore scrypt per la password e un digest
SHA-256 per le chiavi casuali da 256 bit. Le modifiche all'identità
invalidano le sessioni precedenti. Rinomina, sospensione e rotazione
mantengono le assegnazioni. L'eliminazione di un utente e la revoca di
una chiave sono definitive e cancellano i ruoli collegati. Ricreare il
nome genera un identificatore diverso.

| Operazione MCP | Utenti | API key | Argomenti |
|---|---|---|---|
| Elenco | `list_users` | `list_api_keys` | Nessuno |
| Creazione | `create_user` | `create_api_key` | `name` |
| Modifica | `update_user` | `update_api_key` | `subject` e almeno uno tra `name` e `enabled` |
| Rinnovo | `reset_password` | `rotate_api_key` | `subject` |
| Rimozione | `delete_user` | `revoke_api_key` | `subject` |

Per esempio, chiama `create_api_key` con `{"name":"report"}`. Conserva
`secret` per l'autenticazione e passa il valore di `subject` restituito a
`set_namespace_roles` con `namespace` uguale a `Provisioning` e ruolo
`viewer`. Usa il campo `subject` anche per le operazioni successive.

### Ruoli e permessi per namespace

Per attivare il controllo configura l'autenticazione e `RBAC_ADMINS` con un
array JSON di amministratori globali. Usa lo stesso elenco per GUI, MCP HTTP
e stdio. Aggiorna tutti i processi prima di attivare i ruoli. Esempio
con due utenti web e due client MCP, sostituendo i segnaposto con segreti
distinti prima dell'avvio.

```dotenv
WEB_AUTH=basic
WEB_ACCOUNTS={"anna":"<password-anna>","luca":"<password-luca>"}
MCP_AUTH=apikey
MCP_ACCOUNTS={"gestore":"<chiave-gestore>","report":"<chiave-report>"}
RBAC_ADMINS=["web:basic:anna","mcp:apikey:gestore"]
```

**L'attivazione viene registrata nel database**. Una volta attivata, omettere
`RBAC_ADMINS` non ripristina l'accesso libero. Per recuperare l'accesso
amministrativo correggi l'elenco nell'ambiente e riavvia i servizi.
L'accesso anonimo non ha ruoli. Prima dell'attivazione rimane valido il
comportamento originale. Il controllo si applica ai servizi dell'applicazione.
Limita separatamente l'accesso diretto al database, ai file e al processo.

| Identità verificata | Formato per le assegnazioni |
|---|---|
| Registro condiviso | `user:<uuid>` o `key:<uuid>` restituito alla creazione |
| Basic | `web:basic:anna` o `mcp:basic:anna` |
| API key | `web:apikey:nome` o `mcp:apikey:nome`. La chiave singola usa il nome `default` |
| OpenID Connect | `oidc:<iss>#<sub>` dai claim verificati. La stessa coppia identifica il medesimo soggetto sui due servizi |
| MCP stdio | `stdio:local`, condiviso dai processi locali abilitati |

Gli oggetti JSON `WEB_ACCOUNTS` e `MCP_ACCOUNTS` associano un nome a una
password o a una chiave, in base alla modalità scelta, e sostituiscono le
credenziali singole. Non riutilizzare i nomi per persone diverse. Una
rotazione del segreto conserva i ruoli associati al nome.

Dalla GUI apri **Ruoli e permessi**, seleziona il namespace, inserisci
l'identità e scegli il ruolo. **Modifica** sostituisce l'assegnazione,
**Revoca** rimuove l'accesso. Ogni identità riceve un solo ruolo per
namespace. I controlli si applicano a ogni richiesta, la GUI si riallinea
automaticamente. Senza assegnazione il namespace è escluso dal catalogo.
Le revoche non possono ritirare copie già scaricate.

| Ruolo | Permessi cumulativi |
|---|---|
| `viewer` | Consulta YAML, anteprima, cronologia e versioni pubblicate |
| `editor` | Crea, importa e modifica bozze e singoli elementi OpenAPI |
| `publisher` | Pubblica versioni immutabili |
| `admin` | Gestisce ruoli e descrizione. Per spostare un'API serve questo ruolo su entrambi i namespace |

Gli amministratori globali hanno accesso completo e sono gli unici che
possono creare, rinominare o eliminare namespace. La rinomina conserva le
assegnazioni, l'eliminazione le cancella. Gli URL pubblicati rimangono
stabili e seguono le autorizzazioni della destinazione. La radice Generale
ha permessi propri. Specifica `apiFile` nelle chiamate MCP quando la bozza
predefinita non è accessibile.

| Strumento MCP | Argomenti |
|---|---|
| `my_permissions` | Nessuno. Restituisce identità, stato e ruoli visibili |
| `list_namespace_roles` | `namespace` |
| `set_namespace_roles` | `namespace`, `subject`, `role` |
| `revoke_namespace_roles` | `namespace`, `subject` |

Per Generale usa `"namespace":""`. Per concedere al client report la
lettura di Provisioning usa `set_namespace_roles` con
`{"namespace":"Provisioning","subject":"mcp:apikey:report","role":"viewer"}`.

### Registro attività

Apri **Registro attività** per vedere gli eventi in ordine dal più recente.
I filtri si combinano. Inserisci l'identità esatta o il nome di un utente
locale, il namespace (`/` per Generale) e il percorso corrente del file.
Seleziona un file nella tabella per cercare tramite ID permanente anche dopo
spostamenti e rinomine. Il filtro del namespace considera sia l'origine sia
la destinazione. **Azzera** rimuove i filtri. **Carica altri eventi** scorre
lo storico senza ripetere righe quando arrivano nuove modifiche.

Con il controllo dei ruoli attivo solo gli amministratori globali possono
consultare lo storico, che attraversa i namespace. Senza controllo dei ruoli
chi accede al catalogo può leggere anche il registro. La GUI senza login
registra `anonymous`, mentre MCP stdio usa `stdio:local`. Per distinguere
le persone usa credenziali individuali. L'ora è salvata in UTC e visualizzata
nel fuso del browser. Un nome locale viene conservato al momento dell'evento.
Per escludere omonimi usa l'identificatore dell'attore.

Il registro contiene le operazioni completate attraverso i servizi GUI,
MCP HTTP e MCP stdio a partire dall'aggiornamento. Comprende creazione,
importazione, modifica e pubblicazione di API, lettura delle specifiche e
delle versioni, apertura della documentazione, gestione di namespace,
ruoli, utenti e chiavi. Una rinomina genera un evento per il gruppo e uno
per ciascuna API coinvolta. Sono esclusi tentativi falliti, login, elenchi,
consultazioni del registro e controlli periodici senza variazioni. Le
modifiche locali non salvate e le scritture SQL dirette non vengono rilevate.

Ogni modifica e il relativo evento sono salvati nella stessa transazione
SQLite o PostgreSQL. I trigger bloccano aggiornamenti e cancellazioni del
registro. Non è prevista una scadenza automatica. Pianifica i backup e
monitora lo spazio del database. Lo storico riporta identificatori di
revisione, versione pubblicata e fino a 50 elementi strutturali cambiati
(`+` aggiunta, `-` rimozione, `~` modifica). Non archivia copie dello YAML,
valori dei campi, password o segreti delle chiavi. Percorsi, nomi delle
risorse e identità sono visibili agli utenti autorizzati.

Da MCP usa `list_audit_log`. Gli stessi filtri sono disponibili con
`POST /audit` in JSON. Esempio per le modifiche e letture del processo locale

```json
{"actor":"stdio:local","namespace":"Provisioning","apiFile":"Provisioning/orders.yaml","limit":25}
```

Tutti i campi sono facoltativi. Per Generale usa `"namespace":""`. Puoi
passare `apiId` al posto di `apiFile`. La risposta contiene `events` e
`next`. Ripeti la richiesta con `before` uguale a `next` finché `next` è
nullo. Il limite predefinito è 50 eventi, il massimo 100.

### Repository e namespace

Ogni namespace può contenere più file YAML. **Menu a sinistra** mostra i
namespace espandibili con il conteggio dei file e la bozza attiva evidenziata.
Cerca per nome del gruppo o del file e usa **+ Nuova API** nel gruppo per
precompilare la destinazione. **Menu in alto** ripristina i due selettori.
La posizione viene ricordata nel browser. Su schermi fino a 680 px l'albero
si dispone sopra l'editor per mantenere leggibile il codice.

Nel menu **Repository API** scegli prima il namespace e poi il file. Cambiando
namespace si apre il primo file in ordine alfabetico. Le bozze preesistenti
restano in **Generale (senza namespace)** e conservano gli URL pubblicati.

In **Nuova API** scegli una destinazione esistente o scrivi un nome nuovo.
Se manca, il namespace viene creato insieme alla bozza. Lascia vuoto il campo per Generale.
Sono ammessi da 1 a 64 caratteri ASCII, con una lettera o cifra iniziale,
poi lettere, cifre, trattini o underscore. Le maiuscole sono significative.
I ruoli per namespace sono disponibili su entrambi i database.

In **Gestione namespace** scegli **+ Nuovo namespace** per creare un gruppo
vuoto oppure seleziona un gruppo per cambiarne nome o descrizione (massimo
500 caratteri). Puoi eliminare solo gruppi vuoti. Generale è la radice
permanente. Selezionando un gruppo vuoto nel menu si apre **Nuova API**.

Per spostare una bozza scegli **API da spostare** e **Nuova destinazione**,
poi **Sposta API**. Un file omonimo blocca lo spostamento. L'editor segue
le modifiche al percorso senza ricaricare il testo. I link alle bozze usano
il percorso nuovo. Gli URL delle pubblicazioni YAML e della documentazione
restano validi anche se il percorso precedente viene riutilizzato. Usa gli
URL restituiti dalla GUI o da MCP perché la chiave pubblica è permanente.

| Strumento MCP | Argomenti | Effetto |
|---|---|---|
| `list_namespaces` | Nessuno | Nome, descrizione e conteggio API dei gruppi espliciti |
| `create_namespace` | `name`, `description` facoltativa | Crea un gruppo vuoto |
| `update_namespace` | `name`, `description` | Aggiorna la descrizione |
| `rename_namespace` | `name`, `newName` | Rinomina il gruppo e aggiorna tutti i percorsi |
| `delete_namespace` | `name` | Elimina un gruppo vuoto |
| `move_api` | `apiFile`, `destination` | Sposta in un gruppo esistente o nella radice con `""` |

Al primo avvio dopo l'aggiornamento la migrazione SQLite registra i gruppi
già presenti. Riavvia sia la GUI sia MCP con la stessa versione del codice.

MCP usa la chiave completa restituita da `list_apis` per ogni operazione.
Ad esempio `Provisioning/ordini.yaml` ed `Ecommerce/ordini.yaml` hanno
revisioni e pubblicazioni indipendenti. Negli URL HTTP il separatore viene
codificato come `%2F`. Il menu **File** di Swagger modifica il documento
aperto. Per importare una nuova API nel repository usa **Nuova API**.

### Definizione API

Con **Nuova API** crea una bozza OpenAPI 3.1 o importa un file YAML
valido fino a 1 MiB. Dentro ogni namespace usa nomi distinti come `ordini.yaml` e `clienti.yml`.
Ogni documento è autonomo. Il selettore apre la bozza scelta nella scheda
corrente. **Salva** aggiorna solo quella bozza dopo la validazione.
Negli esempi seguenti **Salva openapi.yaml** indica il pulsante della bozza
iniziale. Il menu File permette di esportare una copia.
Le scritture HTTP richiedono la stessa origine locale e gli aggiornamenti
richiedono la revisione corrente. In caso di conflitto copia le modifiche
e integrale dopo aver ricaricato la bozza.

Con OpenAPI 3.1 vai in **Moduli API → Percorsi riutilizzabili**, assegna un
nome come `Catalog`, imposta metadati, server e parametri, poi usa
**Aggiungi metodo** e configura le operazioni. Conferma la voce e collegala
in **Percorsi condivisi** usando `#/components/pathItems/Catalog`.
Per eliminarla o rinominarla scollega prima i riferimenti. Applica le
modifiche e salva la bozza. La categoria è nascosta nei documenti 3.0.

### Editor OpenAPI 3.1 e JSON Schema

I documenti 3.1 usano Ace per lo YAML, Swagger UI 5 per l'anteprima e
lo stesso controllo strutturale del backend usato dal salvataggio e da MCP.
Se la bozza non supera la verifica, l'anteprima si interrompe fino alla
correzione. Per OpenAPI 3.0 rimane Swagger Editor. Quando cambia la versione
del formato tra 3.0 e 3.1 la pagina ricarica l'editor dopo il salvataggio
o alla sincronizzazione di una scheda senza modifiche locali.

Da Swagger Editor, **File → Import file** carica il documento nella bozza
corrente. Se il file usa OpenAPI 3.1 la pagina passa subito all'editor 3.1.
Il database cambia solo premendo **Salva**. Per conservare la bozza corrente
e registrare il file come API separata usa **Nuova API → Importa YAML**.

Anche in OpenAPI 3.1 la barra di Swagger Editor offre **File**, **Edit**,
**Insert** e **About**. File esporta il testo corrente anche prima del
salvataggio. Insert aggiorna la bozza nell’editor e può riformattare lo YAML.
Per rendere le modifiche disponibili a MCP premi **Salva**. I generatori
remoti di client e server sono disattivati nella vista 3.1.

In **Moduli API → Informazioni API** modifica il riepilogo. In **Schemi** o
negli schemi locali degli endpoint trovi tipi multipli (incluso null),
vincoli, riferimenti, proprietà annidate e obbligatorie, elementi degli array,
costanti, enumerazioni, esempi multipli ed estensioni x-examples.
Le sezioni facoltative si attivano con la relativa casella. In **Altri campi
JSON Schema** puoi modificare anche parole chiave e altre estensioni con
i controlli per oggetti, liste e valori tipizzati.

### Revisioni delle bozze YAML

**Revisioni** apre lo storico del file selezionato. Ogni creazione,
importazione o salvataggio che modifica il testo produce una copia integrale
numerata, inclusi commenti e formattazione. Sono indicati data, identità,
canale e operazione quando disponibili. Il numero di revisione è progressivo
per API e indipendente da `info.version` e dalle pubblicazioni.

1. Scegli la revisione di partenza e quella di destinazione. Il confronto
   evidenzia righe rimosse e aggiunte e riepiloga le sezioni OpenAPI cambiate.
   Per differenze molto estese possono apparire i due testi completi.
2. **Visualizza YAML** mostra il testo integrale della prima revisione.
   **Carica precedenti** estende l'elenco di entrambi i selettori.
3. **Ripristina** applica la prima revisione come nuova bozza dopo conferma
   e validazione. Le revisioni intermedie restano disponibili. Le versioni
   pubblicate e i loro URL rimangono invariati. In presenza di modifiche
   locali salva prima la bozza. Se un altro utente ha salvato nel frattempo,
   chiudi lo storico e controlla la bozza aggiornata prima di riprovare.

Ogni lettore autorizzato può consultare e confrontare lo storico. Il
ripristino richiede almeno il ruolo Editor. Lo storico segue l'API anche
quando cambia namespace e diventa accessibile ai lettori della destinazione.
Il registro attività riporta i numeri delle revisioni consultate, confrontate
o ripristinate. Le copie YAML complete risiedono nella tabella separata
`draft_revisions` senza scadenza automatica. Evita segreti nelle specifiche
e includi lo storico nella pianificazione di spazio e backup.

Al primo avvio, SQLite e PostgreSQL recuperano per ogni file le pubblicazioni
esistenti in ordine di versione (`legacy_release`) e la bozza corrente se
differente dall'ultima pubblicazione (`baseline`). Per la baseline viene
indicata la data di acquisizione. Le vecchie bozze non pubblicate già
sovrascritte non sono recuperabili dal registro attività.

| Strumento MCP | Argomenti | Risultato |
|---|---|---|
| `list_revisions` | `apiFile`, facoltativi `before` e `limit` | Revisioni dalla più recente e cursore `next` da passare come `before`. Limite predefinito 50, massimo 100 |
| `read_revision` | `apiFile`, `number` | YAML originale in `content[0].text` |
| `compare_revisions` | `apiFile`, `from`, `to` | Riepilogo `changes` e blocchi di testo `same`, `added`, `removed` |
| `restore_revision` | `apiFile`, `number`, `revision` | Nuova bozza e identificatore di contenuto |

Per ripristinare ad esempio r2 di `Ops/orders.yaml`, verifica il confronto,
poi chiama `read_openapi` sulla bozza corrente. Passa a `restore_revision`
il percorso esplicito, `number` uguale a 2 e il valore di
`structuredContent.revision` appena letto. A parità di contenuto questo
identificatore si ripete, mentre il numero identifica la singola revisione.
Il ripristino di un testo già identico alla bozza viene rifiutato.

### Pubblicazione

Apri **Pubblicazione** e scegli **Pubblica versione** per fissare una copia
della bozza salvata. Ogni API ha una propria numerazione progressiva
indipendente da `info.version`. Uno stesso contenuto si pubblica una volta.
La cronologia offre URL locali in sola lettura, per esempio
`http://127.0.0.1:8080/published/ordini.yaml/1.yaml`. Le versioni restano
immutate dopo i salvataggi successivi. Per consultarle il server locale
deve essere attivo. La POC è destinata all'uso locale senza autenticazione.

### Controlli prima della pubblicazione

La finestra **Pubblicazione** analizza il testo corrente e confronta la bozza
con la versione selezionata. Il confronto ignora ordine delle chiavi e
formattazione YAML. Evidenzia possibili incompatibilità come rimozioni di
operazioni, risposte o proprietà, nuovi obblighi e modifiche ai vincoli.
I valori lunghi vengono abbreviati nel confronto. Gli avvisi sono indicativi,
non garantiscono la compatibilità di tutti i client e non bloccano da soli
la pubblicazione. Le regole di validazione del backend restano vincolanti.

Il report mostra le relazioni tramite riferimenti e controlla con Ajv gli
esempi disponibili localmente, compresi quelli dei media type e i valori
delle mappe x-examples. Assume JSON Schema 2020-12 per OpenAPI 3.1.
Dialetti personalizzati, riferimenti esterni e formati applicativi possono
richiedere controlli manuali. Gli esempi non vengono inviati ai server
dichiarati. Per evitare blocchi, l'analisi viene interrotta dopo 5 secondi.

Ogni versione ha anche un collegamento **Documentazione** per consultare
la specifica con filtro e navigazione, ad esempio
`http://127.0.0.1:8080/docs/ordini.yaml/1`. I comandi per inviare richieste
alle API sono disattivati nella documentazione e nell'anteprima 3.1.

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
Usa `list_apis` per elencare le bozze. Passa `"apiFile": "ordini.yaml"`
a ogni strumento di lettura o scrittura per lavorare su quella bozza.
Se omesso, viene aperto `openapi.yaml` nella radice o, se spostato e non sostituito, nel suo nuovo gruppo. Ogni chiamata rilegge la bozza salvata. Le modifiche nel browser restano
locali fino al salvataggio. Il server MCP non richiede riavvio. Usa un singolo documento con percorsi
definiti direttamente in paths o tramite riferimenti locali. I riferimenti esterni non vengono risolti.

### Catalogo e pubblicazioni via MCP

Riavvia il processo MCP dopo l’aggiornamento per caricare gli strumenti.
Creazione, importazione e pubblicazione richiedono un nome esplicito.

| Strumento | Argomenti | Risultato |
| --- | --- | --- |
| `create_api` | `apiFile`, facoltativi `title` e `version` | Bozza OpenAPI 3.1 vuota con titolo predefinito dal nome del file e `info.version` pari a `1.0.0` |
| `import_api` | `apiFile`, `yaml` | Nuova bozza dal testo YAML completo, fino a 1 MiB |
| `publish_api` | `apiFile`, `revision` | Numero progressivo della versione immutabile, data UTC e URL locale |
| `list_versions` | `apiFile` | `structuredContent.versions` dalla pubblicazione più recente |
| `read_version` | `apiFile`, `version` intero positivo | YAML pubblicato in `content[0].text` |

Per esempio, chiama `create_api` con `{"apiFile":"ordini.yaml","title":"Ordini"}`.
Creazione e importazione restituiscono `structuredContent.apiFile` e
`structuredContent.revision`. Nessuna delle due sovrascrive una bozza.
Dopo le modifiche leggi la bozza con `read_openapi` e usa il nome e la revisione
corrente per `publish_api`. Una revisione superata o già pubblicata viene rifiutata.
Per rileggere la prima pubblicazione usa `read_version` con
`{"apiFile":"ordini.yaml","version":1}`. Il numero è indipendente da `info.version`.

MCP accede direttamente a SQLite anche a GUI spenta. Gli URL richiedono
`npm start` sulla porta 8080. Nella scheda visibile la GUI aggiorna il
selettore delle API o la cronologia aperta ogni due secondi.

## Test nel browser

GitHub Actions esegue i test HTTP/MCP e Chromium sulle PR e sui push a main.
Per riprodurre il test grafico dopo npm ci, esegui
`npx playwright install --with-deps chromium --only-shell` e
`npm run test:gui`. Il test usa una porta temporanea e modifica solo
una copia temporanea su disco, verificando anche la lettura MCP.

## Modificare il contratto via MCP

Dopo l'aggiornamento riavvia una volta il processo MCP per caricare il nuovo
strumento. Autorizza la scrittura solo per client fidati.

1. Chiama `read_openapi`. Conserva lo YAML in `content[0].text` e la
   versione in `structuredContent.revision` (serve un client che esponga i risultati strutturati).
2. Modifica lo YAML e chiama `save_openapi` con `yaml` (documento completo)
   e `revision` (versione letta). Il server valida e sostituisce solo
   la bozza selezionata, con lo stesso limite di 1 MiB della GUI.
3. In caso di conflitto rileggi il file e integra le modifiche prima di riprovare.

La scheda visibile controlla la versione ogni due secondi. Se ci sono
modifiche locali conserva la bozza e mostra un avviso. Altrimenti aggiorna
editor e anteprima. Le scritture da GUI e MCP usano un aggiornamento
atomico condizionato alla revisione della bozza in SQLite.

## Singoli endpoint via MCP

Riavvia il server dopo l'aggiornamento. Passa a ogni strumento il percorso
`path`, il metodo HTTP `method` e la `revision` di read_openapi o dell'ultima
scrittura riuscita. Non occorre trasmettere il documento completo.

| Strumento | Argomenti aggiuntivi | Effetto |
| --- | --- | --- |
| add_endpoint | `operation` | Crea una nuova operazione, rifiutando i duplicati |
| update_endpoint | `changes` | Sostituisce solo i campi indicati. Un valore null elimina il campo |
| delete_endpoint | Nessuno | Rimuove il metodo e, se vuoto, il percorso |

Per esempio, per aggiungere un controllo di stato usa add_endpoint con
questi argomenti, sostituendo il segnaposto con la revisione corrente.

```json
{
  "path": "/health",
  "method": "GET",
  "revision": "<revision>",
  "operation": {
    "summary": "Check health",
    "responses": { "200": { "description": "Healthy" } }
  }
}
```

Per rinominarne la descrizione breve usa update_endpoint con gli stessi
path e method, la nuova revision e `"changes": {"summary": "Service status"}`.
Gli oggetti annidati come responses vengono sostituiti per intero se forniti.
I percorsi con riferimento locale modificano la destinazione condivisa. Il server modifica l'albero YAML, valida e salva atomicamente
il file. La serializzazione può normalizzare la formattazione.

## Schemi in components/schemas via MCP

Riavvia il server dopo l'aggiornamento. Usa il nome dello schema in
`name` e la `revision` restituita da read_openapi o dall'ultima scrittura.

- `add_schema` crea lo schema, incluse le sezioni mancanti. Esempio di argomenti
  con un segnaposto per la revisione corrente

  ```json
  {
    "name": "Shipment",
    "revision": "<revision>",
    "schema": {
      "type": "object",
      "properties": { "trackingCode": { "type": "string" } }
    }
  }
  ```

- `update_schema` accetta `changes`, ad esempio
  `{"description":"Spedizione","deprecated":null}`. I campi omessi rimangono
  invariati. Un valore null elimina il campo. Se specifichi properties,
  fornisci tutte le proprietà da conservare.
- `delete_schema` richiede solo name e revision. Prima di eliminare uno
  schema aggiorna gli eventuali riferimenti locali che puntano a esso.

Il server valida il documento prima di salvarlo. Una revisione superata,
uno schema duplicato o un riferimento locale non risolto bloccano
la scrittura. La GUI aggiorna la sezione Schemas se non hai bozze aperte.

## Parametri riutilizzabili in components/parameters via MCP

Riavvia il server dopo l'aggiornamento. Passa a ogni operazione la
`revision` di read_openapi o dell'ultima scrittura riuscita. Il campo
`name` identifica il componente, mentre `parameter.name` è il nome HTTP.

Per esempio, chiama `add_parameter` con questi argomenti sostituendo il
segnaposto con la revisione corrente.

```json
{
  "name": "PageLimit",
  "revision": "<revision>",
  "parameter": {
    "name": "limit",
    "in": "query",
    "description": "Page size",
    "schema": { "type": "integer", "minimum": 1 }
  }
}
```

Per usare il parametro aggiungi `{"$ref":"#/components/parameters/PageLimit"}`
all'elenco parameters dell'operazione tramite update_endpoint, includendo
anche i parametri esistenti. Swagger Editor mostra il componente nello YAML
e la descrizione nell'anteprima delle operazioni che lo usano.

- `update_parameter` riceve name, revision e changes, ad esempio
  `{"description":"Maximum items","deprecated":null}`. I campi omessi
  restano invariati. Null rimuove un campo. Gli oggetti annidati come
  schema vengono sostituiti per intero.
- `delete_parameter` riceve name e revision. Rimuovi prima i riferimenti
  al componente. Se la validazione fallisce il file resta invariato.

## Risposte riutilizzabili in components/responses via MCP

Riavvia il server dopo l'aggiornamento. Passa a ogni chiamata la
`revision` di read_openapi o dell'ultima scrittura riuscita. Il campo
`name` identifica la risposta riutilizzabile. Il codice HTTP si assegna
nell'operazione che la usa.

Per creare una risposta con `add_response`, sostituisci il segnaposto
con la revisione corrente.

```json
{
  "name": "ServiceError",
  "revision": "<revision>",
  "response": { "description": "Service unavailable" }
}
```

Per collegarla a un endpoint, usa `update_endpoint` e aggiungi
`"503": {"$ref": "#/components/responses/ServiceError"}` a
`changes.responses`, includendo anche tutte le risposte da conservare.

- `update_response` riceve name, revision e changes, ad esempio
  `{"description":"Retry later","headers":null}`. I campi omessi restano
  invariati. Null rimuove un campo. Se modifichi content o headers, invia
  l'intero oggetto per quel campo.
- `delete_response` riceve name e revision. Prima di eliminare una risposta
  rimuovi i riferimenti locali. Se la validazione fallisce il file resta invariato.

La GUI mostra il componente nello YAML e aggiorna la descrizione nelle
operazioni che lo usano, anche se il pannello è già aperto.

## Request body riutilizzabili in components/requestBodies via MCP

Riavvia il server dopo l'aggiornamento. Passa a ogni chiamata il nome
del componente in `name` e la `revision` ottenuta da read_openapi o
dall'ultima scrittura riuscita.

Per creare un componente con `add_request_body`, sostituisci il segnaposto
con la revisione corrente.

```json
{
  "name": "ProjectInput",
  "revision": "<revision>",
  "requestBody": {
    "description": "Dati del progetto",
    "required": true,
    "content": {
      "application/json": {
        "schema": { "type": "object", "properties": { "name": { "type": "string" } } }
      }
    }
  }
}
```

Per collegarlo a un endpoint POST esistente usa `update_endpoint` con
`"changes": {"requestBody":{"$ref":"#/components/requestBodies/ProjectInput"}}`.
L'anteprima dell'operazione mostra il contenuto del componente.

- `update_request_body` riceve name, revision e changes, ad esempio
  `{"description":"Nuovo progetto","required":false}`. I campi omessi
  restano invariati. Null elimina un campo facoltativo. Se modifichi
  content, fornisci l'intera mappa dei tipi di contenuto.
- `delete_request_body` riceve name e revision. Prima di eliminarlo rimuovi
  i riferimenti dalle operazioni, ad esempio con `update_endpoint` e
  `"changes":{"requestBody":null}`. Se la validazione fallisce il file resta invariato.

## Header riutilizzabili in components/headers via MCP

Riavvia il server dopo l'aggiornamento. Passa a ogni chiamata il nome
del componente in `name` e la `revision` di read_openapi o dell'ultima
scrittura riuscita.

Per creare un header con `add_header`, sostituisci il segnaposto con la
revisione corrente.

```json
{
  "name": "RateLimit",
  "revision": "<revision>",
  "header": {
    "description": "Numero massimo di richieste",
    "schema": { "type": "integer" },
    "example": 100
  }
}
```

Assegna il nome HTTP nella mappa headers della risposta, ad esempio
`"X-Rate-Limit": {"$ref":"#/components/headers/RateLimit"}`. Conserva
gli altri header quando invii la mappa tramite update_response.
L'oggetto header non contiene i campi name e in.

- `update_header` riceve name, revision e changes, ad esempio
  `{"description":"Limite orario","example":null}`. I campi omessi restano
  invariati. Null elimina un campo. Se modifichi schema, invialo per intero.
- `delete_header` riceve name e revision. Prima di eliminare un header
  rimuovi i riferimenti locali. Se la validazione fallisce il file resta invariato.

Swagger Editor mostra il componente nello YAML e il nome HTTP con la
descrizione nell'anteprima della risposta che lo usa.

## Esempi riutilizzabili in components/examples via MCP

Riavvia il server dopo l'aggiornamento. Usa il nome del componente in
`name` e la `revision` di read_openapi o dell'ultima scrittura riuscita.

Per creare un esempio con `add_example`, sostituisci il segnaposto con
la revisione corrente.

```json
{
  "name": "ProjectSample",
  "revision": "<revision>",
  "example": {
    "summary": "Progetti disponibili",
    "value": [{ "name": "Atlas" }]
  }
}
```

Per usarlo nella risposta JSON di GET /projects, aggiungi
`"examples": {"project": {"$ref": "#/components/examples/ProjectSample"}}`
accanto a schema in content → application/json. Quando usi update_endpoint,
includi tutte le risposte da conservare in changes.responses.

- `update_example` riceve name, revision e changes, ad esempio
  `{"value":[{"name":"Orion"}]}`. I campi omessi restano invariati.
  Il nuovo valore sostituisce l'intero valore precedente. Null rimuove
  un campo. Per passare a externalValue, rimuovi value nella stessa modifica.
- `delete_example` riceve name e revision. Prima di eliminare un esempio
  rimuovi i riferimenti locali. Se la validazione fallisce il file resta invariato.

La GUI aggiorna lo YAML e il valore JSON nell'anteprima della risposta aperta.

## Schemi di sicurezza in components/securitySchemes via MCP

Riavvia il server dopo l'aggiornamento. Passa a ogni chiamata il nome
del componente in `name` e la `revision` di read_openapi o dell'ultima
scrittura riuscita. Configura solo la definizione, senza chiavi o token reali.

Per creare uno schema con `add_security_scheme`, sostituisci il segnaposto
con la revisione corrente.

```json
{
  "name": "ProjectKey",
  "revision": "<revision>",
  "securityScheme": {
    "type": "apiKey",
    "in": "header",
    "name": "X-Project-Key"
  }
}
```

Swagger Editor mostra la definizione in **Authorize**. Crearla non modifica
i requisiti delle operazioni. Per richiedere lo schema su un endpoint puoi
usare update_endpoint con `"changes":{"security":[{"ProjectKey":[]}]}`.
Questo sostituisce tutti i requisiti dell'operazione. La POC descrive
il contratto e non implementa l'autenticazione del backend.

- `update_security_scheme` riceve name, revision e changes, ad esempio
  `{"name":"X-Updated-Key"}` cambia il nome dell'header HTTP. Il componente
  resta ProjectKey. Null rimuove un campo. Invia gli oggetti annidati
  come flows per intero.
- `delete_security_scheme` riceve name e revision. Prima di eliminarlo,
  aggiorna i requisiti security globali e delle operazioni che lo usano.
  Il salvataggio rifiuta i riferimenti a schemi mancanti.

## Link riutilizzabili in components/links via MCP

Riavvia il server dopo l'aggiornamento. Passa a ogni chiamata il nome
del componente in `name` e la `revision` di read_openapi o dell'ultima
scrittura riuscita.

Per creare un link con `add_link`, sostituisci il segnaposto con la
revisione corrente.

```json
{
  "name": "BrowseProjects",
  "revision": "<revision>",
  "link": {
    "operationId": "listProjects",
    "description": "Mostra i progetti"
  }
}
```

Per collegarlo a una risposta aggiungi
`"links":{"browse":{"$ref":"#/components/links/BrowseProjects"}}`
alla risposta tramite update_endpoint o update_response, preservando
le altre voci. Swagger Editor mostra il link nella colonna Links.

- `update_link` riceve name, revision e changes. Per cambiare destinazione
  usa ad esempio `{"operationId":null,"operationRef":"#/paths/~1projects/get"}`.
  Un link definito direttamente richiede uno solo tra operationId e
  operationRef. Null rimuove un campo. Le mappe come parameters vanno
  inviate per intero se modificate.
- `delete_link` riceve name e revision. Prima di eliminare un link rimuovi
  i riferimenti locali al componente. Se la validazione fallisce il file
  resta invariato.

## Callback riutilizzabili in components/callbacks via MCP

Riavvia il server dopo l'aggiornamento. Passa a ogni chiamata il nome
del componente in `name` e la `revision` di read_openapi o dell'ultima
scrittura riuscita.

Per creare un callback con `add_callback`, sostituisci il segnaposto
con la revisione corrente.

```json
{
  "name": "ProjectEvents",
  "revision": "<revision>",
  "callback": {
    "{$request.query.callbackUrl}": {
      "post": {
        "summary": "Notifica il client",
        "responses": { "204": { "description": "Notifica ricevuta" } }
      }
    }
  }
}
```

Per collegarlo a un'operazione che accetta il parametro query callbackUrl,
aggiungi `"callbacks":{"onEvent":{"$ref":"#/components/callbacks/ProjectEvents"}}`
a changes di update_endpoint, includendo eventuali altri callback da
conservare. La scheda **Callbacks** di Swagger Editor mostra il contratto.
La POC non invia notifiche HTTP.

- `update_callback` riceve name, revision e changes. Ogni chiave di changes
  è un'espressione come `{$request.query.callbackUrl}`. Il valore sostituisce
  l'intero Path Item, quindi includi tutti i metodi da conservare. Null
  rimuove l'espressione. Le altre espressioni restano invariate.
- `delete_callback` riceve name e revision. Prima di eliminare un callback,
  rimuovi i riferimenti locali al componente. Se la validazione fallisce
  il file resta invariato.

## Navigazione e modifiche mirate

Dopo il riavvio del server, usa `list_entries` con `{"path":[]}` per
elencare le chiavi principali. `get_entry` restituisce una voce e la sua
revision. Usa stringhe per le chiavi (anche "200") e numeri per gli
indici delle liste. Gli slash nei percorsi HTTP non vanno suddivisi.

Per esempio, passa a `edit_entries` la revisione appena letta e le azioni
da eseguire in ordine. Il server valida il risultato e salva una sola volta.
Se una modifica fallisce, il file rimane invariato.

```json
{
  "revision": "<revision>",
  "edits": [
    {"action":"replace","path":["info","title"],"value":"Catalogo"},
    {"action":"add","path":["servers"],"value":[{"url":"/v1"}]},
    {"action":"replace","path":["paths","/projects","get","summary"],"value":"Elenca progetti"}
  ]
}
```

Si possono inviare da 1 a 100 azioni. Il contenitore deve esistere.
Usa add per nuove chiavi o per accodare alla lunghezza corrente della lista,
replace per sostituire una voce e remove per eliminarla. Dopo la rimozione
gli indici successivi diminuiscono di uno.

Nella GUI apri **Struttura API**, cerca una chiave o un percorso e seleziona
la voce. I testi sono modificabili direttamente. Per oggetti, elenchi e
nuove voci usa un frammento YAML. Conferma ogni voce, scegli **Applica
all’editor** e controlla l'anteprima prima di **Salva openapi.yaml**.
Annulla chiude la finestra scartando le modifiche della finestra.
La sincronizzazione automatica si sospende durante la modifica strutturata.

## Moduli grafici per endpoint e componenti

Apri **Moduli API**. Scegli Endpoint o una delle nove categorie di
componenti OpenAPI 3.0. Seleziona una voce esistente oppure **+ Nuova voce**.
Per un endpoint scegli metodo e percorso. Per i componenti inserisci il nome.

Ogni riga contiene il nome del campo, il tipo di valore e il controllo
per modificarlo. Usa **+ Campo** per aggiungere una proprietà, **+ Elemento**
per le liste e **×** per rimuovere un campo. Scegli **Riferimento** per
selezionare un componente della bozza. Cambiare il tipo azzera il valore
della riga. I nomi dei campi seguono OpenAPI, ad esempio summary e responses.

1. Premi **Conferma voce** per ogni aggiunta o modifica. **Elimina voce**
   rimuove la voce dalla bozza dopo conferma.
2. Aggiorna anche i riferimenti se rinomini o elimini un componente.
3. **Applica all’editor** valida il gruppo di modifiche senza scrivere su disco.
4. Controlla l'anteprima e premi **Salva openapi.yaml** per salvare
   la bozza letta da MCP.

**Annulla** scarta la bozza del modulo. Durante la modifica il refresh è
sospeso. Se MCP salva nel frattempo, il controllo di versione protegge il
file. I moduli ricostruiscono la voce confermata e possono cambiarne la
formattazione o rimuoverne i commenti. Usa Swagger Editor per modifiche
che richiedono la conservazione di commenti e ancore YAML.

## Sezioni globali in Moduli API

Scegli una categoria dal menu. Conferma ogni sezione prima di cambiare
categoria. Le modifiche restano in bozza fino a **Applica all’editor** e
**Salva openapi.yaml**. MCP rilegge il file salvato alla chiamata successiva.

| Categoria | Controlli |
| --- | --- |
| Informazioni API | Titolo e versione obbligatori, descrizione e termini di servizio |
| Server | Aggiunta, modifica, ordine e rimozione di URL e descrizioni |
| Tag | Aggiunta, modifica, ordine e rimozione di tag con nomi univoci |
| Sicurezza globale | Alternative, schemi da richiedere insieme e scope OAuth o OpenID Connect |
| Documentazione esterna | URL obbligatorio e descrizione |

In **Altri campi** usa i controlli tipizzati per proprietà aggiuntive, ad
esempio contact e license in info, variables nei server ed externalDocs nei
tag. Modificare la definizione globale di un tag non rinomina i tag delle
operazioni. **Elimina voce** elimina l'intera sezione facoltativa dalla
bozza. I pulsanti Rimuovi agiscono su un solo elemento.

Per configurare security, definisci prima gli schemi nella categoria
**Sicurezza**. In **Sicurezza globale** aggiungi un'alternativa e seleziona
uno o più schemi. Tutti gli schemi della stessa alternativa sono richiesti
insieme. Basta soddisfare una delle alternative. Inserisci uno scope per
riga per OAuth o OpenID Connect. **Accesso anonimo** crea un'alternativa
vuota. Una lista senza alternative non richiede autenticazione globale.
I singoli endpoint possono avere requisiti propri.

## Moduli per la singola operazione

In **Moduli API → Endpoint** scegli il metodo e il percorso. I quattro
pannelli modificano solo l'operazione selezionata. I parametri comuni al
percorso e gli altri metodi rimangono invariati.

- **Parametri** permette di aggiungere o rimuovere parametri in query,
  percorso, header e cookie. I parametri di percorso sono obbligatori.
  Usa il nome indicato tra parentesi graffe nel percorso.
- **Corpo richiesta** permette di scegliere Assente, Definizione locale
  o Riferimento. In locale imposta descrizione, obbligatorietà e formati.
- **Risposte** associa codici come 201, 4XX o default a una risposta
  locale o riutilizzabile. Deve rimanere almeno una risposta.
- **Sicurezza endpoint** permette di ereditare i requisiti globali
  (security omesso), impostare accesso pubblico (lista vuota) o definire
  alternative con schemi e scope. Ogni alternativa richiede tutti gli
  schemi selezionati al suo interno.

Il menu Riferimento elenca i componenti della categoria pertinente nella
bozza. I formati di corpo e risposta supportano schemi locali e condivisi.
Per una lista, scegli Array e usa Altri campi per personalizzare items
(stringa per impostazione iniziale). Usa Altri campi anche per esempi,
header e link. Le voci locali e i riferimenti restano separati fino alla
conferma, che conserva la modalità selezionata.

Premi **Conferma voce**, **Applica all’editor** e **Salva openapi.yaml**.
MCP legge le modifiche dal file salvato. Dopo una modifica esterna, attendi
l'aggiornamento dell'editor e riapri i moduli per vedere i nuovi valori.

## Esempi, header, link e callback per operazione

In **Moduli API → Endpoint** seleziona un metodo e un percorso.
Per ogni voce scegli una definizione locale o un riferimento al componente
già confermato nella bozza.

- **Esempi** compare nei parametri, negli header e in ogni formato di
  richiesta e risposta. Scegli un valore singolo oppure esempi con nome.
  Il selettore del tipo consente anche oggetti e liste. Un esempio con
  nome può usare un URL esterno al posto del valore locale.
- **Header risposta** definisce il nome HTTP, la descrizione, lo schema
  e gli esempi per un codice di risposta. Per un header di richiesta usa
  invece Parametri con posizione Header.
- **Link risposta** associa un nome a un ID operazione o a un riferimento
  di operazione. Seleziona un suggerimento o inserisci la destinazione.
  Usa i campi tipizzati per i parametri del link.
- **Callback endpoint** gestisce un elenco di espressioni. Adatta il
  valore iniziale al parametro URL della tua API. Scegli il metodo e
  modifica riepilogo, risposte e altri campi con i controlli grafici.
  Gli ulteriori metodi della stessa espressione sono in Altri campi.

Per una risposta o un corpo collegato tramite riferimento modifica il
componente nella relativa categoria. **Rimuovi** elimina la voce locale
o il suo riferimento, lasciando intatto il componente condiviso.
Conferma la voce, applica all'editor e salva il file per renderlo leggibile da MCP.

## Metadati, tag, server e documentazione per operazione

In **Moduli API → Endpoint** seleziona metodo e percorso. I quattro
pannelli operano solo sulla voce selezionata.

- **Metadati endpoint** gestisce operationId, riepilogo, descrizione
  multilinea e stato di deprecazione. Non specificato omette deprecated,
  mentre No salva false. Gli ID delle altre operazioni in paths non sono
  riutilizzabili. Se rinomini un ID, aggiorna i link che lo usano.
- **Tag endpoint** suggerisce i nomi globali e accetta tag locali.
  Usa le frecce per riordinarli e Rimuovi tag per eliminarli. Il registro
  globale dei tag resta invariato.
- **Server endpoint** permette di ereditare i server del percorso o
  dell'API oppure di definire un elenco locale ordinato. Inserisci URL
  e descrizione e usa Altri campi per eventuali variabili. Seleziona
  l'ereditarietà per rimuovere la configurazione locale.
- **Documentazione endpoint** permette di specificare URL, descrizione
  e campi aggiuntivi. Seleziona Assente per rimuovere externalDocs
  dall'operazione senza modificare la documentazione globale.

Premi **Conferma voce**, **Applica all’editor** e **Salva openapi.yaml**.
MCP può leggere il risultato con get_entry usando, ad esempio,
`"path":["paths","/projects","get"]`. Dopo una modifica esterna attendi
l'aggiornamento dell'editor e riapri i moduli.

## Impostazioni condivise a livello di percorso

Apri **Moduli API → Percorsi condivisi**. Scegli un percorso dalla lista
oppure usa **+ Nuova voce** per crearne uno.

- **Metadati percorso** mostra i metodi presenti e permette di impostare
  riepilogo e descrizione. Svuota un campo per rimuoverlo.
- **Server percorso** permette di ereditare i server globali oppure
  aggiungere, modificare, riordinare e rimuovere server condivisi.
  Per rimuovere l'intero elenco seleziona **Eredita dall’API**.
- **Parametri condivisi** accetta definizioni locali e riferimenti ai
  parametri riutilizzabili. I parametri di percorso sono obbligatori.
  Il nome deve corrispondere al segnaposto tra parentesi graffe.

I metodi mantengono gli eventuali server specifici e possono ridefinire
un parametro con lo stesso nome e la stessa posizione. **Rimuovi impostazioni
condivise** elimina solo summary, description, servers e parameters dal
percorso. Verifica che i segnaposto abbiano ancora i parametri necessari.

Premi **Conferma voce** per inserire le modifiche nella bozza, poi
**Applica all’editor** e **Salva openapi.yaml**. MCP legge il percorso
con get_entry e `"path":["paths","/projects"]`. Dopo una modifica esterna
tramite edit_entries, attendi l'aggiornamento dell'editor e riapri i moduli.

### Percorsi con riferimento locale

In **Percorsi condivisi** crea una voce con un percorso nuovo, ad esempio
`/alias`, e scegli una destinazione in **Riferimento percorso**, ad esempio
`#/paths/~1projects`. Conferma la voce. Puoi cambiare il riferimento o
eliminare la voce con **Elimina riferimento**. La destinazione rimane intatta.
Usa riferimenti JSON Pointer locali con ~1 per lo slash e ~0 per la tilde.

Le schede **Percorsi condivisi** ed **Endpoint** indicano la destinazione
e i percorsi coinvolti. Modificare un percorso collegato aggiorna la
definizione condivisa. Per separarlo prima di modificarlo scegli
**Crea copia indipendente**. Gli operationId condivisi ricevono un suffisso
come Copy1 per distinguerli. Controlla i link che devono puntare alla copia.

Anche list_operations e gli strumenti MCP add_endpoint, update_endpoint e
delete_endpoint seguono i riferimenti locali. get_entry ed edit_entries
operano sul documento letterale e permettono di leggere o cambiare il
campo $ref. Le modifiche salvate sono visibili dopo la sincronizzazione.

Il modulo risolve le catene locali in paths, nelle estensioni x- e in
components/pathItems per OpenAPI 3.1. Non espande riferimenti esterni o
percorsi che combinano un riferimento e campi locali diversi dalle estensioni.
In questi casi mostra il riferimento e consente di rimuoverlo. Le destinazioni
mancanti e le catene circolari vengono segnalate.

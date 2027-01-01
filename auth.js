import { authenticateLocal, active, managed } from './identities.js';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import session from 'express-session';
import memoryStore from 'memorystore';
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import { rateOptions } from './rate-limit.js';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import * as oidc from 'openid-client';

function required(env, key) {
  if (!env[key]?.trim()) throw Error(key + ' obbligatorio');
  return env[key];
}
function https(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password) throw Error('È richiesto HTTPS');
  return url;
}
// These environment credentials already exist in plaintext configuration; a
// process-local random HMAC key creates fixed-width comparison values without
// a reusable unkeyed password hash or expensive work per request.
const comparisonKey = randomBytes(32);
function digest(text) {
  return createHmac('sha256', comparisonKey).update(text).digest();
}
function equal(value, expected) {
  return typeof value === 'string' && typeof expected === 'string' &&
    timingSafeEqual(digest(value), digest(expected));
}

function csrfToken(req) {
  return req.session.csrf ??= randomBytes(32).toString('hex');
}
function safeMethod(req) {
  return req.method === 'GET' || req.method === 'HEAD';
}

export function originGuard(configured, web = false) {
  const external = configured && https(configured).origin;
  if (external && configured !== external) throw Error('Usare una origine HTTPS senza percorso');
  return (req, res, next) => {
    const origin = external || 'http://127.0.0.1:' + req.socket.localPort;
    if (req.get('host') !== new URL(origin).host ||
        (req.get('origin') && req.get('origin') !== origin) ||
        (req.method !== 'GET' && req.method !== 'HEAD' && !req.get('origin') && web))
      return res.sendStatus(403);
    res.locals.origin = origin;
    next();
  };
}

function credentials(env, prefix, mode, db) {
  if (mode === 'managed') {
    if (!env.RBAC_ADMINS) throw Error('Configurare RBAC_ADMINS per managed');
    if (env[prefix + '_USER']?.includes(':')) throw Error('Nome utente non valido');
    const initial = env[prefix + '_USER'] || env[prefix + '_PASSWORD']
      ? 'Basic ' + Buffer.from(required(env, prefix + '_USER') + ':' + required(env, prefix + '_PASSWORD')).toString('base64') : null;
    const initialKey = env[prefix + '_API_KEY'];
    return async (req, formKey, formBasic) => {
      const key = formKey ?? req.get('x-api-key');
      if (key) {
        if (initialKey && equal(key, initialKey)) return prefix.toLowerCase() + ':apikey:default';
        return localLogin(db, req, 'apikey', key);
      }
      const basic = formBasic ?? req.get('authorization');
      if (initial && equal(basic, initial)) return prefix.toLowerCase() + ':basic:' + env[prefix + '_USER'];
      return localLogin(db, req, 'basic', basic);
    };
  }
  if (!['basic','apikey'].includes(mode)) throw Error(prefix + '_AUTH non valido');
  const raw = env[prefix + '_ACCOUNTS'];
  const accounts = raw === undefined
    ? mode === 'basic' ? { [required(env, prefix + '_USER')]: required(env, prefix + '_PASSWORD') }
      : { default: required(env, prefix + '_API_KEY') }
    : JSON.parse(raw);
  if (!accounts || typeof accounts !== 'object' || Array.isArray(accounts) || !Object.keys(accounts).length)
    throw Error(prefix + '_ACCOUNTS non valido');
  const entries = Object.entries(accounts).map(([name, secret]) => {
    if (!name.trim() || name.includes(':') || typeof secret !== 'string' || !secret.trim())
      throw Error('Credenziali non valide');
    return [prefix.toLowerCase() + ':' + mode + ':' + name,
      mode === 'basic' ? 'Basic ' + Buffer.from(name + ':' + secret).toString('base64') : secret];
  });
  if (new Set(entries.map(row => row[1])).size !== entries.length) throw Error('API key duplicata');
  return (req, formKey) => {
    const value = formKey ?? req.get(mode === 'basic' ? 'authorization' : 'x-api-key');
    return entries.find(([, expected]) => equal(value, expected))?.[0] ?? localLogin(db, req, mode, value);
  };
}

async function localLogin(db, req, mode, value) {
  const identity = await authenticateLocal(db, mode, value);
  if (!identity) return;
  req.generation = identity.generation;
  return identity.subject;
}

function oidcSubject(issuer, sub) {
  if (typeof sub !== 'string' || !sub) throw Error('Identità non valida');
  return 'oidc:' + issuer + '#' + sub;
}
export function mcpAuth(env, resolver, db) {
  const mode = env.MCP_AUTH;
  let verify;
  if (mode === 'openid') {
    const issuer = required(env, 'MCP_OIDC_ISSUER');
    https(issuer);
    const audience = required(env, 'MCP_OIDC_AUDIENCE');
    const keys = resolver ?? createRemoteJWKSet(https(required(env, 'MCP_OIDC_JWKS_URI')));
    verify = async req => {
      const match = /^Bearer (\S+)$/i.exec(req.get('authorization') || '');
      if (!match) return false;
      const { payload } = await jwtVerify(match[1], keys, {
        issuer, audience, requiredClaims: ['exp','sub'], algorithms: ['RS256','ES256']
      });
      return typeof payload.scope === 'string' && payload.scope.split(' ').includes(env.MCP_OIDC_SCOPE || 'mcp') && oidcSubject(issuer, payload.sub);
    };
  } else verify = credentials(env, 'MCP', mode, db);
  return async (req, res, next) => {
    try { req.principal = await verify(req); if (req.principal) return next(); } catch { /* Reject unverifiable tokens. */ }
    if (mode !== 'apikey') res.set('WWW-Authenticate', mode === 'basic' ? 'Basic realm="MCP"' : 'Bearer');
    res.sendStatus(401);
  };
}

export function webAuth(app, env, provider, db) {
  const mode = env.WEB_AUTH ?? 'none';
  if (mode === 'none') return;
  const authLimiter = rateLimit(rateOptions(env, 'WEB', 'AUTH_FAILURE', 60, {
    skipSuccessfulRequests: true, requestWasSuccessful: (_, res) => res.statusCode !== 401,
    skip: req => req.method === 'POST' && req.path === '/logout'
  }));
  const loginLimiter = rateLimit(rateOptions(env, 'WEB', 'LOGIN', 20));
  app.use(authLimiter);
  const check = mode === 'openid' ? null : credentials(env, 'WEB', mode, db);
  app.use((req, res, next) => { res.set('Cache-Control','private, no-store'); next(); });
  if (mode === 'basic') {
    app.use(async (req, res, next) => (req.principal = await check(req)) ? next() : res.set('WWW-Authenticate','Basic realm="Workspace", charset="UTF-8"').sendStatus(401));
    return;
  }
  let config;
  if (mode === 'openid') {
    const issuer = https(required(env, 'WEB_OIDC_ISSUER'));
    const id = required(env, 'WEB_OIDC_CLIENT_ID');
    const secret = required(env, 'WEB_OIDC_CLIENT_SECRET');
    let cached;
    config = () => provider ?? (cached ??= oidc.discovery(issuer, id, secret, undefined, {
      execute: [oidc.enableNonRepudiationChecks]
    }).catch(error => { cached = undefined; throw error; }));
  }
  const secure = !!env.WEB_ORIGIN;
  const MemoryStore = memoryStore(session);
  app.use(session({
    store: new MemoryStore({ max: 2000, checkPeriod: 300000 }),
    name: secure ? '__Host-workspace' : 'workspace.sid', secret: randomBytes(32).toString('hex'),
    resave: false, saveUninitialized: false, proxy: secure,
    cookie: { httpOnly: true, secure, sameSite: 'lax', maxAge: 3600000 }
  }));
  function login(req, res, target, expires, principal) {
    req.session.regenerate(error => {
      if (error) return res.sendStatus(500);
      req.session.principal = principal;
      csrfToken(req);
      req.session.generation = req.generation;
      req.session.until = Math.min(Date.now() + 3600000, expires);
      res.redirect(303, target);
    });
  }
  const logoutLimiter = rateLimit(rateOptions(env, 'WEB', 'LOGOUT', 120));
  app.post('/logout', logoutLimiter, (req, res) => {
    if (!equal(req.get('X-Workspace-CSRF'), req.session.csrf)) return res.sendStatus(403);
    req.session.destroy(error => {
      if (error) return res.sendStatus(500);
      res.clearCookie(secure ? '__Host-workspace' : 'workspace.sid', { secure, httpOnly: true, sameSite: 'lax' });
      res.sendStatus(204);
    });
  });
  if (mode === 'openid') {
    app.get('/logged-out', (_, res) => res.send('<!doctype html><title>Repository API</title><p>Sessione locale terminata.</p><a href="/">Accedi</a>'));
    app.get('/auth/callback', loginLimiter, async (req, res) => {
      const flow = req.session.flow;
      delete req.session.flow;
      if (!flow) return res.sendStatus(401);
      try {
        const tokens = await oidc.authorizationCodeGrant(await config(), new URL(req.originalUrl, res.locals.origin), {
          pkceCodeVerifier: flow.verifier, expectedState: flow.state, expectedNonce: flow.nonce, idTokenExpected: true
        });
        login(req, res, flow.target, tokens.claims().exp * 1000, oidcSubject(tokens.claims().iss, tokens.claims().sub));
      } catch { res.sendStatus(401); }
    });
  } else {
    app.post('/login', loginLimiter, express.urlencoded({ extended: false, limit: '4kb' }), async (req, res) => {
      if (!equal(req.body?.csrf, req.session.csrf)) return res.sendStatus(403);
      if (req.body?.username && (typeof req.body.username !== 'string' || req.body.username.includes(':') ||
          typeof req.body.password !== 'string')) return res.sendStatus(401);
      const principal = mode === 'managed' && req.body?.username
        ? await check(req, '', 'Basic ' + Buffer.from(req.body.username + ':' + req.body.password).toString('base64'))
        : await check(req, req.body?.key ?? '');
      if (!principal) return res.sendStatus(401);
      login(req, res, req.session.target || '/', Infinity, principal);
    });
  }
  app.use(async (req, res, next) => {
    if (req.session.until > Date.now() && (!managed(req.session.principal) ||
        await active(db, req.session.principal, req.session.generation))) {
      if (!safeMethod(req) && !equal(req.get('X-Workspace-CSRF'), req.session.csrf)) return res.sendStatus(403);
      req.generation = req.session.generation;
      req.principal = req.session.principal;
      res.set('X-Workspace-Session', mode).set('X-Workspace-CSRF', csrfToken(req));
      return next();
    }
    req.principal = await check?.(req);
    if (req.principal) return next();
    if (req.method !== 'GET' || !req.get('accept')?.includes('text/html')) return res.sendStatus(401);
    const target = /^\/(?![\/\\])/.test(req.originalUrl) ? req.originalUrl : '/';
    if (mode === 'apikey' || mode === 'managed') {
      const token = csrfToken(req);
      const form = mode === 'managed' ? `
        <form action="/login" method="post">
          <input type="hidden" name="csrf" value="${token}">
          <label>Utente <input name="username" autocomplete="username" required></label>
          <label>Password <input type="password" name="password" autocomplete="current-password" required></label>
          <button>Accedi con password</button>
        </form><hr>` : '';
      req.session.target = target;
      const nonce = randomBytes(16).toString('base64');
      return res.set('Content-Security-Policy', `default-src 'none'; style-src 'nonce-${nonce}'; form-action 'self'; frame-ancestors 'none'`)
        .send(`<!doctype html><html lang="it"><meta charset="utf-8">
          <meta name="viewport" content="width=device-width,initial-scale=1"><title>Repository API</title>
          <style nonce="${nonce}">
            body{font:15px system-ui;background:#f1f5f8;color:#183449;margin:0;padding:6vh 16px}
            main{margin:auto;max-width:360px;background:white;padding:28px;border-radius:16px;border:1px solid #d5e0e9}
            h1{font-size:23px;margin:0 0 20px}form,label{display:grid;gap:8px}form{gap:16px}
            input,button{padding:10px;border:1px solid #bacbd8;border-radius:7px;font:inherit;min-width:0}
            button{background:#126355;color:white;cursor:pointer}hr{border:0;border-top:1px solid #dae5ef;margin:24px 0}
          </style>
          <main><h1>Repository API</h1>${form}
          <form action="/login" method="post">
          <input type="hidden" name="csrf" value="${token}">
            <label>API key <input type="password" name="key" autocomplete="off" required></label>
            <button>Accedi</button>
          </form></main></html>`);
    }
    const verifier = oidc.randomPKCECodeVerifier();
    const flow = { verifier, target, state: oidc.randomState(), nonce: oidc.randomNonce() };
    req.session.flow = flow;
    try {
      res.redirect(oidc.buildAuthorizationUrl(await config(), {
        redirect_uri: res.locals.origin + '/auth/callback', scope: 'openid', state: flow.state, nonce: flow.nonce,
        code_challenge: await oidc.calculatePKCECodeChallenge(verifier), code_challenge_method: 'S256'
      }).href);
    } catch { res.sendStatus(503); }
  });
}

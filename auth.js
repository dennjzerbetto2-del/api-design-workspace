import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import session from 'express-session';
import memoryStore from 'memorystore';
import express from 'express';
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
function equal(value, expected) {
  const hash = text => createHash('sha256').update(text).digest();
  return typeof value === 'string' && timingSafeEqual(hash(value), hash(expected));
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

function credentials(env, prefix, mode) {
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
    return entries.find(([, expected]) => equal(value, expected))?.[0];
  };
}

function oidcSubject(issuer, sub) {
  if (typeof sub !== 'string' || !sub) throw Error('Identità non valida');
  return 'oidc:' + issuer + '#' + sub;
}
export function mcpAuth(env, resolver) {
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
  } else verify = credentials(env, 'MCP', mode);
  return async (req, res, next) => {
    try { req.principal = await verify(req); if (req.principal) return next(); } catch { /* Reject unverifiable tokens. */ }
    if (mode !== 'apikey') res.set('WWW-Authenticate', mode === 'basic' ? 'Basic realm="MCP"' : 'Bearer');
    res.sendStatus(401);
  };
}

export function webAuth(app, env, provider) {
  const mode = env.WEB_AUTH ?? 'none';
  if (mode === 'none') return;
  const check = mode === 'openid' ? null : credentials(env, 'WEB', mode);
  app.use((req, res, next) => { res.set('Cache-Control','private, no-store'); next(); });
  if (mode === 'basic') {
    app.use((req, res, next) => (req.principal = check(req)) ? next() : res.set('WWW-Authenticate','Basic realm="Workspace", charset="UTF-8"').sendStatus(401));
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
      req.session.until = Math.min(Date.now() + 3600000, expires);
      res.redirect(303, target);
    });
  }
  app.post('/logout', (req, res) => req.session.destroy(error => {
    if (error) return res.sendStatus(500);
    res.clearCookie(secure ? '__Host-workspace' : 'workspace.sid', { secure, httpOnly: true, sameSite: 'lax' });
    res.sendStatus(204);
  }));
  if (mode === 'openid') {
    app.get('/logged-out', (_, res) => res.send('<!doctype html><title>Repository API</title><p>Sessione locale terminata.</p><a href="/">Accedi</a>'));
    app.get('/auth/callback', async (req, res) => {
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
    app.post('/login', express.urlencoded({ extended: false, limit: '4kb' }), (req, res) => {
      const principal = check(req, req.body?.key ?? '');
      if (!principal) return res.sendStatus(401);
      login(req, res, req.session.target || '/', Infinity, principal);
    });
  }
  app.use(async (req, res, next) => {
    if (req.session.until > Date.now()) {
      req.principal = req.session.principal;
      res.set('X-Workspace-Session', mode);
      return next();
    }
    req.principal = check?.(req);
    if (req.principal) return next();
    if (req.method !== 'GET' || !req.get('accept')?.includes('text/html')) return res.sendStatus(401);
    const target = /^\/(?![\/\\])/.test(req.originalUrl) ? req.originalUrl : '/';
    if (mode === 'apikey') {
      req.session.target = target;
      return res.set('Content-Security-Policy', "default-src 'none'; form-action 'self'; frame-ancestors 'none'")
        .send('<!doctype html><title>Repository API</title><h1>Repository API</h1><form action="/login" method="post"><label>API key <input type="password" name="key" required></label><button>Accedi</button></form>');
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

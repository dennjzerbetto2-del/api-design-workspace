// Fetch wrapper used by the local editor only. Never forwards the token to
// external origins, and leaves header-authenticated/no-auth modes unchanged.
let token;
export async function workspaceFetch(input, init = {}) {
  const url = new URL(input, location.href);
  if (url.origin !== location.origin) return fetch(input, init);
  const headers = new Headers(init.headers);
  const method = (init.method || 'GET').toUpperCase();
  const protectedWrite = token && method !== 'GET' && method !== 'HEAD';
  if (protectedWrite) headers.set('X-Workspace-CSRF', token);
  const response = await fetch(input, { ...init, headers, ...(protectedWrite ? { redirect: 'error' } : {}) });
  const nextToken = response.headers.get('X-Workspace-CSRF');
  if (nextToken) token = nextToken;
  return response;
}

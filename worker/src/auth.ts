import type { Env } from './index';
import { isMember } from './members';

export function buildGoogleAuthUrl(
  clientId: string, redirectUri: string, state: string, codeChallenge: string
): string {
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: 'openid email',
    state,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params}`;
}

export function buildGithubAuthUrl(
  clientId: string, redirectUri: string, state: string
): string {
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: 'read:user',
    state,
  });
  return `https://github.com/login/oauth/authorize?${params}`;
}

export function extractIdentity(
  provider: string, userData: Record<string, any>
): string {
  if (provider === 'google') return userData.email;
  if (provider === 'github') return `github:${userData.login}`;
  throw new Error(`Unknown provider: ${provider}`);
}

export async function handleAuth(
  request: Request, env: Env, provider: string
): Promise<Response> {
  const url = new URL(request.url);
  const redirectUri = `${url.origin}/auth/callback`;
  const state = crypto.randomUUID();
  const codeVerifier = crypto.randomUUID() + crypto.randomUUID();

  const rawReturn = url.searchParams.get('return') || '/';
  // Only allow local paths starting with / to prevent open redirects
  const returnPath = rawReturn.startsWith('/') && !rawReturn.startsWith('//') ? rawReturn : '/';
  const stateData = JSON.stringify({ provider, codeVerifier, state, returnPath });
  const encoded = btoa(stateData);

  let authUrl: string;
  if (provider === 'google') {
    const challenge = await pkceChallenge(codeVerifier);
    authUrl = buildGoogleAuthUrl(env.GOOGLE_CLIENT_ID, redirectUri, state, challenge);
  } else {
    authUrl = buildGithubAuthUrl(env.GITHUB_CLIENT_ID, redirectUri, state);
  }

  return new Response(null, {
    status: 302,
    headers: {
      Location: authUrl,
      'Set-Cookie': `latch_auth=${encoded}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=600`,
    },
  });
}

export async function handleAuthCallback(
  request: Request, env: Env
): Promise<Response> {
  const url = new URL(request.url);
  const code = url.searchParams.get('code');
  const returnedState = url.searchParams.get('state');

  const cookie = request.headers.get('Cookie') || '';
  const match = cookie.match(/latch_auth=([^;]+)/);
  if (!match || !code) {
    return new Response('Invalid callback', { status: 400 });
  }

  const stateData = JSON.parse(atob(match[1]));
  if (stateData.state !== returnedState) {
    return new Response('State mismatch', { status: 400 });
  }

  const { provider, codeVerifier, returnPath } = stateData;
  const redirectUri = `${url.origin}/auth/callback`;

  let identity: string;
  if (provider === 'google') {
    const tokenData = await exchangeGoogleCode(code, redirectUri, codeVerifier, env);
    const userInfo = parseJwt(tokenData.id_token);
    identity = extractIdentity('google', userInfo);
  } else {
    const accessToken = await exchangeGithubCode(code, env);
    const userInfo = await fetchGithubUser(accessToken);
    identity = extractIdentity('github', userInfo);
  }

  const member = await isMember(env.DB, identity);
  if (!member) {
    return new Response(accessDeniedPage(identity), {
      status: 403,
      headers: { 'Content-Type': 'text/html' },
    });
  }

  return new Response(keyDeliveryPage(env.LATCH_AGE_SECRET_KEY, identity, returnPath || '/'), {
    headers: {
      'Content-Type': 'text/html',
      'Set-Cookie': 'latch_auth=; Path=/; Max-Age=0',
    },
  });
}

async function exchangeGoogleCode(
  code: string, redirectUri: string, codeVerifier: string, env: Env
): Promise<any> {
  const resp = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
      code_verifier: codeVerifier,
    }),
  });
  return resp.json();
}

async function exchangeGithubCode(code: string, env: Env): Promise<string> {
  const resp = await fetch('https://github.com/login/oauth/access_token', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      client_id: env.GITHUB_CLIENT_ID,
      client_secret: env.GITHUB_CLIENT_SECRET,
      code,
    }),
  });
  const data: any = await resp.json();
  return data.access_token;
}

async function fetchGithubUser(token: string): Promise<any> {
  const resp = await fetch('https://api.github.com/user', {
    headers: { Authorization: `Bearer ${token}`, 'User-Agent': 'latch' },
  });
  return resp.json();
}

function parseJwt(token: string): any {
  const payload = token.split('.')[1];
  return JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/')));
}

async function pkceChallenge(verifier: string): Promise<string> {
  const data = new TextEncoder().encode(verifier);
  const hash = await crypto.subtle.digest('SHA-256', data);
  return btoa(String.fromCharCode(...new Uint8Array(hash)))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function keyDeliveryPage(ageSecretKey: string, identity: string, returnPath: string): string {
  const safeIdentity = escapeHtml(identity);
  const safeKey = JSON.stringify(ageSecretKey);
  const safeId = JSON.stringify(identity);
  return `<!DOCTYPE html>
<html><head>
<meta charset="utf-8"><title>Latch - Logged In</title>
</head>
<body>
<p>Logged in as ${safeIdentity}. Setting up decryption...</p>
<script type="module">
const db = await new Promise((resolve, reject) => {
  const req = indexedDB.open('latch', 1);
  req.onupgradeneeded = () => {
    const db = req.result;
    if (!db.objectStoreNames.contains('keys')) db.createObjectStore('keys');
    if (!db.objectStoreNames.contains('user_keys')) db.createObjectStore('user_keys');
  };
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});

// Store shared group key
const tx1 = db.transaction('keys', 'readwrite');
tx1.objectStore('keys').put(${safeKey}, 'group');
await new Promise(r => { tx1.oncomplete = r; });

// Experimental: generate per-user keypair if not present
const tx2 = db.transaction('user_keys', 'readonly');
const existing = await new Promise(r => {
  const getReq = tx2.objectStore('user_keys').get('identity');
  getReq.onsuccess = () => r(getReq.result);
  getReq.onerror = () => r(null);
});

let pubkey;
if (existing) {
  pubkey = existing.pubkey;
} else {
  // Dynamic import for age-encryption (loaded from the worker's static assets)
  try {
    const age = await import('/age-encryption.js');
    const ident = await age.generateIdentity();
    pubkey = await age.identityToRecipient(ident);
    const tx3 = db.transaction('user_keys', 'readwrite');
    tx3.objectStore('user_keys').put({ identity: ident, pubkey, created: Date.now() }, 'identity');
    await new Promise(r => { tx3.oncomplete = r; });
  } catch (e) {
    console.warn('Experimental key generation failed:', e);
  }
}

// Report pubkey to server for metrics (best-effort)
if (pubkey) {
  fetch('/api/keys', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: ${safeId}, pubkey }),
  }).catch(() => {});
}

window.location.href = ${JSON.stringify(returnPath)};
</script>
</body></html>`;
}

function accessDeniedPage(identity: string): string {
  const safeIdentity = escapeHtml(identity);
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>Access Denied</title></head>
<body>
<h1>Access Denied</h1>
<p>${safeIdentity} is not a member of this group.</p>
</body></html>`;
}

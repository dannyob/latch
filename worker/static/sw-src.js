import { createVerifiedFetch } from '@helia/verified-fetch';
import ageInit from 'age-encryption';

let verifiedFetch = null;
let ageLib = null;

async function getVerifiedFetch() {
  if (!verifiedFetch) {
    const gateways = self.location.hostname === 'localhost' || self.location.hostname === '127.0.0.1'
      ? ['http://127.0.0.1:8080', 'https://trustless-gateway.link']
      : ['https://trustless-gateway.link', 'https://dweb.link'];
    verifiedFetch = await createVerifiedFetch({ gateways });
  }
  return verifiedFetch;
}

async function getAge() {
  if (!ageLib) {
    ageLib = await ageInit();
  }
  return ageLib;
}

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (!url.pathname.startsWith('/ipfs/') && !url.pathname.startsWith('/ipns/')) return;
  event.respondWith(handleIpfsRequest(url.pathname));
});

async function handleIpfsRequest(pathname) {
  try {
    const ageKey = await getAgeKey();

    // Try .age variant first
    const agePath = pathname + '.age';
    const vf = await getVerifiedFetch();

    let resp = await tryFetch(vf, agePath);
    if (resp && ageKey) {
      const encrypted = new Uint8Array(await resp.arrayBuffer());
      const age = await getAge();
      const decrypter = new age.Decrypter();
      decrypter.addIdentity(ageKey);
      const decrypted = await decrypter.decrypt(encrypted, 'uint8array');
      const contentType = mimeFromPath(pathname);
      return new Response(decrypted, {
        headers: {
          'Content-Type': contentType,
          'X-Latch-Decrypted': 'true',
        },
      });
    }

    // Fall back to literal path
    resp = await tryFetch(vf, pathname);
    if (resp) {
      const contentType = mimeFromPath(pathname);
      if (contentType === 'text/html' || contentType === 'image/svg+xml') {
        return new Response(await resp.text(), {
          headers: {
            'Content-Type': contentType,
            'X-Latch-Sandbox': 'true',
          },
        });
      }
      return new Response(resp.body, {
        headers: { 'Content-Type': contentType },
      });
    }

    if (!ageKey) {
      return new Response('<!-- login-required -->', {
        status: 401,
        headers: { 'Content-Type': 'text/html' },
      });
    }

    return new Response('Not found', { status: 404 });
  } catch (err) {
    return new Response('Error: ' + err.message, { status: 500 });
  }
}

async function tryFetch(vf, path) {
  try {
    // path is like /ipfs/bafyXYZ/file.html or /ipns/name/file.html
    let url;
    if (path.startsWith('/ipfs/')) {
      url = 'ipfs://' + path.slice(6);
    } else if (path.startsWith('/ipns/')) {
      url = 'ipns://' + path.slice(6);
    } else {
      return null;
    }
    const resp = await vf(url);
    if (resp.ok) return resp;
    return null;
  } catch {
    return null;
  }
}

async function getAgeKey() {
  return new Promise((resolve) => {
    const req = indexedDB.open('latch', 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('keys')) db.createObjectStore('keys');
      if (!db.objectStoreNames.contains('user_keys')) db.createObjectStore('user_keys');
    };
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction('keys', 'readonly');
      const get = tx.objectStore('keys').get('group');
      get.onsuccess = () => resolve(get.result || null);
      get.onerror = () => resolve(null);
    };
    req.onerror = () => resolve(null);
  });
}

function mimeFromPath(path) {
  const ext = path.split('.').pop().toLowerCase();
  const types = {
    html: 'text/html',
    htm: 'text/html',
    css: 'text/css',
    js: 'application/javascript',
    json: 'application/json',
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    svg: 'image/svg+xml',
    webp: 'image/webp',
    pdf: 'application/pdf',
  };
  return types[ext] || 'application/octet-stream';
}

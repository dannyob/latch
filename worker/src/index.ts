import { handleAuth, handleAuthCallback } from './auth';
import { isMember } from './members';
import { trackUserKey } from './keys';

export interface Env {
  DB: D1Database;
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  GITHUB_CLIENT_ID: string;
  GITHUB_CLIENT_SECRET: string;
  LATCH_AGE_SECRET_KEY: string;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === '/auth/google') return handleAuth(request, env, 'google');
    if (url.pathname === '/auth/github') return handleAuth(request, env, 'github');
    if (url.pathname === '/auth/callback') return handleAuthCallback(request, env);

    if (url.pathname === '/api/keys' && request.method === 'POST') {
      return trackUserKey(request, env);
    }

    if (url.pathname === '/' || url.pathname === '/shell') {
      return serveStatic('shell.html');
    }
    if (url.pathname === '/sw.js') {
      return serveStatic('sw.js', 'application/javascript');
    }
    if (url.pathname === '/bridge.js') {
      return serveStatic('bridge.js', 'application/javascript');
    }

    if (url.pathname.startsWith('/ipfs/')) {
      return serveStatic('shell.html');
    }

    return new Response('Not found', { status: 404 });
  },
};

function serveStatic(filename: string, contentType = 'text/html'): Response {
  return new Response(`<!-- ${filename} placeholder -->`, {
    headers: { 'Content-Type': contentType },
  });
}

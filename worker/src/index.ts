import { handleAuth, handleAuthCallback } from './auth';
import { isMember } from './members';
import { trackUserKey } from './keys';

export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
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

    if (url.pathname.startsWith('/ipfs/') || url.pathname.startsWith('/ipns/')) {
      return env.ASSETS.fetch(new Request(new URL('/', request.url)));
    }

    return new Response('Not found', { status: 404 });
  },
};

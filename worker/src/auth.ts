import type { Env } from './index';

export async function handleAuth(request: Request, env: Env, provider: string): Promise<Response> {
  return new Response('Auth not implemented', { status: 501 });
}

export async function handleAuthCallback(request: Request, env: Env): Promise<Response> {
  return new Response('Callback not implemented', { status: 501 });
}

import type { Env } from './index';

export async function trackUserKey(request: Request, env: Env): Promise<Response> {
  return new Response('Key tracking not implemented', { status: 501 });
}

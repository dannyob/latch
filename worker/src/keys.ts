import type { Env } from './index';

export interface KeyResult {
  action: 'created' | 'seen' | 'rotated';
  generation: number;
}

export async function upsertUserKey(
  db: D1Database, id: string, pubkey: string
): Promise<KeyResult> {
  const existing = await db.prepare(
    'SELECT id, pubkey, generation, times_seen FROM user_keys WHERE id = ?'
  ).bind(id).first<{ pubkey: string; generation: number; times_seen: number }>();

  if (!existing) {
    await db.prepare(
      'INSERT INTO user_keys (id, pubkey) VALUES (?, ?)'
    ).bind(id, pubkey).run();
    return { action: 'created', generation: 1 };
  }

  if (existing.pubkey === pubkey) {
    await db.prepare(
      "UPDATE user_keys SET last_seen_at = datetime('now'), times_seen = times_seen + 1 WHERE id = ?"
    ).bind(id).run();
    return { action: 'seen', generation: existing.generation };
  }

  const newGen = existing.generation + 1;
  await db.prepare(
    "UPDATE user_keys SET pubkey = ?, created_at = datetime('now'), last_seen_at = datetime('now'), times_seen = 1, generation = ? WHERE id = ?"
  ).bind(pubkey, newGen, id).run();
  return { action: 'rotated', generation: newGen };
}

export async function trackUserKey(request: Request, env: Env): Promise<Response> {
  try {
    const body = await request.json<{ id: string; pubkey: string }>();
    if (!body.id || !body.pubkey) {
      return new Response('Missing id or pubkey', { status: 400 });
    }
    const result = await upsertUserKey(env.DB, body.id, body.pubkey);
    return Response.json(result);
  } catch {
    return new Response('Bad request', { status: 400 });
  }
}

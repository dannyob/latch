export async function isMember(db: D1Database, id: string): Promise<boolean> {
  const row = await db.prepare('SELECT id FROM members WHERE id = ?').bind(id).first();
  return row !== null;
}

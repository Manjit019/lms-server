const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const ROOM = new RegExp(`^(${UUID})_(${UUID})$`, 'i');
export const UUID_RE = new RegExp(`^${UUID}$`, 'i');

export const roomName = (orgId: string, sessionId: string) => `${orgId}_${sessionId}`;

export function parseRoomName(name: string | null): { orgId: string; sessionId: string } | null {
  const match = name ? ROOM.exec(name) : null;
  return match ? { orgId: match[1] as string, sessionId: match[2] as string } : null;
}

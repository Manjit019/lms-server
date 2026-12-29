// Segment names Egress writes. Anything else in a playlist is refused, so a bad playlist
// can't make us sign a URL for some other file.
const SEGMENT = /^[A-Za-z0-9_.-]+\.(ts|m4s|aac)$/;

/** Replaces each segment line of an HLS playlist with a signed URL. Tag lines pass through. */
export async function rewritePlaylist(
  text: string,
  sign: (name: string) => Promise<string>,
): Promise<string> {
  const lines = text.split(/\r?\n/);
  const out: string[] = [];
  for (const line of lines) {
    const entry = line.trim();
    if (entry === '' || entry.startsWith('#')) {
      out.push(line);
      continue;
    }
    if (!SEGMENT.test(entry)) throw new Error('Unexpected playlist entry');
    out.push(await sign(entry));
  }
  return out.join('\n');
}

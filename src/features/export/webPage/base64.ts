/** Bytes as base64, a chunk at a time, so a large picture never goes through one call's arguments. */
export function base64(bytes: Uint8Array): string {
  const chunks: string[] = [];
  const size = 0x6000;
  for (let i = 0; i < bytes.length; i += size) {
    let binary = '';
    for (const byte of bytes.subarray(i, i + size)) binary += String.fromCharCode(byte);
    chunks.push(binary);
  }
  return btoa(chunks.join(''));
}


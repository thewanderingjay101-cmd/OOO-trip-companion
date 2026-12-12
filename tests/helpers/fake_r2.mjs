// R2 as a Map, for the tests (task 63): put, get (with arrayBuffer), delete, and what is stored. No network.
export function fakeR2() {
  const objects = new Map();
  return {
    objects,
    async put(key, value, opts) {
      const bytes = value instanceof Uint8Array ? value : new Uint8Array(value);
      objects.set(key, { bytes: bytes.slice(), type: opts && opts.httpMetadata && opts.httpMetadata.contentType });
      return { key };
    },
    async get(key) {
      const o = objects.get(key);
      return o ? { arrayBuffer: async () => o.bytes.buffer.slice(o.bytes.byteOffset, o.bytes.byteOffset + o.bytes.byteLength) } : null;
    },
    async delete(key) { objects.delete(key); }
  };
}

// fetch /passkey/check (passkey sign-in, JY 9 Dec 2026; TypeScript since task 60): checks one passkey signature for
// the backend, because Apps Script can't check ECDSA or Ed25519 signatures. It is a pure check: it is given a public
// key, the signed data and the signature, and answers {ok: true|false}. It keeps nothing, needs no secret, and decides
// nothing: the backend checks the challenge, the origin, the account and the counter itself, then asks only "is this
// signature right?".

/** What the backend sends: all base64url except alg, the COSE algorithm number. */
export interface PasskeyCheck { alg: number | string; publicKey: string; authenticatorData: string; clientDataJSON: string; signature: string }

// COSE algorithm numbers the app asks for: ES256 (most phones), EdDSA, RS256 (Windows Hello)
interface PkAlg { imp: SubtleCryptoImportKeyAlgorithm; ver: SubtleCryptoSignAlgorithm; der?: boolean }
const PK_ALGS: Record<string, PkAlg> = {
  '-7': { imp: { name: 'ECDSA', namedCurve: 'P-256' }, ver: { name: 'ECDSA', hash: 'SHA-256' }, der: true },
  '-8': { imp: { name: 'Ed25519' }, ver: { name: 'Ed25519' } },
  '-257': { imp: { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, ver: { name: 'RSASSA-PKCS1-v1_5' } }
};

export function b64urlBytes(s: string): Uint8Array {
  s = String(s || '');
  if (!/^[A-Za-z0-9_-]*={0,2}$/.test(s)) throw new Error('bad base64');
  s = s.replace(/=+$/, '').replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(s + '='.repeat((4 - s.length % 4) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// passkeys sign ES256 in DER (SEQUENCE of two INTEGERs); WebCrypto wants the two 32-byte numbers side by side
export function derToRaw(der: Uint8Array): Uint8Array {
  let i = 0;
  const len = (): number => { let n = der[i++]!; if (n & 0x80) { const k = n & 0x7f; n = 0; for (let j = 0; j < k; j++) n = (n << 8) | der[i++]!; } return n; };
  if (der[i++] !== 0x30) throw new Error('not DER');
  len();
  const out = new Uint8Array(64);
  for (let part = 0; part < 2; part++) {
    if (der[i++] !== 0x02) throw new Error('not DER');
    const n = len(); let v = der.slice(i, i + n); i += n;
    while (v.length > 32 && v[0] === 0) v = v.slice(1);
    if (v.length > 32) throw new Error('not DER');
    out.set(v, part * 32 + (32 - v.length));
  }
  return out;
}

/** True if sig is a right signature by the public key (SPKI, base64url) over authenticatorData + SHA-256(clientDataJSON). */
export async function checkPasskey(b: PasskeyCheck | null | undefined): Promise<boolean> {
  if (!b) return false;
  const alg = PK_ALGS[String(b.alg)];
  if (!alg) return false;
  try {
    const key = await crypto.subtle.importKey('spki', b64urlBytes(b.publicKey), alg.imp, false, ['verify']);
    const auth = b64urlBytes(b.authenticatorData), cd = b64urlBytes(b.clientDataJSON);
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', cd));
    const data = new Uint8Array(auth.length + hash.length); data.set(auth); data.set(hash, auth.length);
    let sig = b64urlBytes(b.signature);
    if (alg.der) sig = derToRaw(sig);
    return await crypto.subtle.verify(alg.ver, key, sig, data);
  } catch { return false; }
}

export async function passkeyRoute(request: Request): Promise<Response> {
  const json = (o: object, status?: number) => new Response(JSON.stringify(o), { status: status || 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
  if (request.method !== 'POST') return json({ ok: false, error: 'post' }, 405);
  const text = await request.text();
  if (text.length > 20000) return json({ ok: false, error: 'big' }, 413);
  let b: PasskeyCheck; try { b = JSON.parse(text); } catch { return json({ ok: false, error: 'json' }, 400); }
  return json({ ok: await checkPasskey(b) });
}

import crypto from 'node:crypto';

// Minimal, hardened HS256 JWT. The algorithm is hardcoded (never read from the
// token header), signatures are compared in constant time, and expiry is
// enforced — which sidesteps the classic "alg:none" / algorithm-confusion JWT
// pitfalls without depending on an external library.

function b64urlJson(obj) {
  return Buffer.from(JSON.stringify(obj)).toString('base64url');
}

export function signJwt(payload, secret, expiresInSec) {
  const now = Math.floor(Date.now() / 1000);
  const header = b64urlJson({ alg: 'HS256', typ: 'JWT' });
  const body = b64urlJson({ ...payload, iat: now, exp: now + expiresInSec });
  const data = `${header}.${body}`;
  const sig = crypto.createHmac('sha256', secret).update(data).digest('base64url');
  return `${data}.${sig}`;
}

export function verifyJwt(token, secret) {
  if (typeof token !== 'string') throw new Error('توکن نامعتبر است.');
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('توکن نامعتبر است.');
  const [h, p, s] = parts;
  const expected = crypto.createHmac('sha256', secret).update(`${h}.${p}`).digest();
  let provided;
  try {
    provided = Buffer.from(s, 'base64url');
  } catch {
    throw new Error('امضای توکن نامعتبر است.');
  }
  if (expected.length !== provided.length || !crypto.timingSafeEqual(expected, provided)) {
    throw new Error('امضای توکن نامعتبر است.');
  }
  const header = JSON.parse(Buffer.from(h, 'base64url').toString());
  if (header.alg !== 'HS256') throw new Error('الگوریتم توکن نامعتبر است.');
  const body = JSON.parse(Buffer.from(p, 'base64url').toString());
  if (typeof body.exp !== 'number' || body.exp < Math.floor(Date.now() / 1000)) {
    throw new Error('توکن منقضی شده است.');
  }
  return body;
}

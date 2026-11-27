// Encrypts the payment keys hotels connect (their own Khalti / eSewa merchant
// secrets) so a database dump alone never reveals them.
//
// PAYMENT_CREDENTIALS_KEY: 32 random bytes as 64 hex characters or base64.
// Generate one with:  node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
// Keep it only on the API server. Losing it means hotels must reconnect.
import crypto from 'crypto';

const ALGORITHM = 'aes-256-gcm';

function readKey() {
  const raw = String(process.env.PAYMENT_CREDENTIALS_KEY || '').trim();
  if (!raw) return null;
  let key = null;
  if (/^[0-9a-f]{64}$/i.test(raw)) key = Buffer.from(raw, 'hex');
  else if (/^[A-Za-z0-9+/_-]{43,44}={0,1}$/.test(raw)) key = Buffer.from(raw.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  if (!key || key.length !== 32) return null;
  // An obviously weak key (all one byte) is refused.
  if (key.every((b) => b === key[0])) return null;
  return key;
}

export const vaultReady = () => Boolean(readKey());

// A short, non-reversible id for the key in use, stored beside each secret so
// a rotated PAYMENT_CREDENTIALS_KEY is detected instead of failing as garbage.
const keyId = (key) => crypto.createHash('sha256').update(key).digest('hex').slice(0, 12);

export function sealSecret(plain) {
  const key = readKey();
  if (!key) throw new Error('Payment key storage is not set up');
  if (typeof plain !== 'string' || !plain) throw new Error('Nothing to store');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return { v: 1, kid: keyId(key), iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') };
}

export function openSecret(sealed) {
  const key = readKey();
  if (!key) throw new Error('Payment key storage is not set up');
  if (!sealed || sealed.v !== 1 || typeof sealed.data !== 'string') throw new Error('Stored payment key is unreadable');
  if (sealed.kid && sealed.kid !== keyId(key)) throw new Error('Stored payment key was saved with a different storage key');
  const decipher = crypto.createDecipheriv(ALGORITHM, key, Buffer.from(sealed.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(sealed.tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(sealed.data, 'base64')), decipher.final()]).toString('utf8');
}

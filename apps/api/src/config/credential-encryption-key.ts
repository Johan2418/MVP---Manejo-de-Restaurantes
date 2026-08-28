const CREDENTIAL_ENCRYPTION_KEY_BYTES = 32;
const CANONICAL_BASE64_32_BYTE_KEY = /^[A-Za-z0-9+/]{43}=$/;
const RETIRED_DETERMINISTIC_FIXTURE_KEYS = new Set([
  'AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA=',
]);

/**
 * Parses the deployment key used directly by the AES-256-GCM credential vault.
 * The value must be the canonical base64 encoding of 32 random bytes.
 */
export function credentialEncryptionKey(value: string): Buffer {
  const configured = value.trim();
  if (
    !CANONICAL_BASE64_32_BYTE_KEY.test(configured) ||
    RETIRED_DETERMINISTIC_FIXTURE_KEYS.has(configured)
  ) {
    throw invalidCredentialEncryptionKey();
  }

  const decoded = Buffer.from(configured, 'base64');
  if (
    decoded.length !== CREDENTIAL_ENCRYPTION_KEY_BYTES ||
    decoded.toString('base64') !== configured
  ) {
    throw invalidCredentialEncryptionKey();
  }

  return decoded;
}

function invalidCredentialEncryptionKey(): Error {
  return new Error(
    'CREDENTIAL_ENCRYPTION_KEY must be the canonical base64 encoding of exactly 32 random bytes',
  );
}

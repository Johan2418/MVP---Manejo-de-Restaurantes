-- Legacy JSON credentials are unrecoverable plaintext secrets. Do not migrate
-- them into ciphertext: operators must rotate/reconnect every provider.
-- Preserve non-secret configuration (for example Google calendarId) only.
UPDATE "integrations"
SET
  "status" = 'DISCONNECTED',
  "credentials" = NULL,
  "encryptedCredentials" = NULL,
  "credentialsKeyVersion" = NULL,
  "lastError" = 'Legacy provider credentials revoked during encrypted credential migration; reconnect required.',
  "updatedAt" = CURRENT_TIMESTAMP
WHERE "credentials" IS NOT NULL;

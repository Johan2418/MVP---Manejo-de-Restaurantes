-- CalDAV is excluded from the pilot. Preserve the integration row for audit
-- while revoking every credential representation and preventing reuse.
UPDATE "integrations"
SET
  "status" = 'DISCONNECTED',
  "credentials" = NULL,
  "encryptedCredentials" = NULL,
  "credentialsKeyVersion" = NULL,
  "lastError" = 'CalDAV retired for the pilot; credentials revoked.',
  "updatedAt" = CURRENT_TIMESTAMP
WHERE "provider" = 'CALDAV';

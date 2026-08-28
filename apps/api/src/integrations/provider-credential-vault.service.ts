import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { IntegrationProvider } from '@prisma/client';
import { createCipheriv, createDecipheriv, randomBytes } from 'crypto';
import { credentialEncryptionKey } from '../config/credential-encryption-key';

const CREDENTIAL_KEY_VERSION = 1;
const NONCE_LENGTH = 12;
const AUTH_TAG_LENGTH = 16;

export interface ProviderCredentialContext {
  tenantId: string;
  restaurantId: string;
  provider: IntegrationProvider;
}

export interface SealedProviderCredentials {
  encryptedCredentials: Uint8Array<ArrayBuffer>;
  credentialsKeyVersion: number;
}

export class CredentialVaultError extends Error {
  constructor() {
    super('Provider credentials cannot be decrypted. Reconnect the provider.');
    this.name = CredentialVaultError.name;
  }
}

/**
 * The sole boundary for provider secrets at rest. The serialized envelope is
 * [nonce (12 bytes) | GCM authentication tag (16 bytes) | ciphertext].
 */
@Injectable()
export class ProviderCredentialVaultService {
  private readonly key: Buffer;

  constructor(config: ConfigService) {
    const configuredKey = config.getOrThrow<string>(
      'CREDENTIAL_ENCRYPTION_KEY',
    );
    this.key = credentialEncryptionKey(configuredKey);
  }

  seal(
    context: ProviderCredentialContext,
    credentials: Record<string, unknown>,
  ): SealedProviderCredentials {
    const nonce = randomBytes(NONCE_LENGTH);
    const cipher = createCipheriv('aes-256-gcm', this.key, nonce);
    cipher.setAAD(this.aad(context));
    const plaintext = Buffer.from(JSON.stringify(credentials), 'utf8');
    const ciphertext = Buffer.concat([
      cipher.update(plaintext),
      cipher.final(),
    ]);

    return {
      encryptedCredentials: Uint8Array.from(
        Buffer.concat([nonce, cipher.getAuthTag(), ciphertext]),
      ),
      credentialsKeyVersion: CREDENTIAL_KEY_VERSION,
    };
  }

  open(
    context: ProviderCredentialContext,
    sealed: SealedProviderCredentials,
  ): Record<string, unknown> {
    if (
      sealed.credentialsKeyVersion !== CREDENTIAL_KEY_VERSION ||
      sealed.encryptedCredentials.length <= NONCE_LENGTH + AUTH_TAG_LENGTH
    ) {
      throw new CredentialVaultError();
    }

    try {
      const nonce = sealed.encryptedCredentials.subarray(0, NONCE_LENGTH);
      const authTag = sealed.encryptedCredentials.subarray(
        NONCE_LENGTH,
        NONCE_LENGTH + AUTH_TAG_LENGTH,
      );
      const ciphertext = sealed.encryptedCredentials.subarray(
        NONCE_LENGTH + AUTH_TAG_LENGTH,
      );
      const decipher = createDecipheriv('aes-256-gcm', this.key, nonce);
      decipher.setAAD(this.aad(context));
      decipher.setAuthTag(authTag);
      const plaintext = Buffer.concat([
        decipher.update(ciphertext),
        decipher.final(),
      ]);
      const value: unknown = JSON.parse(plaintext.toString('utf8'));
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new CredentialVaultError();
      }
      return value as Record<string, unknown>;
    } catch {
      throw new CredentialVaultError();
    }
  }

  private aad(context: ProviderCredentialContext): Buffer {
    return Buffer.from(
      JSON.stringify([
        context.tenantId,
        context.restaurantId,
        context.provider,
      ]),
      'utf8',
    );
  }
}

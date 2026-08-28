import { BadRequestException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';

const STATE_TTL_MS = 10 * 60_000;
const STATE_PURPOSE = 'google-oauth-state:v1';

export interface GoogleOAuthStateContext {
  tenantId: string;
  restaurantId: string;
  userId: string;
}

@Injectable()
export class GoogleOAuthStateService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  async issue(context: GoogleOAuthStateContext): Promise<string> {
    const nonce = randomBytes(32).toString('base64url');
    const state = `${nonce}.${this.sign(nonce)}`;
    await this.prisma.googleOAuthState.create({
      data: {
        stateHash: this.hash(state),
        purpose: STATE_PURPOSE,
        ...context,
        expiresAt: new Date(Date.now() + STATE_TTL_MS),
      },
    });
    return state;
  }

  async consume(state: string): Promise<GoogleOAuthStateContext> {
    this.assertValidSignature(state);
    const record = await this.prisma.googleOAuthState.findUnique({
      where: { stateHash: this.hash(state) },
      select: {
        id: true,
        tenantId: true,
        restaurantId: true,
        userId: true,
        purpose: true,
        expiresAt: true,
        consumedAt: true,
      },
    });
    if (
      !record ||
      record.purpose !== STATE_PURPOSE ||
      record.consumedAt !== null ||
      record.expiresAt <= new Date()
    ) {
      throw new BadRequestException('Invalid OAuth state');
    }

    const result = await this.prisma.googleOAuthState.updateMany({
      where: {
        id: record.id,
        purpose: STATE_PURPOSE,
        consumedAt: null,
        expiresAt: { gt: new Date() },
      },
      data: { consumedAt: new Date() },
    });
    if (result.count !== 1) {
      throw new BadRequestException('Invalid OAuth state');
    }

    return {
      tenantId: record.tenantId,
      restaurantId: record.restaurantId,
      userId: record.userId,
    };
  }

  private assertValidSignature(state: string): void {
    const [nonce, signature, ...extra] = state.split('.');
    if (!nonce || !signature || extra.length > 0) {
      throw new BadRequestException('Invalid OAuth state');
    }
    const expected = Buffer.from(this.sign(nonce));
    const received = Buffer.from(signature);
    if (
      expected.length !== received.length ||
      !timingSafeEqual(expected, received)
    ) {
      throw new BadRequestException('Invalid OAuth state');
    }
  }

  private sign(nonce: string): string {
    return createHmac('sha256', this.signingSecret)
      .update(`${STATE_PURPOSE}:${nonce}`)
      .digest('base64url');
  }

  private hash(state: string): string {
    return createHash('sha256').update(state).digest('hex');
  }

  private get signingSecret(): string {
    const secret = this.config.get<string>('GOOGLE_OAUTH_STATE_SECRET')?.trim();
    if (!secret || Buffer.byteLength(secret, 'utf8') < 32) {
      throw new Error(
        'GOOGLE_OAUTH_STATE_SECRET must contain at least 32 bytes',
      );
    }
    return secret;
  }
}

import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import { TwilioService } from './twilio.service';

@Injectable()
export class TwilioSignatureGuard implements CanActivate {
  constructor(private readonly twilio: TwilioService) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();

    if (!this.twilio.isWebhookIngressEnabled) {
      throw new ServiceUnavailableException('Twilio ingress is disabled');
    }

    const signature = request.header('X-Twilio-Signature');
    if (!signature) {
      throw new UnauthorizedException('Twilio signature is required');
    }

    if (
      !this.twilio.validateWebhookSignature({
        originalUrl: request.originalUrl,
        signature,
        params: webhookParams(request.body),
      })
    ) {
      throw new ForbiddenException('Twilio signature is invalid');
    }

    return true;
  }
}

function webhookParams(body: unknown): Record<string, unknown> {
  if (body && typeof body === 'object' && !Array.isArray(body)) {
    return body as Record<string, unknown>;
  }
  return {};
}

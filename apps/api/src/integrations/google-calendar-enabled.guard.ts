import {
  CanActivate,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

/** Keeps Google OAuth unavailable before session processing while disabled. */
@Injectable()
export class GoogleCalendarEnabledGuard implements CanActivate {
  constructor(private readonly config: ConfigService) {}

  canActivate(): boolean {
    const enabled = this.config.get<string | boolean>(
      'GOOGLE_CALENDAR_ENABLED',
    );
    if (enabled !== true && enabled !== 'true') {
      throw new ServiceUnavailableException('Google Calendar is disabled');
    }
    return true;
  }
}

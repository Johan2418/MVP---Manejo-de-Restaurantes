import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { IntegrationProvider } from '@prisma/client';
import {
  CalendarAdapter,
  CalendarProvider,
  CALENDAR_PROVIDERS,
} from './calendar.adapter';
import { GoogleCalendarAdapter } from './google-calendar.adapter';

/**
 * Resuelve el adaptador correcto según el proveedor de la integración
 * En el piloto, solo Google Calendar participa en la sincronización.
 */
@Injectable()
export class CalendarAdapterFactory {
  constructor(private readonly google: GoogleCalendarAdapter) {}

  get(provider: IntegrationProvider | string): CalendarAdapter {
    if (provider === IntegrationProvider.GOOGLE_CALENDAR) return this.google;
    throw new ServiceUnavailableException(
      `Proveedor de calendario no soportado: ${provider}`,
    );
  }

  isCalendarProvider(provider: IntegrationProvider | string): boolean {
    return (CALENDAR_PROVIDERS as readonly string[]).includes(provider);
  }

  /** El proveedor usa flujo OAuth (vs. credenciales directas). */
  usesOAuth(provider: IntegrationProvider | string): boolean {
    return (provider as CalendarProvider) === 'GOOGLE_CALENDAR';
  }
}

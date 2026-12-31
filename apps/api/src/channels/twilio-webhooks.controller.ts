import {
  Body,
  Controller,
  HttpCode,
  NotFoundException,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ChannelsService } from './channels.service';
import { TwilioSignatureGuard } from './twilio-signature.guard';
import { TWILIO_VOICE_ENABLED } from './voice-availability';

/**
 * Webhooks públicos que Twilio invoca (SMS, WhatsApp y voz).
 * Configurar en la consola de Twilio:
 *   - Messaging → número → "A message comes in": POST {base}/api/channels/twilio/messages
 *   - Phone Numbers → número → "A call comes in":     POST {base}/api/channels/twilio/voice
 */
@Controller('channels/twilio')
@UseGuards(TwilioSignatureGuard)
export class TwilioWebhooksController {
  constructor(private readonly channels: ChannelsService) {}

  /** Webhook de mensajería (SMS y WhatsApp). Twilio espera un 2xx. */
  @Post('messages')
  @HttpCode(200)
  async messages(@Body() body: Record<string, unknown>) {
    const result = await this.channels.handleInboundMessage({
      from: stringValue(body.From) ?? '',
      to: stringValue(body.To) ?? '',
      body: stringValue(body.Body),
      numMedia: stringValue(body.NumMedia),
      mediaUrl: stringValue(body.MediaUrl0),
      messageSid: stringValue(body.MessageSid),
    });
    if (!result) {
      return { ok: false, reason: 'unknown_restaurant_number' };
    }
    return {
      ok: true,
      conversationId: result.conversation.id,
    };
  }

  /**
   * Llamada entrante: agente de voz con IA (OpenAI Realtime vía Media Streams)
   * si está configurado; si no, saludo + menú IVR clásico (Gather por tonos).
   */
  @Post('voice')
  voice() {
    this.voiceUnavailable();
  }

  /**
   * Dígitos del <Gather> de una llamada de recordatorio saliente (Fase 3):
   * persiste la respuesta y confirma/cancela la reserva automáticamente.
   */
  @Post('voice/reminder/menu')
  voiceReminderMenu() {
    this.voiceUnavailable();
  }

  /**
   * Status callback de llamadas salientes: refleja si la llamada de
   * recordatorio se completó o falló en la conversación (trazabilidad).
   */
  @Post('voice/reminder/status')
  @HttpCode(200)
  voiceReminderStatus() {
    this.voiceUnavailable();
  }

  /** Resultado del menú IVR: persiste la selección y responde según la opción. */
  @Post('voice/menu')
  voiceMenu() {
    this.voiceUnavailable();
  }

  /**
   * El canal de voz sigue apagado: ver `voice-availability.ts`, que es lo que
   * impide ademas que un recordatorio se envie como llamada sin retorno.
   */
  private voiceUnavailable(): never {
    if (TWILIO_VOICE_ENABLED) {
      throw new Error(
        'Voice callbacks are marked enabled but no handler is wired yet',
      );
    }
    throw new NotFoundException(
      'Twilio voice callbacks are not enabled for this pilot',
    );
  }
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

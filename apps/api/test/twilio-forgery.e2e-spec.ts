import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';
import { App } from 'supertest/types';
import twilio from 'twilio';
import { AppModule } from '../src/app.module';
import { ChannelsService } from '../src/channels/channels.service';
import { VoiceAiService } from '../src/channels/voice-ai.service';
import { bootstrapApi } from '../src/main';
import { createPilotTestEnv } from './support/test-environment';

const AUTH_TOKEN = 'twilio-test-auth-token';
const API_PUBLIC_URL = 'https://api.reservas.example.test';

for (const [name, value] of Object.entries(createPilotTestEnv())) {
  if (value !== undefined && !process.env[name]) process.env[name] = value;
}
Object.assign(process.env, {
  API_PUBLIC_URL,
  TWILIO_ENABLED: 'true',
  TWILIO_ACCOUNT_SID: 'AC00000000000000000000000000000000',
  TWILIO_AUTH_TOKEN: AUTH_TOKEN,
  TWILIO_PHONE_NUMBER: '+15551234567',
  TWILIO_WHATSAPP_NUMBER: '+15557654321',
});

describe('Twilio webhook forgery containment (e2e)', () => {
  let app: INestApplication<App>;
  const channels = {
    handleInboundMessage: jest.fn(),
    handleInboundCall: jest.fn(),
    handleReminderMenu: jest.fn(),
    handleCallStatus: jest.fn(),
    recordVoiceMenu: jest.fn(),
  };
  const voiceAi = { isConfigured: false, streamTwiML: jest.fn() };

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(ChannelsService)
      .useValue(channels)
      .overrideProvider(VoiceAiService)
      .useValue(voiceAi)
      .compile();

    app = moduleFixture.createNestApplication();
    app.setGlobalPrefix('api');
    await app.init();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.clearAllMocks();
  });

  afterAll(async () => {
    await app.close();
  });

  it.each([
    [undefined, 'missing', 401],
    ['malformed', 'malformed', 403],
    ['wrong-signature', 'wrong', 403],
  ])(
    'rejects a %s message signature before any channel mutation',
    async (signature, _description, expectedStatus) => {
      const response = request(app.getHttpServer())
        .post('/api/channels/twilio/messages')
        .set('Host', 'attacker.invalid')
        .type('form')
        .send(messagePayload());
      if (signature) response.set('X-Twilio-Signature', signature);

      await response.expect(expectedStatus);
      expect(channels.handleInboundMessage).not.toHaveBeenCalled();
      expect(channels.handleInboundCall).not.toHaveBeenCalled();
      expect(channels.handleReminderMenu).not.toHaveBeenCalled();
      expect(channels.handleCallStatus).not.toHaveBeenCalled();
      expect(channels.recordVoiceMenu).not.toHaveBeenCalled();
    },
  );

  it('accepts a signature for the exact configured public URL despite a spoofed Host', async () => {
    const payload = messagePayload();
    channels.handleInboundMessage.mockResolvedValue({
      conversation: { id: 'conversation-1' },
    });

    await request(app.getHttpServer())
      .post('/api/channels/twilio/messages')
      .set('Host', 'attacker.invalid')
      .set(
        'X-Twilio-Signature',
        signatureFor('/api/channels/twilio/messages', payload),
      )
      .type('form')
      .send(payload)
      .expect(200)
      .expect({ ok: true, conversationId: 'conversation-1' });

    expect(channels.handleInboundMessage).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['/api/channels/twilio/messages?attempt=2', messagePayload()],
    ['/api/channels/twilio/messages', { ...messagePayload(), Body: 'altered' }],
  ])(
    'rejects a signature when the canonical URL or parameters change',
    async (path, payload) => {
      const original = messagePayload();

      await request(app.getHttpServer())
        .post(path)
        .set(
          'X-Twilio-Signature',
          signatureFor('/api/channels/twilio/messages', original),
        )
        .type('form')
        .send(payload)
        .expect(403);

      expect(channels.handleInboundMessage).not.toHaveBeenCalled();
    },
  );

  it.each([
    '/api/channels/twilio/messages',
    '/api/channels/twilio/voice',
    '/api/channels/twilio/voice/reminder/menu',
    '/api/channels/twilio/voice/reminder/status',
    '/api/channels/twilio/voice/menu',
  ])('keeps %s unavailable while Twilio is disabled', async (path) => {
    jest
      .spyOn(app.get(ConfigService), 'get')
      .mockImplementation((key: string) =>
        key === 'TWILIO_ENABLED' ? false : undefined,
      );

    await request(app.getHttpServer())
      .post(path)
      .type('form')
      .send(messagePayload())
      .expect(503);

    expect(channels.handleInboundMessage).not.toHaveBeenCalled();
    expect(channels.handleInboundCall).not.toHaveBeenCalled();
    expect(channels.handleReminderMenu).not.toHaveBeenCalled();
    expect(channels.handleCallStatus).not.toHaveBeenCalled();
    expect(channels.recordVoiceMenu).not.toHaveBeenCalled();
  });

  it.each([
    '/api/channels/twilio/voice',
    '/api/channels/twilio/voice/reminder/menu',
    '/api/channels/twilio/voice/reminder/status',
    '/api/channels/twilio/voice/menu',
  ])(
    'does not expose non-WhatsApp route %s after signature validation',
    async (path) => {
      const payload = messagePayload();

      await request(app.getHttpServer())
        .post(path)
        .set('X-Twilio-Signature', signatureFor(path, payload))
        .type('form')
        .send(payload)
        .expect(404);

      expect(channels.handleInboundMessage).not.toHaveBeenCalled();
      expect(channels.handleInboundCall).not.toHaveBeenCalled();
      expect(channels.handleReminderMenu).not.toHaveBeenCalled();
      expect(channels.handleCallStatus).not.toHaveBeenCalled();
      expect(channels.recordVoiceMenu).not.toHaveBeenCalled();
    },
  );

  it('does not attach the AI media-stream server when Twilio is disabled', async () => {
    const runtimeApp = {
      useGlobalPipes: jest.fn(),
      use: jest.fn(),
      setGlobalPrefix: jest.fn(),
      enableCors: jest.fn(),
      listen: jest.fn().mockResolvedValue(undefined),
      getHttpServer: jest.fn(),
      getHttpAdapter: jest
        .fn()
        .mockReturnValue({ getInstance: () => ({ set: jest.fn() }) }),
      get: jest.fn(),
    };
    jest.spyOn(NestFactory, 'create').mockResolvedValue(runtimeApp as never);

    await bootstrapApi(createPilotTestEnv({ TWILIO_ENABLED: 'false' }));

    expect(runtimeApp.getHttpServer).not.toHaveBeenCalled();
    expect(runtimeApp.get).not.toHaveBeenCalled();
  });
});

function messagePayload() {
  return {
    From: 'whatsapp:+15550000001',
    To: 'whatsapp:+15557654321',
    Body: 'Reservar',
    MessageSid: 'SM-forgery-test',
  };
}

function signatureFor(path: string, params: Record<string, string>): string {
  return twilio.getExpectedTwilioSignature(
    AUTH_TOKEN,
    `${API_PUBLIC_URL}${path}`,
    params,
  );
}

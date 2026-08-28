import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from './../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { registerAndLogin } from './support/auth-test-client';
import { createPilotTestEnv } from './support/test-environment';

for (const [name, value] of Object.entries(createPilotTestEnv())) {
  if (value !== undefined && !process.env[name]) process.env[name] = value;
}

/**
 * Smoke test end-to-end: requiere PostgreSQL y Redis levantados
 * (docker compose up -d) y el seed aplicado (npm run db:seed).
 */
describe('App (e2e)', () => {
  const testId = `${process.pid}-${Date.now()}`;
  const password = 'S3gura!para-app-e2e';
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let tenantId: string;
  let cookie: string;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.setGlobalPrefix('api');
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
        transformOptions: { enableImplicitConversion: true },
      }),
    );
    await app.init();

    const session = await registerAndLogin(app, {
      email: `app-e2e-${testId}@example.com`,
      password,
      tenantName: `App E2E Tenant ${testId}`,
    });
    tenantId = session.tenantId;
    cookie = session.cookie;
    prisma = app.get(PrismaService);
    await prisma.restaurant.create({
      data: { tenantId, name: `App E2E Restaurant ${testId}` },
    });
  });

  afterAll(async () => {
    if (prisma) await prisma.tenant.deleteMany({ where: { id: tenantId } });
    await app.close();
  });

  it('GET /api/health → status ok (DB + Redis)', () => {
    return request(app.getHttpServer())
      .get('/api/health')
      .expect(200)
      .expect((res) => {
        expect(res.body.status).toBe('ok');
      });
  });

  it('GET /api/tenants → lista el tenant del seed', async () => {
    const res = await request(app.getHttpServer())
      .get('/api/tenants')
      .set('Cookie', cookie)
      .expect(200);
    expect(Array.isArray(res.body)).toBe(true);
    expect(res.body.some((t: { id: string }) => t.id === tenantId)).toBe(true);
  });

  it('POST /api/tenants/:tenantId/restaurants → 201 con cuerpo válido', async () => {
    const res = await request(app.getHttpServer())
      .post(`/api/tenants/${tenantId}/restaurants`)
      .set('Cookie', cookie)
      .send({ name: 'Sucursal Norte (e2e)' })
      .expect(201);
    expect(res.body.name).toBe('Sucursal Norte (e2e)');

    await request(app.getHttpServer())
      .delete(`/api/tenants/${tenantId}/restaurants/${res.body.id}`)
      .set('Cookie', cookie)
      .expect(200);
  });

  it('POST reserva inválida (sin comensal) → 400', async () => {
    const restaurants = await request(app.getHttpServer())
      .get(`/api/tenants/${tenantId}/restaurants`)
      .set('Cookie', cookie)
      .expect(200);
    const restaurant = restaurants.body[0];
    expect(restaurant).toBeDefined();

    await request(app.getHttpServer())
      .post(
        `/api/tenants/${tenantId}/restaurants/${restaurant.id}/reservations`,
      )
      .set('Cookie', cookie)
      .send({ startsAt: new Date().toISOString(), partySize: 2 })
      .expect(400);
  });
});

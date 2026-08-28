/* eslint-disable @typescript-eslint/unbound-method -- assertions target injected Jest doubles, not detached production methods. */
import { BadRequestException, HttpException, HttpStatus } from '@nestjs/common';
import { PublicBookingController } from './public-booking.controller';
import { PublicBookingRateLimitService } from './public-booking-rate-limit.service';
import { PublicBookingService } from './public-booking.service';

describe('PublicBookingController', () => {
  it('requires an Idempotency-Key before a public reservation can reach the command service', async () => {
    const bookings = { create: jest.fn() } as unknown as PublicBookingService;
    const rateLimit = rateLimitFixture();
    const controller = new PublicBookingController(bookings, rateLimit.service);

    await expect(
      controller.create(
        'casa-ana',
        undefined,
        { ip: '203.0.113.10' },
        { status: jest.fn().mockReturnThis(), json: jest.fn() },
        {
          name: 'Ana',
          phone: '+593999999999',
          startsAtLocal: '2031-08-18T13:00',
          partySize: 2,
        },
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(bookings.create).not.toHaveBeenCalled();
    expect(rateLimit.consume).toHaveBeenCalledWith(
      '203.0.113.10',
      'casa-ana',
      'reservations',
    );
  });

  it('protects both public read routes with the derived request IP', async () => {
    const bookings = {
      getRestaurant: jest.fn().mockResolvedValue({ name: 'Casa Ana' }),
      getAvailability: jest.fn().mockResolvedValue({ slots: [] }),
    } as unknown as PublicBookingService;
    const rateLimit = rateLimitFixture();
    const controller = new PublicBookingController(bookings, rateLimit.service);

    await controller.restaurant('casa-ana', { ip: '203.0.113.44' });
    await controller.availability(
      'casa-ana',
      { ip: '203.0.113.44' },
      '2031-08-18',
      2,
    );

    expect(rateLimit.consume).toHaveBeenNthCalledWith(
      1,
      '203.0.113.44',
      'casa-ana',
      'profile',
    );
    expect(rateLimit.consume).toHaveBeenNthCalledWith(
      2,
      '203.0.113.44',
      'casa-ana',
      'availability',
    );
  });

  it('returns the idempotent stored status without exposing internal table data', async () => {
    const bookings = {
      create: jest.fn().mockResolvedValue({
        status: 409,
        body: {
          error: 'NO_AVAILABILITY',
          alternatives: [{ startsAt: '2031-08-18T19:00:00.000Z' }],
        },
      }),
    } as unknown as PublicBookingService;
    const response = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    const controller = new PublicBookingController(
      bookings,
      rateLimitFixture().service,
    );

    await controller.create(
      'casa-ana',
      'request-1',
      { ip: '203.0.113.10' },
      response,
      {
        name: 'Ana',
        phone: '+593999999999',
        startsAtLocal: '2031-08-18T13:00',
        partySize: 2,
      },
    );

    expect(response.status).toHaveBeenCalledWith(409);
    expect(response.json).toHaveBeenCalledWith({
      error: 'NO_AVAILABILITY',
      alternatives: [{ startsAt: '2031-08-18T19:00:00.000Z' }],
    });
  });

  it('rate limits repeated public write attempts per caller and restaurant', async () => {
    const bookings = { create: jest.fn() } as unknown as PublicBookingService;
    const consume = jest
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(
        new HttpException('limited', HttpStatus.TOO_MANY_REQUESTS),
      );
    const controller = new PublicBookingController(bookings, {
      consume,
    } as unknown as PublicBookingRateLimitService);
    const response = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    const body = {
      name: 'Ana',
      phone: '+593999999999',
      startsAtLocal: '2031-08-18T13:00',
      partySize: 2,
    };
    jest.spyOn(bookings, 'create').mockResolvedValue({
      status: 201,
      body: { reservationId: 'reservation-1', status: 'REQUESTED' },
    });

    await controller.create(
      'casa-ana',
      'request-1',
      { ip: '203.0.113.10' },
      response,
      body,
    );
    try {
      await controller.create(
        'casa-ana',
        'request-2',
        { ip: '203.0.113.10' },
        response,
        body,
      );
      throw new Error('Expected the second request to be rate limited');
    } catch (error) {
      expect(error).toBeInstanceOf(HttpException);
      expect((error as HttpException).getStatus()).toBe(
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  });
});

function rateLimitFixture() {
  const consume = jest.fn().mockResolvedValue(undefined);
  return {
    consume,
    service: { consume } as unknown as PublicBookingRateLimitService,
  };
}

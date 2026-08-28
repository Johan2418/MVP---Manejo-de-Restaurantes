import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseIntPipe,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { CreatePublicReservationDto } from './dto/create-public-reservation.dto';
import { PublicBookingRateLimitService } from './public-booking-rate-limit.service';
import { PublicBookingService } from './public-booking.service';

@Controller('public/restaurants/:slug')
export class PublicBookingController {
  constructor(
    private readonly bookings: PublicBookingService,
    private readonly rateLimit: PublicBookingRateLimitService,
  ) {}

  @Get()
  async restaurant(
    @Param('slug') slug: string,
    @Req() request: Pick<Request, 'ip'>,
  ) {
    await this.rateLimit.consume(request.ip || 'unknown', slug, 'profile');
    return this.bookings.getRestaurant(slug);
  }

  @Get('availability')
  availability(
    @Param('slug') slug: string,
    @Req() request: Pick<Request, 'ip'>,
    @Query('date') date: string,
    @Query('partySize', ParseIntPipe) partySize: number,
    @Query('duration', new ParseIntPipe({ optional: true })) duration?: number,
  ) {
    return this.rateLimitedAvailability(
      slug,
      request.ip || 'unknown',
      date,
      partySize,
      duration,
    );
  }

  private async rateLimitedAvailability(
    slug: string,
    clientAddress: string,
    date: string,
    partySize: number,
    duration?: number,
  ) {
    await this.rateLimit.consume(clientAddress, slug, 'availability');
    return this.bookings.getAvailability(slug, date, partySize, duration);
  }

  @Post('reservations')
  @HttpCode(201)
  async create(
    @Param('slug') slug: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() request: Pick<Request, 'ip'>,
    @Res() response: Pick<Response, 'status' | 'json'>,
    @Body() body: CreatePublicReservationDto,
  ): Promise<void> {
    await this.rateLimit.consume(request.ip || 'unknown', slug, 'reservations');
    if (!idempotencyKey || !/^[A-Za-z0-9._:-]{8,128}$/.test(idempotencyKey)) {
      throw new BadRequestException(
        'A valid Idempotency-Key header is required',
      );
    }
    const result = await this.bookings.create(slug, idempotencyKey, body);
    response.status(result.status).json(result.body);
  }
}

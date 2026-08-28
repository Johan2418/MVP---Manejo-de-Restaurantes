import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';

export class OpeningHourPolicyDto {
  @IsInt()
  @Min(0)
  @Max(6)
  dayOfWeek: number;

  @Matches(/^(?:[01]\d|2[0-3]):[0-5]\d$/)
  openTime: string;

  @Matches(/^(?:[01]\d|2[0-3]):[0-5]\d$/)
  closeTime: string;

  @IsBoolean()
  enabled: boolean;
}

export class UpdateReservationPolicyDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  timezone?: string;

  @IsOptional()
  @IsInt()
  @Min(15)
  @Max(720)
  defaultDurationMinutes?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10_080)
  minimumLeadMinutes?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(50)
  maxPartySize?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(168)
  reminderHoursBefore?: number;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => OpeningHourPolicyDto)
  openingHours?: OpeningHourPolicyDto[];
}

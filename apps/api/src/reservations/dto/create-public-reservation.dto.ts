import {
  IsEmail,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class CreatePublicReservationDto {
  @IsString()
  @MaxLength(120)
  name: string;

  @Matches(/^\+?[0-9\s()-]{7,20}$/, {
    message: 'Teléfono inválido (use +593999999999)',
  })
  phone: string;

  @IsOptional()
  @IsEmail()
  @MaxLength(254)
  email?: string;

  @Matches(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/)
  startsAtLocal: string;

  @IsInt()
  @Min(1)
  @Max(50)
  partySize: number;

  @IsOptional()
  @IsInt()
  @Min(15)
  @Max(720)
  durationMinutes?: number;
}

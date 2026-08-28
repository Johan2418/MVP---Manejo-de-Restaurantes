import { Body, Controller, Post, Req, Res } from '@nestjs/common';
import type { Request, Response, CookieOptions } from 'express';
import { AuthService } from './auth.service';
import { LoginDto } from './dto/login.dto';
import { RegisterDto } from './dto/register.dto';
import { SessionService } from './session.service';

const SESSION_COOKIE_NAME = 'session';
const COOKIE_OPTIONS: CookieOptions = {
  httpOnly: true,
  secure: true,
  sameSite: 'lax',
  path: '/',
};

@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly sessions: SessionService,
  ) {}

  @Post('register')
  async register(
    @Body() input: RegisterDto,
    @Res({ passthrough: true }) response: Response,
  ) {
    const principal = await this.auth.register(input);
    const session = await this.sessions.create(principal);
    response.cookie(
      SESSION_COOKIE_NAME,
      session.signedSessionId,
      COOKIE_OPTIONS,
    );
    return principal;
  }

  @Post('login')
  async login(
    @Body() input: LoginDto,
    @Res({ passthrough: true }) response: Response,
  ) {
    const principal = await this.auth.login(input.email, input.password);
    const session = await this.sessions.create(principal);
    response.cookie(
      SESSION_COOKIE_NAME,
      session.signedSessionId,
      COOKIE_OPTIONS,
    );
    return principal;
  }

  @Post('logout')
  async logout(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<{ success: true }> {
    const signedSessionId = readCookie(
      request.headers.cookie,
      SESSION_COOKIE_NAME,
    );
    if (signedSessionId) {
      const principal = await this.sessions.resolve(signedSessionId);
      if (principal) {
        await this.auth.logout(signedSessionId.split('.', 1)[0], principal);
      }
    }
    response.clearCookie(SESSION_COOKIE_NAME, COOKIE_OPTIONS);
    return { success: true };
  }
}

function readCookie(header: string | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(';')) {
    const [cookieName, ...valueParts] = part.trim().split('=');
    if (cookieName === name) return valueParts.join('=');
  }
  return null;
}

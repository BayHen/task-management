import {
  Body,
  Controller,
  Get,
  Post,
  Param,
  Req,
  Res,
  UseGuards,
  UnauthorizedException,
  NotFoundException,
  ParseUUIDPipe,
  HttpCode,
  ServiceUnavailableException,
  Query,
} from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import { ApiBearerAuth, ApiBody, ApiTags } from "@nestjs/swagger";
import { Response } from "express";
import { Inject } from "@nestjs/common";
import { AuthService } from "./auth.service";
import { AccessGuard, OriginGuard, AuthRequest } from "./guards";
import { PrismaService } from "./prisma.service";
import { NotificationService } from "./notification.service";
import { ENV, Env } from "./config";
import { AnalyticsService } from "./analytics.service";
import { GoogleIdentityService } from "./google-identity.service";
import { hashToken, newToken } from "./security";
import { input } from "./domain-input";
import { z } from "zod";

const authBody = {
  type: "object",
  additionalProperties: false,
  required: ["email", "password"],
  properties: {
    email: { type: "string", format: "email" },
    password: { type: "string", minLength: 12, maxLength: 128 },
  },
} as const;
@ApiTags("auth")
@Controller("auth")
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly db: PrismaService,
    private readonly google: GoogleIdentityService,
    @Inject(ENV) private readonly env: Env,
  ) {}
  private cookieName(kind: "refresh" | "google") {
    return this.env.TASKFLOW_ENV && this.env.TASKFLOW_ENV !== "dev"
      ? `__Host-taskflow_${this.env.TASKFLOW_ENV}_${kind}`
      : `taskflow_${kind}`;
  }
  private cookiePath(kind: "refresh" | "google") {
    return this.env.TASKFLOW_ENV && this.env.TASKFLOW_ENV !== "dev"
      ? "/"
      : kind === "google"
        ? "/api/auth/google"
        : "/api/auth";
  }
  private cookie(res: Response, token: string) {
    res.cookie(this.cookieName("refresh"), token, {
      httpOnly: true,
      secure: this.env.NODE_ENV === "production",
      sameSite: "strict",
      path: this.cookiePath("refresh"),
      maxAge: 7 * 86400000,
    });
  }
  @Get("google/config")
  googleConfig() {
    return { clientId: this.env.GOOGLE_CLIENT_ID ?? null };
  }
  @Post("google/challenge")
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @UseGuards(OriginGuard)
  async googleChallenge(@Res({ passthrough: true }) res: Response) {
    if (!this.env.GOOGLE_CLIENT_ID)
      throw new ServiceUnavailableException("Google login is not configured");
    const nonce = newToken();
    await this.db.googleLoginChallenge.deleteMany({
      where: { expiresAt: { lte: new Date() } },
    });
    await this.db.googleLoginChallenge.create({
      data: {
        tokenHash: hashToken(nonce),
        expiresAt: new Date(Date.now() + 10 * 60000),
      },
    });
    res.cookie(this.cookieName("google"), nonce, {
      httpOnly: true,
      secure: this.env.NODE_ENV === "production",
      sameSite: "strict",
      path: this.cookiePath("google"),
      maxAge: 10 * 60000,
    });
    return { nonce };
  }
  @Post("google")
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @UseGuards(OriginGuard)
  async googleLogin(
    @Body() body: unknown,
    @Req() req: AuthRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { credential } = input(
      z.strictObject({ credential: z.string().min(1).max(8192) }),
      body,
    );
    const token: unknown = req.cookies?.[this.cookieName("google")];
    if (typeof token !== "string" || !/^[A-Za-z0-9_-]{64}$/.test(token))
      throw new UnauthorizedException();
    const identity = await this.google.verify(credential);
    const result = await this.auth.googleSession(
      token,
      identity.nonce,
      identity,
    );
    res.clearCookie(this.cookieName("google"), {
      path: this.cookiePath("google"),
      secure: this.env.NODE_ENV === "production",
      httpOnly: true,
      sameSite: "strict",
    });
    this.cookie(res, result.refreshToken);
    return { accessToken: result.accessToken };
  }
  private token(req: AuthRequest) {
    const token: unknown = req.cookies?.[this.cookieName("refresh")];
    if (typeof token !== "string" || token.length > 128)
      throw new UnauthorizedException();
    return token;
  }
  @Post("register")
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @UseGuards(OriginGuard)
  @ApiBody({
    schema: {
      ...authBody,
      required: ["email", "password", "name", "workspaceName"],
      properties: {
        ...authBody.properties,
        name: { type: "string", maxLength: 80 },
        workspaceName: { type: "string", maxLength: 80 },
      },
    },
  })
  async register(
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.auth.register(body);
    this.cookie(res, result.refreshToken);
    return { accessToken: result.accessToken };
  }
  @Post("login")
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @HttpCode(200)
  @UseGuards(OriginGuard)
  @ApiBody({ schema: { ...authBody, required: [...authBody.required] } })
  async login(
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.auth.login(body);
    this.cookie(res, result.refreshToken);
    return { accessToken: result.accessToken };
  }
  @Post("refresh")
  @HttpCode(200)
  @UseGuards(OriginGuard)
  async refresh(
    @Req() req: AuthRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.auth.refresh(this.token(req));
    this.cookie(res, result.refreshToken);
    return { accessToken: result.accessToken };
  }
  @Post("logout")
  @HttpCode(204)
  @UseGuards(OriginGuard)
  async logout(
    @Req() req: AuthRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    const token: unknown = req.cookies?.[this.cookieName("refresh")];
    if (typeof token === "string" && token.length <= 128)
      await this.auth.logout(token);
    res.clearCookie(this.cookieName("refresh"), {
      path: this.cookiePath("refresh"),
      sameSite: "strict",
      secure: this.env.NODE_ENV === "production",
      httpOnly: true,
    });
  }
  @Get("me")
  @UseGuards(AccessGuard)
  @ApiBearerAuth()
  me(@Req() req: AuthRequest) {
    return this.db.user.findUnique({
      where: { id: req.user.id },
      select: { id: true, name: true, email: true },
    });
  }
  @Get("sessions")
  @UseGuards(AccessGuard)
  @ApiBearerAuth()
  async sessions(@Req() req: AuthRequest) {
    const current = await this.db.session.findUniqueOrThrow({
      where: { id: req.user.sessionId },
      select: { familyId: true },
    });
    const sessions = await this.db.session.findMany({
      where: {
        userId: req.user.id,
        revokedAt: null,
        rotatedAt: null,
        expiresAt: { gt: new Date() },
      },
      select: { id: true, createdAt: true, expiresAt: true, familyId: true },
    });
    return sessions.map(({ familyId, ...session }) => ({
      ...session,
      current: familyId === current.familyId,
    }));
  }
  @Post("sessions/:id/revoke")
  @HttpCode(204)
  @UseGuards(AccessGuard, OriginGuard)
  @ApiBearerAuth()
  async revoke(
    @Req() req: AuthRequest,
    @Param("id", new ParseUUIDPipe()) id: string,
  ) {
    const session = await this.db.session.findFirst({
      where: { id, userId: req.user.id },
    });
    if (!session) throw new NotFoundException();
    await this.auth.revokeFamily(session.familyId);
  }
}
@Controller("workspaces")
@ApiTags("workspaces")
@ApiBearerAuth()
@UseGuards(AccessGuard)
export class WorkspaceController {
  constructor(
    private readonly db: PrismaService,
    private readonly analytics: AnalyticsService,
  ) {}
  @Get()
  async list(@Req() req: AuthRequest) {
    return this.db.membership.findMany({
      where: { userId: req.user.id },
      select: {
        role: true,
        workspace: { select: { id: true, name: true, slug: true } },
      },
    });
  }
  @Get(":id/dashboard")
  async dashboard(
    @Req() req: AuthRequest,
    @Param("id", new ParseUUIDPipe()) id: string,
    @Query() query: unknown,
  ) {
    return this.analytics.dashboard(id, req.user.id, query);
  }
}
@Controller("health")
export class HealthController {
  constructor(
    private readonly db: PrismaService,
    private readonly notifications: NotificationService,
  ) {}
  @Get() async check() {
    await this.db.$queryRaw`SELECT 1`;
    return { status: "ok" };
  }
  @Get("ready") async ready() {
    await this.db.$queryRaw`SELECT 1`;
    if (!(await this.notifications.workerReady()))
      throw new ServiceUnavailableException("Service temporarily unavailable");
    return { status: "ready" };
  }
}

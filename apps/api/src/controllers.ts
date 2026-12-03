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
} from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import { ApiBearerAuth, ApiBody, ApiTags } from "@nestjs/swagger";
import { Response } from "express";
import { Inject } from "@nestjs/common";
import { AuthService } from "./auth.service";
import { AccessGuard, OriginGuard, AuthRequest } from "./guards";
import { PrismaService } from "./prisma.service";
import { NotificationService } from "./notification.service";
import { PermissionService } from "./permission.service";
import { ENV, Env } from "./config";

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
    @Inject(ENV) private readonly env: Env,
  ) {}
  private cookie(res: Response, token: string) {
    res.cookie("taskflow_refresh", token, {
      httpOnly: true,
      secure: this.env.NODE_ENV === "production",
      sameSite: "strict",
      path: "/api/auth",
      maxAge: 7 * 86400000,
    });
  }
  private token(req: AuthRequest) {
    const token: unknown = req.cookies?.taskflow_refresh;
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
    const token: unknown = req.cookies?.taskflow_refresh;
    if (typeof token === "string" && token.length <= 128)
      await this.auth.logout(token);
    res.clearCookie("taskflow_refresh", {
      path: "/api/auth",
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
  sessions(@Req() req: AuthRequest) {
    return this.db.session.findMany({
      where: {
        userId: req.user.id,
        revokedAt: null,
        rotatedAt: null,
        expiresAt: { gt: new Date() },
      },
      select: { id: true, createdAt: true, expiresAt: true },
    });
  }
  @Post("sessions/:id/revoke")
  @HttpCode(204)
  @UseGuards(AccessGuard)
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
    private readonly policy: PermissionService,
  ) {}
  @Get()
  async list(@Req() req: AuthRequest) {
    return this.db.membership.findMany({
      where: { userId: req.user.id },
      select: { role: true, workspace: { select: { id: true, name: true } } },
    });
  }
  @Get(":id/dashboard")
  async dashboard(
    @Req() req: AuthRequest,
    @Param("id", new ParseUUIDPipe()) id: string,
  ) {
    const membership = await this.db.membership.findUnique({
      where: { userId_workspaceId: { userId: req.user.id, workspaceId: id } },
    });
    if (!membership) throw new NotFoundException();
    const visible = this.policy.projectWhere(id, req.user.id, membership.role);
    const [projects, tasks, completed, overdue, activity] =
      await this.db.$transaction([
        this.db.project.count({ where: { ...visible, archivedAt: null } }),
        this.db.task.count({
          where: {
            workspaceId: id,
            deletedAt: null,
            project: { ...visible, archivedAt: null },
          },
        }),
        this.db.task.count({
          where: {
            workspaceId: id,
            deletedAt: null,
            completedAt: { not: null },
            project: { ...visible, archivedAt: null },
          },
        }),
        this.db.task.count({
          where: {
            workspaceId: id,
            deletedAt: null,
            completedAt: null,
            dueAt: { lt: new Date() },
            project: { ...visible, archivedAt: null },
          },
        }),
        this.db.auditLog.findMany({
          where: {
            workspaceId: id,
            OR: [{ projectId: null }, { project: visible }],
          },
          orderBy: { createdAt: "desc" },
          take: 8,
          select: { id: true, action: true, createdAt: true },
        }),
      ]);
    return { projects, tasks, completed, overdue, activity };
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
      throw new ServiceUnavailableException(
        "Notification worker unavailable; pending events retained",
      );
    return { status: "ready" };
  }
}

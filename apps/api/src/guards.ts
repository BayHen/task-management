import {
  CanActivate,
  ExecutionContext,
  Inject,
  Injectable,
  UnauthorizedException,
  ForbiddenException,
} from "@nestjs/common";
import { JwtService } from "@nestjs/jwt";
import { Request } from "express";
import { ENV, Env } from "./config";
import { PrismaService } from "./prisma.service";
export type AuthRequest = Request & { user: { id: string; sessionId: string } };
@Injectable()
export class AccessGuard implements CanActivate {
  constructor(
    private readonly jwt: JwtService,
    private readonly db: PrismaService,
    @Inject(ENV) private readonly env: Env,
  ) {}
  async canActivate(ctx: ExecutionContext) {
    const req = ctx.switchToHttp().getRequest<AuthRequest>();
    const auth = req.headers.authorization;
    if (!auth?.startsWith("Bearer ")) throw new UnauthorizedException();
    let claims: { sub: string; sid: string };
    try {
      claims = await this.jwt.verifyAsync(auth.slice(7), {
        secret: this.env.JWT_SECRET,
        algorithms: ["HS256"],
        issuer: "taskflow-api",
        audience: "taskflow-web",
      });
      if (
        !claims ||
        typeof claims.sub !== "string" ||
        typeof claims.sid !== "string"
      )
        throw new Error("Invalid claims");
      if (!/^[0-9a-f-]{36}$/i.test(claims.sid))
        throw new Error("Invalid session id");
    } catch {
      throw new UnauthorizedException();
    }
    // Database failures must reach the error boundary as infrastructure failures, not logout signals.
    const session = await this.db.session.findUnique({
      where: { id: claims.sid },
    });
    if (
      !session ||
      session.userId !== claims.sub ||
      session.revokedAt ||
      session.expiresAt <= new Date()
    )
      throw new UnauthorizedException();
    req.user = { id: claims.sub, sessionId: claims.sid };
    return true;
  }
}
@Injectable()
export class OriginGuard implements CanActivate {
  constructor(@Inject(ENV) private readonly env: Env) {}
  canActivate(ctx: ExecutionContext) {
    if (
      ctx.switchToHttp().getRequest<Request>().headers.origin !==
      this.env.WEB_ORIGIN
    )
      throw new ForbiddenException("Untrusted origin");
    return true;
  }
}

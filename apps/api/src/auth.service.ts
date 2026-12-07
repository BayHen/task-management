import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  UnauthorizedException,
} from "@nestjs/common";
import { JwtService } from "@nestjs/jwt";
import { Prisma, Session } from "@prisma/client";
import * as argon2 from "argon2";
import { randomUUID } from "node:crypto";
import { PrismaService } from "./prisma.service";
import { ENV, Env } from "./config";
import { EmailOutboxService } from "./email-outbox.service";
import { transactionalMail, emailLocale } from "./email-templates";
import { credentials, registration, hashToken, newToken } from "./security";

@Injectable()
export class AuthService {
  constructor(
    private readonly db: PrismaService,
    private readonly jwt: JwtService,
    @Inject(ENV) private readonly env: Env,
    private readonly emailOutbox: EmailOutboxService,
  ) {}
  private async issue(session: Session, refreshToken: string) {
    const accessToken = await this.jwt.signAsync(
      { sub: session.userId, sid: session.id },
      {
        secret: this.env.JWT_SECRET,
        expiresIn: "15m",
        issuer: "taskflow-api",
        audience: "taskflow-web",
        algorithm: "HS256",
      },
    );
    return { accessToken, refreshToken };
  }
  private async createSession(
    userId: string,
    expectedPasswordHash: string | null,
  ) {
    const refreshToken = newToken();
    const session = await this.db.$transaction(
      async (tx) => {
        // Reset, login and refresh take the user lock before session locks.
        await tx.$queryRaw`SELECT id FROM "User" WHERE id=${userId}::uuid FOR UPDATE`;
        const user = await tx.user.findUnique({ where: { id: userId } });
        if (!user || user.passwordHash !== expectedPasswordHash)
          throw new UnauthorizedException("Invalid email or password");
        return tx.session.create({
          data: {
            userId,
            familyId: randomUUID(),
            refreshHash: hashToken(refreshToken),
            expiresAt: new Date(Date.now() + 7 * 86400000),
          },
        });
      },
      { maxWait: 10000, timeout: 10000 },
    );
    return this.issue(session, refreshToken);
  }
  async register(body: unknown) {
    const parsed = registration.safeParse(body);
    if (!parsed.success)
      throw new BadRequestException("Invalid registration data");
    const { email, name, password, workspaceName } = parsed.data;
    const passwordHash = await argon2.hash(password, { type: argon2.argon2id });
    try {
      const user = await this.db.$transaction(async (tx) => {
        const user = await tx.user.create({
          data: { email, name, passwordHash },
        });
        const workspace = await tx.workspace.create({
          data: {
            name: workspaceName,
            memberships: { create: { userId: user.id, role: "OWNER" } },
          },
        });
        await tx.auditLog.create({
          data: {
            workspaceId: workspace.id,
            actorId: user.id,
            action: "workspace.created",
          },
        });
        await this.emailOutbox.enqueue(
          tx,
          transactionalMail(
            this.env,
            "welcome",
            emailLocale(user.preferences),
            user.email,
            `${this.env.WEB_ORIGIN}/dashboard`,
            `welcome-${user.id}`,
          ),
          { userId: user.id },
        );
        return user;
      });
      return this.createSession(user.id, user.passwordHash);
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      )
        throw new ConflictException("Unable to register with these details");
      throw error;
    }
  }
  async login(body: unknown) {
    const parsed = credentials.safeParse(body);
    if (!parsed.success)
      throw new BadRequestException("Invalid credentials format");
    const user = await this.db.user.findUnique({
      where: { email: parsed.data.email },
    });
    // Run the same expensive verification for unknown accounts to reduce timing leakage.
    const fallback =
      "$argon2id$v=19$m=65536,t=3,p=4$c29tZXNhbHQxMjM0NTY3OA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
    const valid = await argon2
      .verify(user?.passwordHash ?? fallback, parsed.data.password)
      .catch(() => false);
    if (!user || !valid)
      throw new UnauthorizedException("Invalid email or password");
    return this.createSession(user.id, user.passwordHash);
  }
  async googleSession(
    token: string,
    nonce: string,
    identity: { sub: string; email: string; name: string },
  ) {
    const refreshToken = newToken();
    try {
      const session = await this.db.$transaction(
        async (tx) => {
          const claimed = await tx.googleLoginChallenge.deleteMany({
            where: {
              tokenHash: hashToken(token),
              expiresAt: { gt: new Date() },
            },
          });
          if (nonce !== token || claimed.count !== 1)
            throw new UnauthorizedException("Invalid Google login challenge");
          let user = await tx.user.findUnique({
            where: { googleSubject: identity.sub },
          });
          if (!user) {
            // Email equality alone must never link a Google identity to an existing account.
            if (await tx.user.findUnique({ where: { email: identity.email } }))
              throw new ConflictException(
                "Use password login for this account",
              );
            user = await tx.user.create({
              data: {
                email: identity.email,
                name: identity.name,
                googleSubject: identity.sub,
              },
            });
            const workspace = await tx.workspace.create({
              data: {
                name: `${identity.name}'s workspace`.slice(0, 80),
                memberships: { create: { userId: user.id, role: "OWNER" } },
              },
            });
            await tx.auditLog.create({
              data: {
                workspaceId: workspace.id,
                actorId: user.id,
                action: "workspace.created",
              },
            });
            await this.emailOutbox.enqueue(
              tx,
              transactionalMail(
                this.env,
                "welcome",
                emailLocale(user.preferences),
                user.email,
                `${this.env.WEB_ORIGIN}/dashboard`,
                `welcome-${user.id}`,
              ),
              { userId: user.id },
            );
          }
          await tx.$queryRaw`SELECT id FROM "User" WHERE id=${user.id}::uuid FOR UPDATE`;
          return tx.session.create({
            data: {
              userId: user.id,
              familyId: randomUUID(),
              refreshHash: hashToken(refreshToken),
              expiresAt: new Date(Date.now() + 7 * 86400000),
            },
          });
        },
        { maxWait: 10000, timeout: 10000 },
      );
      return this.issue(session, refreshToken);
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      )
        throw new ConflictException("Unable to sign in with these details");
      throw error;
    }
  }
  async refresh(token: string) {
    const result = await this.db.$transaction(
      async (tx) => {
        const old = await tx.session.findUnique({
          where: { refreshHash: hashToken(token) },
        });
        if (!old) return null;
        await tx.$queryRaw`SELECT id FROM "User" WHERE id=${old.userId}::uuid FOR UPDATE`;
        // Lock the family root so concurrent refresh and replay revocation serialize.
        await tx.$queryRaw`SELECT id FROM "Session" WHERE "familyId" = ${old.familyId}::uuid ORDER BY "createdAt", id FOR UPDATE`;
        const current = await tx.session.findUniqueOrThrow({
          where: { id: old.id },
        });
        if (
          current.revokedAt ||
          current.rotatedAt ||
          current.expiresAt <= new Date()
        ) {
          await tx.session.updateMany({
            where: { familyId: old.familyId, revokedAt: null },
            data: { revokedAt: new Date() },
          });
          return null;
        }
        await tx.session.update({
          where: { id: old.id },
          data: { rotatedAt: new Date() },
        });
        const refreshToken = newToken();
        const session = await tx.session.create({
          data: {
            userId: old.userId,
            familyId: old.familyId,
            refreshHash: hashToken(refreshToken),
            expiresAt: old.expiresAt,
          },
        });
        return { session, refreshToken };
      },
      { maxWait: 10000, timeout: 10000 },
    );
    if (!result) throw new UnauthorizedException("Session expired or revoked");
    return this.issue(result.session, result.refreshToken);
  }
  async logout(token: string) {
    const session = await this.db.session.findUnique({
      where: { refreshHash: hashToken(token) },
    });
    if (session) await this.revokeFamily(session.familyId);
  }
  async revokeFamily(familyId: string) {
    await this.db.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM "Session" WHERE "familyId" = ${familyId}::uuid ORDER BY "createdAt", id FOR UPDATE`;
        await tx.session.updateMany({
          where: { familyId, revokedAt: null },
          data: { revokedAt: new Date() },
        });
      },
      { maxWait: 10000, timeout: 10000 },
    );
  }
}

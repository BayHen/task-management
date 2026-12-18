import {
  TaskRelationsController,
  TaskConfigurationController,
} from "./task-advanced.controller";
import "reflect-metadata";
import { Module, RequestMethod } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { APP_GUARD } from "@nestjs/core";
import { JwtModule, JwtService } from "@nestjs/jwt";
import { ThrottlerModule, ThrottlerGuard } from "@nestjs/throttler";
import { LoggerModule, Logger } from "nestjs-pino";
import { SwaggerModule, DocumentBuilder } from "@nestjs/swagger";
import helmet from "helmet";
import cookieParser from "cookie-parser";
import { json, type Response, type Request, type NextFunction } from "express";
import { SafeErrorFilter } from "./error.filter";
import { ENV, Env } from "./config";
import { PrismaService } from "./prisma.service";
import { AuthService } from "./auth.service";
import { AccessGuard, OriginGuard } from "./guards";
import {
  AuthController,
  WorkspaceController,
  HealthController,
} from "./controllers";
import {
  WorkspaceManagementController,
  InvitationController,
} from "./workspace.controller";
import { WorkspaceService } from "./workspace.service";
import { PermissionService } from "./permission.service";
import { EmailService } from "./email.service";
import { EmailOutboxService } from "./email-outbox.service";
import { ResendWebhookController } from "./email-webhook.controller";
import { raw } from "express";
import { ProjectController } from "./project.controller";
import { ProjectService } from "./project.service";
import { TaskController, MyTasksController } from "./task.controller";
import { TaskService } from "./task.service";
import { RecoveryController } from "./recovery.controller";
import { RecoveryService } from "./recovery.service";
import { PersonalViewController } from "./personal-view.controller";
import { PersonalViewService } from "./personal-view.service";
import { CommentController } from "./comment.controller";
import { CommentService } from "./comment.service";
import { TaskActivityController } from "./activity.controller";
import { AttachmentController } from "./attachment.controller";
import { AttachmentService } from "./attachment.service";
import { PrivateStorageService } from "./private-storage.service";
import { attachRealtime } from "./realtime";
import { NotificationController } from "./notification.controller";
import { NotificationService } from "./notification.service";
import { RecurrenceController } from "./recurrence.controller";
import { RecurrenceService } from "./recurrence.service";
import { AnalyticsService } from "./analytics.service";
import { GoogleIdentityService } from "./google-identity.service";
import { WorkloadService } from "./workload.service";
import { WorkloadController } from "./workload.controller";
import { ReportService } from "./report.service";
import { ReportController } from "./report.controller";
import { SearchService } from "./search.service";
import { SearchController } from "./search.controller";
import { correlationId, requestLog } from "./operational";
import {
  RedisRateLimitStorage,
  workspaceRateTracker,
} from "./rate-limit.storage";
import { OperationsService } from "./operations.service";
import { randomUUID } from "node:crypto";
import {
  ProfileController,
  MemberProfileController,
} from "./profile.controller";
import { ProfileService } from "./profile.service";
import { ProfileWorkService } from "./profile-work.service";
import { ProfileWorkController } from "./profile-work.controller";
export async function createApp(env: Env) {
  const rateJwt = new JwtService();
  @Module({
    imports: [
      JwtModule.register({}),
      ThrottlerModule.forRoot({
        throttlers: [{ ttl: 60000, limit: 300 }],
        getTracker: (_request, context) =>
          workspaceRateTracker(
            context.switchToHttp().getRequest<Request>(),
            rateJwt,
            env.JWT_SECRET,
          ),
        storage: new RedisRateLimitStorage(
          env.REDIS_URL,
          env.NODE_ENV === "test" ? randomUUID() : "taskflow",
        ),
      }),
      LoggerModule.forRoot({
        forRoutes: [{ path: "{*path}", method: RequestMethod.ALL }],
        pinoHttp: {
          genReqId: (request, response) => {
            const id = correlationId(request.headers["x-request-id"]);
            response.setHeader("X-Request-Id", id);
            return id;
          },
          serializers: { req: requestLog },
          redact: [
            "req.headers.authorization",
            "req.headers.cookie",
            'res.headers["set-cookie"]',
          ],
          autoLogging: env.NODE_ENV !== "test",
        },
      }),
    ],
    controllers: [
      ResendWebhookController,
      ProfileController,
      ProfileWorkController,
      MemberProfileController,
      SearchController,
      ReportController,
      WorkloadController,
      AttachmentController,
      NotificationController,
      RecurrenceController,
      TaskActivityController,
      CommentController,
      TaskRelationsController,
      TaskConfigurationController,
      RecoveryController,
      TaskController,
      MyTasksController,
      PersonalViewController,
      ProjectController,
      AuthController,
      WorkspaceController,
      HealthController,
      WorkspaceManagementController,
      InvitationController,
    ],
    providers: [
      EmailOutboxService,
      ProfileService,
      ProfileWorkService,
      OperationsService,
      SearchService,
      ReportService,
      GoogleIdentityService,
      WorkloadService,
      AnalyticsService,
      AttachmentService,
      NotificationService,
      RecurrenceService,
      PrivateStorageService,
      CommentService,
      RecoveryService,
      TaskService,
      PersonalViewService,
      ProjectService,
      PrismaService,
      AuthService,
      WorkspaceService,
      PermissionService,
      EmailService,
      AccessGuard,
      OriginGuard,
      { provide: ENV, useValue: env },
      { provide: APP_GUARD, useClass: ThrottlerGuard },
    ],
  })
  class AppModule {}
  const app = await NestFactory.create(AppModule, {
    bufferLogs: true,
    bodyParser: false,
  });
  app.useLogger(app.get(Logger));
  if (env.TRUST_PROXY_HOPS > 0)
    (app.getHttpAdapter().getInstance() as import("express").Express).set(
      "trust proxy",
      env.TRUST_PROXY_HOPS,
    );
  app.useGlobalFilters(new SafeErrorFilter());
  const operations = app.get(OperationsService);
  app.use((_req: Request, res: Response, next: NextFunction) => {
    const started = performance.now();
    res.once("finish", () =>
      operations.observe(res.statusCode, performance.now() - started),
    );
    res.setHeader("Cache-Control", "no-store");
    next();
  });
  app.use(helmet());
  app.use(
    "/api/webhooks/resend",
    raw({ type: "application/json", limit: "32kb" }),
  );
  app.use(json({ limit: "32kb" }));
  app.use(cookieParser());
  app.enableCors({
    origin: env.WEB_ORIGIN,
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: [
      "Content-Type",
      "Authorization",
      "X-Request-Id",
      "Idempotency-Key",
    ],
    exposedHeaders: ["X-Request-Id"],
  });
  app.setGlobalPrefix("api");
  app.enableShutdownHooks();
  await app.init();
  attachRealtime(app, env);
  if (env.NODE_ENV !== "production") {
    const doc = SwaggerModule.createDocument(
      app,
      new DocumentBuilder()
        .setTitle("TaskFlow API")
        .setVersion("0.1.0")
        .addBearerAuth()
        .build(),
    );
    SwaggerModule.setup("api/docs", app, doc);
  }
  return app;
}

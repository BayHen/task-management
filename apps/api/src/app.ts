import {
  TaskRelationsController,
  TaskConfigurationController,
} from "./task-advanced.controller";
import "reflect-metadata";
import { Module, RequestMethod } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { APP_GUARD } from "@nestjs/core";
import { JwtModule } from "@nestjs/jwt";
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
export async function createApp(env: Env) {
  @Module({
    imports: [
      JwtModule.register({}),
      ThrottlerModule.forRoot([{ ttl: 60000, limit: 300 }]),
      LoggerModule.forRoot({
        forRoutes: [{ path: "{*path}", method: RequestMethod.ALL }],
        pinoHttp: {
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
  app.useGlobalFilters(new SafeErrorFilter());
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });
  app.use(helmet());
  app.use(json({ limit: "32kb" }));
  app.use(cookieParser());
  app.enableCors({
    origin: env.WEB_ORIGIN,
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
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

import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  Logger,
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { Response } from "express";
@Catch()
export class SafeErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger("ApiError");
  catch(error: unknown, host: ArgumentsHost) {
    let status = 500;
    let message = "Internal server error";
    if (error instanceof HttpException) {
      status = error.getStatus();
      const response = error.getResponse();
      message =
        typeof response === "string"
          ? response
          : ((response as { message?: string }).message ?? error.message);
    } else if (
      error instanceof Prisma.PrismaClientInitializationError ||
      error instanceof Prisma.PrismaClientKnownRequestError
    ) {
      status = 503;
      message = "Service temporarily unavailable";
    } else if (typeof error === "object" && error !== null && "type" in error) {
      if (error.type === "entity.parse.failed") {
        status = 400;
        message = "Invalid JSON body";
      }
      if (error.type === "entity.too.large") {
        status = 413;
        message = "Request body too large";
      }
    }
    // Never serialize/log exception payloads, SQL arguments, request bodies or credentials.
    if (status >= 500)
      this.logger.error(
        {
          status,
          type: error instanceof Error ? error.name : "UnknownError",
          code:
            error instanceof Prisma.PrismaClientKnownRequestError
              ? error.code
              : undefined,
        },
        "Request failed",
      );
    host
      .switchToHttp()
      .getResponse<Response>()
      .status(status)
      .json({ statusCode: status, message });
  }
}

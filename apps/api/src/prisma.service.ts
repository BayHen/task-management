import {
  Injectable,
  OnModuleInit,
  OnApplicationShutdown,
  Optional,
  Inject,
  Logger,
} from "@nestjs/common";
import { Prisma, PrismaClient } from "@prisma/client";
import { setTimeout } from "node:timers/promises";
import { ENV, Env } from "./config";
@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnApplicationShutdown
{
  constructor(
    @Optional() options?: Prisma.PrismaClientOptions,
    @Optional() @Inject(ENV) env?: Env,
  ) {
    const { datasourceUrl, datasources, ...rest } = options ?? {};
    const source =
      env?.DATABASE_URL ??
      datasourceUrl ??
      datasources?.db?.url ??
      process.env.DATABASE_URL;
    const url = source ? new URL(source) : null;
    if (url && !url.searchParams.has("connection_limit"))
      url.searchParams.set("connection_limit", "10");
    if (url && !url.searchParams.has("pool_timeout"))
      url.searchParams.set("pool_timeout", "10");
    if (url)
      url.searchParams.set(
        "connect_timeout",
        String(
          Math.max(
            1,
            Math.min(Number(url.searchParams.get("connect_timeout")) || 5, 5),
          ),
        ),
      );
    super({ ...rest, ...(url ? { datasourceUrl: url.toString() } : {}) });
  }
  async onModuleInit() {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await this.$connect();
        return;
      } catch (error) {
        if (attempt === 2) throw error;
        new Logger(PrismaService.name).warn(
          "Database unavailable; retrying startup",
        );
        await setTimeout(250 * (attempt + 1));
      }
    }
  }
  async onApplicationShutdown() {
    await this.$disconnect();
  }
}

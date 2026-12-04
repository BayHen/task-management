import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from "@nestjs/common";
import { PrismaService } from "./prisma.service";
import { NotificationService } from "./notification.service";

@Injectable()
export class OperationsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OperationsService.name);
  private timer?: NodeJS.Timeout;
  private busy = false;
  private requests = 0;
  private errors = 0;
  private latencyMs = 0;
  constructor(
    private readonly db: PrismaService,
    private readonly notifications: NotificationService,
  ) {}
  observe(status: number, elapsedMs: number) {
    this.requests++;
    if (status >= 500) this.errors++;
    this.latencyMs += elapsedMs;
  }
  onModuleInit() {
    this.logger.log({ event: "process_started", pid: process.pid });
    this.timer = setInterval(() => void this.report(), 30000);
    this.timer.unref();
  }
  async report() {
    if (this.busy) return;
    this.busy = true;
    const requests = this.requests,
      errors = this.errors,
      latencyMs = this.latencyMs;
    this.requests = this.errors = this.latencyMs = 0;
    try {
      const [database, queue] = await Promise.allSettled([
        this.db.$queryRaw<
          Array<{ connections: number; active: number; maximum: number }>
        >`SELECT count(*)::int AS connections, count(*) FILTER (WHERE state = 'active')::int AS active, current_setting('max_connections')::int AS maximum FROM pg_stat_activity`,
        this.notifications.queueHealth(),
      ]);
      this.logger.log({
        event: "operations",
        windowSeconds: 30,
        requests,
        errors,
        meanLatencyMs: requests ? latencyMs / requests : 0,
        memory: process.memoryUsage(),
        database:
          database.status === "fulfilled"
            ? database.value[0]
            : { ready: false },
        queue: queue.status === "fulfilled" ? queue.value : { ready: false },
        uptimeSeconds: process.uptime(),
      });
    } finally {
      this.busy = false;
    }
  }
  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    this.logger.log({ event: "process_stopping" });
  }
}

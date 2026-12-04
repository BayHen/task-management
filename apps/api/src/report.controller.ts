import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Query,
  Req,
  Res,
  UseGuards,
} from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import { Response } from "express";
import { z } from "zod";
import { AccessGuard, AuthRequest } from "./guards";
import { input } from "./domain-input";
import { ReportService, reportQuery } from "./report.service";

@Controller("workspaces/:wid/reports")
@UseGuards(AccessGuard)
export class ReportController {
  constructor(private readonly service: ReportService) {}
  @Get() preview(
    @Req() req: AuthRequest,
    @Param("wid", new ParseUUIDPipe()) wid: string,
    @Query() query: unknown,
  ) {
    return this.service.preview(wid, req.user.id, query);
  }
  @Get("export/:format")
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  async export(
    @Req() req: AuthRequest,
    @Param("wid", new ParseUUIDPipe()) wid: string,
    @Param("format") value: string,
    @Query() query: unknown,
    @Res() response: Response,
  ) {
    const format = input(z.enum(["csv", "xlsx"]), value);
    const q = input(reportQuery, query);
    const bytes = await this.service.export(wid, req.user.id, q, format);
    const filename = `taskflow-${q.kind}-${new Date().toISOString().slice(0, 10)}.${format}`;
    response.set({
      "Content-Type":
        format === "csv"
          ? "text/csv; charset=utf-8"
          : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
    });
    response.send(bytes);
  }
}

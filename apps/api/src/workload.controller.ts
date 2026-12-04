import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Query,
  Req,
  UseGuards,
} from "@nestjs/common";
import { AccessGuard, AuthRequest } from "./guards";
import { WorkloadService } from "./workload.service";

@Controller("workspaces/:wid/workload")
@UseGuards(AccessGuard)
export class WorkloadController {
  constructor(private readonly service: WorkloadService) {}
  @Get() list(
    @Req() req: AuthRequest,
    @Param("wid", new ParseUUIDPipe()) wid: string,
    @Query() query: unknown,
  ) {
    return this.service.list(wid, req.user.id, query);
  }
  @Patch(":memberId/capacity") capacity(
    @Req() req: AuthRequest,
    @Param("wid", new ParseUUIDPipe()) wid: string,
    @Param("memberId", new ParseUUIDPipe()) memberId: string,
    @Body() body: unknown,
  ) {
    return this.service.capacity(wid, req.user.id, memberId, body);
  }
}

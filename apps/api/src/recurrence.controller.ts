import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Req,
  UseGuards,
} from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { AccessGuard, AuthRequest, OriginGuard } from "./guards";
import { RecurrenceService } from "./recurrence.service";

@ApiTags("recurrence")
@ApiBearerAuth()
@UseGuards(AccessGuard)
@Controller("workspaces/:wid/projects/:pid/tasks/:tid/recurrence")
export class RecurrenceController {
  constructor(private readonly recurrence: RecurrenceService) {}
  @Get() get(
    @Req() req: AuthRequest,
    @Param("wid", new ParseUUIDPipe()) wid: string,
    @Param("pid", new ParseUUIDPipe()) pid: string,
    @Param("tid", new ParseUUIDPipe()) tid: string,
  ) {
    return this.recurrence.get(wid, pid, tid, req.user.id);
  }
  @Put() @UseGuards(OriginGuard) save(
    @Req() req: AuthRequest,
    @Param("wid", new ParseUUIDPipe()) wid: string,
    @Param("pid", new ParseUUIDPipe()) pid: string,
    @Param("tid", new ParseUUIDPipe()) tid: string,
    @Body() body: unknown,
  ) {
    return this.recurrence.save(wid, pid, tid, req.user.id, body);
  }
  @Post("pause") @UseGuards(OriginGuard) pause(
    @Req() req: AuthRequest,
    @Param("wid", new ParseUUIDPipe()) wid: string,
    @Param("pid", new ParseUUIDPipe()) pid: string,
    @Param("tid", new ParseUUIDPipe()) tid: string,
  ) {
    return this.recurrence.pause(wid, pid, tid, req.user.id, true);
  }
  @Post("resume") @UseGuards(OriginGuard) resume(
    @Req() req: AuthRequest,
    @Param("wid", new ParseUUIDPipe()) wid: string,
    @Param("pid", new ParseUUIDPipe()) pid: string,
    @Param("tid", new ParseUUIDPipe()) tid: string,
  ) {
    return this.recurrence.pause(wid, pid, tid, req.user.id, false);
  }
}

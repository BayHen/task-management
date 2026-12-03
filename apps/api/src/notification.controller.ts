import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { AccessGuard, AuthRequest, OriginGuard } from "./guards";
import { NotificationService } from "./notification.service";

@ApiTags("notifications")
@ApiBearerAuth()
@UseGuards(AccessGuard)
@Controller("workspaces/:wid/notifications")
export class NotificationController {
  constructor(private readonly notifications: NotificationService) {}
  @Get() list(
    @Req() req: AuthRequest,
    @Param("wid", new ParseUUIDPipe()) wid: string,
    @Query() query: unknown,
  ) {
    return this.notifications.list(wid, req.user.id, query);
  }
  @Post("read-all") @UseGuards(OriginGuard) readAll(
    @Req() req: AuthRequest,
    @Param("wid", new ParseUUIDPipe()) wid: string,
  ) {
    return this.notifications.readAll(wid, req.user.id);
  }
  @Post(":id/read") @UseGuards(OriginGuard) read(
    @Req() req: AuthRequest,
    @Param("wid", new ParseUUIDPipe()) wid: string,
    @Param("id", new ParseUUIDPipe()) id: string,
  ) {
    return this.notifications.read(wid, req.user.id, id);
  }
  @Get("preferences") preferences(@Req() req: AuthRequest) {
    return this.notifications.preference(req.user.id);
  }
  @Get("providers") providers() {
    return this.notifications.providerStatus();
  }
  @Patch("preferences") @UseGuards(OriginGuard) setPreferences(
    @Req() req: AuthRequest,
    @Body() body: unknown,
  ) {
    return this.notifications.setPreference(req.user.id, body);
  }
}

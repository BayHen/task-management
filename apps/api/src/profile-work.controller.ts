import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from "@nestjs/common";
import { AccessGuard, AuthRequest, OriginGuard } from "./guards";
import { ProfileWorkService } from "./profile-work.service";

@UseGuards(AccessGuard)
@Controller("workspaces/:wid/profile-work")
export class ProfileWorkController {
  constructor(private readonly work: ProfileWorkService) {}
  @Post("viewed") @UseGuards(OriginGuard) viewed(
    @Req() r: AuthRequest,
    @Param("wid", ParseUUIDPipe) wid: string,
    @Body() body: unknown,
  ) {
    return this.work.viewed(wid, r.user.id, body);
  }
  @Delete("viewed") @UseGuards(OriginGuard) clear(
    @Req() r: AuthRequest,
    @Param("wid", ParseUUIDPipe) wid: string,
  ) {
    return this.work.clear(wid, r.user.id);
  }
  @Get("recent") recent(
    @Req() r: AuthRequest,
    @Param("wid", ParseUUIDPipe) wid: string,
    @Query() q: unknown,
  ) {
    return this.work.list(wid, r.user.id, q);
  }
  @Get("activity") activity(
    @Req() r: AuthRequest,
    @Param("wid", ParseUUIDPipe) wid: string,
    @Query() q: unknown,
  ) {
    return this.work.list(wid, r.user.id, q, true);
  }
  @Get("summary") summary(
    @Req() r: AuthRequest,
    @Param("wid", ParseUUIDPipe) wid: string,
    @Query() q: unknown,
  ) {
    return this.work.summary(wid, r.user.id, q);
  }
}

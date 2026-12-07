import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { Throttle } from "@nestjs/throttler";
import { Response } from "express";
import { AccessGuard, AuthRequest, OriginGuard } from "./guards";
import { ProfileService } from "./profile.service";
import { ProfileWorkService } from "./profile-work.service";

@UseGuards(AccessGuard)
@Controller("profile")
export class ProfileController {
  constructor(private readonly profiles: ProfileService) {}
  @Get() get(@Req() r: AuthRequest) {
    return this.profiles.get(r.user.id);
  }
  @Patch() @UseGuards(OriginGuard) update(
    @Req() r: AuthRequest,
    @Body() b: unknown,
  ) {
    return this.profiles.update(r.user.id, b);
  }
  @Patch("preferences") @UseGuards(OriginGuard) preferences(
    @Req() r: AuthRequest,
    @Body() b: unknown,
  ) {
    return this.profiles.preferences(r.user.id, b);
  }
  @Post("avatar")
  @UseGuards(OriginGuard)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @UseInterceptors(
    FileInterceptor("file", {
      limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 0 },
    }),
  )
  upload(@Req() r: AuthRequest, @UploadedFile() file?: { buffer: Buffer }) {
    return this.profiles.upload(r.user.id, file);
  }
  @Delete("avatar") @UseGuards(OriginGuard) remove(@Req() r: AuthRequest) {
    return this.profiles.removeAvatar(r.user.id);
  }
  @Get("avatar") async avatar(@Req() r: AuthRequest, @Res() res: Response) {
    const bytes = await this.profiles.avatar(r.user.id, r.user.id);
    if (!bytes) {
      res.status(204).end();
      return;
    }
    res.type("image/webp").set("X-Content-Type-Options", "nosniff").end(bytes);
  }
  @Post("password")
  @UseGuards(OriginGuard)
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  password(@Req() r: AuthRequest, @Body() b: unknown) {
    return this.profiles.password(r.user.id, r.user.sessionId, b);
  }
  @Post("sessions/revoke-others")
  @UseGuards(OriginGuard)
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  revokeOthers(@Req() r: AuthRequest, @Body() b: unknown) {
    return this.profiles.revokeOthers(r.user.id, r.user.sessionId, b);
  }
}
@UseGuards(AccessGuard)
@Controller("workspaces/:wid/members/:uid/profile")
export class MemberProfileController {
  constructor(
    private readonly profiles: ProfileService,
    private readonly work: ProfileWorkService,
  ) {}
  @Get("activity") activity(
    @Req() r: AuthRequest,
    @Param("wid", ParseUUIDPipe) wid: string,
    @Param("uid", ParseUUIDPipe) uid: string,
    @Query() query: unknown,
  ) {
    return this.work.list(wid, r.user.id, query, true, uid);
  }
  @Get() get(
    @Req() r: AuthRequest,
    @Param("wid", ParseUUIDPipe) wid: string,
    @Param("uid", ParseUUIDPipe) uid: string,
  ) {
    return this.profiles.member(wid, r.user.id, uid);
  }
  @Get("avatar") async avatar(
    @Req() r: AuthRequest,
    @Res() res: Response,
    @Param("wid", ParseUUIDPipe) wid: string,
    @Param("uid", ParseUUIDPipe) uid: string,
  ) {
    const bytes = await this.profiles.avatar(r.user.id, uid, wid);
    if (!bytes) {
      res.status(204).end();
      return;
    }
    res.type("image/webp").set("X-Content-Type-Options", "nosniff").end(bytes);
  }
}

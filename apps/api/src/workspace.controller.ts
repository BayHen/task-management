import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Delete,
  Req,
  UseGuards,
} from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { AccessGuard, AuthRequest } from "./guards";
import { WorkspaceService } from "./workspace.service";
@ApiTags("workspace management")
@ApiBearerAuth()
@UseGuards(AccessGuard)
@Controller("workspaces")
export class WorkspaceManagementController {
  constructor(private readonly service: WorkspaceService) {}
  @Post() create(@Req() r: AuthRequest, @Body() b: unknown) {
    return this.service.create(r.user.id, b);
  }
  @Get(":id") get(
    @Req() r: AuthRequest,
    @Param("id", new ParseUUIDPipe()) id: string,
  ) {
    return this.service.settings(id, r.user.id);
  }
  @Patch(":id") update(
    @Req() r: AuthRequest,
    @Param("id", new ParseUUIDPipe()) id: string,
    @Body() b: unknown,
  ) {
    return this.service.update(id, r.user.id, b);
  }
  @Post(":id/transfer-ownership") transfer(
    @Req() r: AuthRequest,
    @Param("id", new ParseUUIDPipe()) id: string,
    @Body() b: unknown,
  ) {
    return this.service.transfer(id, r.user.id, b);
  }
  @Post(":id/leave") leave(
    @Req() r: AuthRequest,
    @Param("id", new ParseUUIDPipe()) id: string,
  ) {
    return this.service.leave(id, r.user.id);
  }
  @Get(":id/members") members(
    @Req() r: AuthRequest,
    @Param("id", new ParseUUIDPipe()) id: string,
  ) {
    return this.service.members(id, r.user.id);
  }
  @Patch(":id/members/:userId") role(
    @Req() r: AuthRequest,
    @Param("id", new ParseUUIDPipe()) id: string,
    @Param("userId", new ParseUUIDPipe()) uid: string,
    @Body() b: unknown,
  ) {
    return this.service.changeMember(id, r.user.id, uid, b);
  }
  @Delete(":id/members/:userId") remove(
    @Req() r: AuthRequest,
    @Param("id", new ParseUUIDPipe()) id: string,
    @Param("userId", new ParseUUIDPipe()) uid: string,
  ) {
    return this.service.changeMember(id, r.user.id, uid, undefined, true);
  }
  @Get(":id/invitations") invitations(
    @Req() r: AuthRequest,
    @Param("id", new ParseUUIDPipe()) id: string,
  ) {
    return this.service.invitations(id, r.user.id);
  }
  @Post(":id/invitations")
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  invite(
    @Req() r: AuthRequest,
    @Param("id", new ParseUUIDPipe()) id: string,
    @Body() b: unknown,
  ) {
    return this.service.invite(id, r.user.id, b);
  }
  @Post(":id/invitations/:inviteId/revoke") revoke(
    @Req() r: AuthRequest,
    @Param("id", new ParseUUIDPipe()) id: string,
    @Param("inviteId", new ParseUUIDPipe()) iid: string,
  ) {
    return this.service.revoke(id, r.user.id, iid);
  }
}
@ApiTags("invitations")
@ApiBearerAuth()
@UseGuards(AccessGuard)
@Controller("invitations")
export class InvitationController {
  constructor(private readonly service: WorkspaceService) {}
  @Post("accept") accept(@Req() r: AuthRequest, @Body() b: unknown) {
    return this.service.accept(r.user.id, b);
  }
}

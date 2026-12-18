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
  UseGuards,
} from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { AccessGuard, AuthRequest } from "./guards";
import { ProjectService } from "./project.service";
@ApiTags("projects")
@ApiBearerAuth()
@UseGuards(AccessGuard)
@Controller("workspaces/:wid/projects")
export class ProjectController {
  constructor(private readonly service: ProjectService) {}
  @Get() list(
    @Req() r: AuthRequest,
    @Param("wid", new ParseUUIDPipe()) w: string,
    @Query() q: unknown,
  ) {
    return this.service.list(w, r.user.id, q);
  }
  @Post() create(
    @Req() r: AuthRequest,
    @Param("wid", new ParseUUIDPipe()) w: string,
    @Body() b: unknown,
  ) {
    return this.service.create(w, r.user.id, b);
  }
  // Declared before ":pid" so "slugs" is not parsed as a project id.
  @Get("slugs") slugs(
    @Req() r: AuthRequest,
    @Param("wid", new ParseUUIDPipe()) w: string,
  ) {
    return this.service.slugs(w, r.user.id);
  }
  @Get(":pid") get(
    @Req() r: AuthRequest,
    @Param("wid", new ParseUUIDPipe()) w: string,
    @Param("pid", new ParseUUIDPipe()) p: string,
  ) {
    return this.service.get(w, p, r.user.id);
  }
  @Patch(":pid") update(
    @Req() r: AuthRequest,
    @Param("wid", new ParseUUIDPipe()) w: string,
    @Param("pid", new ParseUUIDPipe()) p: string,
    @Body() b: unknown,
  ) {
    return this.service.update(w, p, r.user.id, b);
  }
  @Delete(":pid") remove(
    @Req() r: AuthRequest,
    @Param("wid", new ParseUUIDPipe()) w: string,
    @Param("pid", new ParseUUIDPipe()) p: string,
    @Body() b: unknown,
  ) {
    return this.service.archive(w, p, r.user.id, b);
  }
  @Post(":pid/purge") purge(
    @Req() r: AuthRequest,
    @Param("wid", new ParseUUIDPipe()) w: string,
    @Param("pid", new ParseUUIDPipe()) p: string,
    @Body() b: unknown,
  ) {
    return this.service.purge(w, p, r.user.id, b);
  }
  @Post(":pid/archive") archive(
    @Req() r: AuthRequest,
    @Param("wid", new ParseUUIDPipe()) w: string,
    @Param("pid", new ParseUUIDPipe()) p: string,
    @Body() b: unknown,
  ) {
    return this.service.archive(w, p, r.user.id, b);
  }
  @Post(":pid/restore") restore(
    @Req() r: AuthRequest,
    @Param("wid", new ParseUUIDPipe()) w: string,
    @Param("pid", new ParseUUIDPipe()) p: string,
    @Body() b: unknown,
  ) {
    return this.service.archive(w, p, r.user.id, b, true);
  }
  @Post(":pid/transfer-ownership") transfer(
    @Req() r: AuthRequest,
    @Param("wid", new ParseUUIDPipe()) w: string,
    @Param("pid", new ParseUUIDPipe()) p: string,
    @Body() b: unknown,
  ) {
    return this.service.transfer(w, p, r.user.id, b);
  }
  @Get(":pid/members") members(
    @Req() r: AuthRequest,
    @Param("wid", new ParseUUIDPipe()) w: string,
    @Param("pid", new ParseUUIDPipe()) p: string,
  ) {
    return this.service.members(w, p, r.user.id);
  }
  @Post(":pid/members") addMember(
    @Req() r: AuthRequest,
    @Param("wid", new ParseUUIDPipe()) w: string,
    @Param("pid", new ParseUUIDPipe()) p: string,
    @Body() b: unknown,
  ) {
    return this.service.changeMember(w, p, r.user.id, b);
  }
  @Delete(":pid/members/:uid") removeMember(
    @Req() r: AuthRequest,
    @Param("wid", new ParseUUIDPipe()) w: string,
    @Param("pid", new ParseUUIDPipe()) p: string,
    @Param("uid", new ParseUUIDPipe()) u: string,
    @Body() b: unknown,
  ) {
    const data =
      typeof b === "object" && b !== null ? { ...b, userId: u } : { userId: u };
    return this.service.changeMember(w, p, r.user.id, data, true);
  }
  @Post(":pid/milestones") createMilestone(
    @Req() r: AuthRequest,
    @Param("wid", new ParseUUIDPipe()) w: string,
    @Param("pid", new ParseUUIDPipe()) p: string,
    @Body() b: unknown,
  ) {
    return this.service.milestone(w, p, r.user.id, b);
  }
  @Patch(":pid/milestones/:mid") updateMilestone(
    @Req() r: AuthRequest,
    @Param("wid", new ParseUUIDPipe()) w: string,
    @Param("pid", new ParseUUIDPipe()) p: string,
    @Param("mid", new ParseUUIDPipe()) m: string,
    @Body() b: unknown,
  ) {
    return this.service.milestone(w, p, r.user.id, b, m);
  }
  @Delete(":pid/milestones/:mid") removeMilestone(
    @Req() r: AuthRequest,
    @Param("wid", new ParseUUIDPipe()) w: string,
    @Param("pid", new ParseUUIDPipe()) p: string,
    @Param("mid", new ParseUUIDPipe()) m: string,
    @Body() b: unknown,
  ) {
    return this.service.milestone(w, p, r.user.id, b, m, true);
  }
}

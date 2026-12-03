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
import { CommentService } from "./comment.service";
import { AccessGuard, AuthRequest } from "./guards";

@ApiTags("comments")
@ApiBearerAuth()
@UseGuards(AccessGuard)
@Controller("workspaces/:wid/projects/:pid/tasks/:tid/comments")
export class CommentController {
  constructor(private readonly comments: CommentService) {}

  @Get()
  list(
    @Req() r: AuthRequest,
    @Param("wid", ParseUUIDPipe) wid: string,
    @Param("pid", ParseUUIDPipe) pid: string,
    @Param("tid", ParseUUIDPipe) tid: string,
    @Query() query: unknown,
  ) {
    return this.comments.list(wid, pid, tid, r.user.id, query);
  }

  @Get("mentionable")
  mentionable(
    @Req() r: AuthRequest,
    @Param("wid", ParseUUIDPipe) wid: string,
    @Param("pid", ParseUUIDPipe) pid: string,
    @Param("tid", ParseUUIDPipe) tid: string,
    @Query() query: unknown,
  ) {
    return this.comments.mentionable(wid, pid, tid, r.user.id, query);
  }

  @Post()
  create(
    @Req() r: AuthRequest,
    @Param("wid", ParseUUIDPipe) wid: string,
    @Param("pid", ParseUUIDPipe) pid: string,
    @Param("tid", ParseUUIDPipe) tid: string,
    @Body() body: unknown,
  ) {
    return this.comments.create(wid, pid, tid, r.user.id, body);
  }

  @Patch(":cid")
  update(
    @Req() r: AuthRequest,
    @Param("wid", ParseUUIDPipe) wid: string,
    @Param("pid", ParseUUIDPipe) pid: string,
    @Param("tid", ParseUUIDPipe) tid: string,
    @Param("cid", ParseUUIDPipe) cid: string,
    @Body() body: unknown,
  ) {
    return this.comments.update(wid, pid, tid, cid, r.user.id, body);
  }

  @Delete(":cid")
  remove(
    @Req() r: AuthRequest,
    @Param("wid", ParseUUIDPipe) wid: string,
    @Param("pid", ParseUUIDPipe) pid: string,
    @Param("tid", ParseUUIDPipe) tid: string,
    @Param("cid", ParseUUIDPipe) cid: string,
  ) {
    return this.comments.remove(wid, pid, tid, cid, r.user.id);
  }
}

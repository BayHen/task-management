import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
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
import { TaskService } from "./task.service";
@ApiTags("tasks")
@ApiBearerAuth()
@UseGuards(AccessGuard)
@Controller("workspaces/:wid/projects/:pid/tasks")
export class TaskController {
  constructor(private readonly service: TaskService) {}
  @Get() list(
    @Req() r: AuthRequest,
    @Param("wid", new ParseUUIDPipe()) w: string,
    @Param("pid", new ParseUUIDPipe()) p: string,
    @Query() q: unknown,
  ) {
    return this.service.list(w, r.user.id, q, p);
  }
  @Post() create(
    @Req() r: AuthRequest,
    @Param("wid", new ParseUUIDPipe()) w: string,
    @Param("pid", new ParseUUIDPipe()) p: string,
    @Body() b: unknown,
    @Headers("idempotency-key") key?: string,
  ) {
    return this.service.create(w, p, r.user.id, b, key);
  }
  @Post("bulk") bulk(
    @Req() r: AuthRequest,
    @Param("wid", new ParseUUIDPipe()) w: string,
    @Param("pid", new ParseUUIDPipe()) p: string,
    @Body() b: unknown,
  ) {
    return this.service.bulk(w, p, r.user.id, b);
  }
  @Get(":tid") get(
    @Req() r: AuthRequest,
    @Param("wid", new ParseUUIDPipe()) w: string,
    @Param("pid", new ParseUUIDPipe()) p: string,
    @Param("tid", new ParseUUIDPipe()) t: string,
  ) {
    return this.service.get(w, p, t, r.user.id);
  }
  @Patch(":tid") update(
    @Req() r: AuthRequest,
    @Param("wid", new ParseUUIDPipe()) w: string,
    @Param("pid", new ParseUUIDPipe()) p: string,
    @Param("tid", new ParseUUIDPipe()) t: string,
    @Body() b: unknown,
  ) {
    return this.service.update(w, p, t, r.user.id, b);
  }
  @Delete(":tid") remove(
    @Req() r: AuthRequest,
    @Param("wid", new ParseUUIDPipe()) w: string,
    @Param("pid", new ParseUUIDPipe()) p: string,
    @Param("tid", new ParseUUIDPipe()) t: string,
    @Body() b: unknown,
  ) {
    return this.service.remove(w, p, t, r.user.id, b);
  }
  @Post(":tid/restore") restore(
    @Req() r: AuthRequest,
    @Param("wid", new ParseUUIDPipe()) w: string,
    @Param("pid", new ParseUUIDPipe()) p: string,
    @Param("tid", new ParseUUIDPipe()) t: string,
    @Body() b: unknown,
  ) {
    return this.service.remove(w, p, t, r.user.id, b, true);
  }
  @Post(":tid/transition") transition(
    @Req() r: AuthRequest,
    @Param("wid", new ParseUUIDPipe()) w: string,
    @Param("pid", new ParseUUIDPipe()) p: string,
    @Param("tid", new ParseUUIDPipe()) t: string,
    @Body() b: unknown,
  ) {
    return this.service.transition(w, p, t, r.user.id, b);
  }
  @Post(":tid/assignees") assign(
    @Req() r: AuthRequest,
    @Param("wid", new ParseUUIDPipe()) w: string,
    @Param("pid", new ParseUUIDPipe()) p: string,
    @Param("tid", new ParseUUIDPipe()) t: string,
    @Body() b: unknown,
  ) {
    return this.service.assign(w, p, t, r.user.id, b);
  }
  @Post(":tid/reorder") reorder(
    @Req() r: AuthRequest,
    @Param("wid", new ParseUUIDPipe()) w: string,
    @Param("pid", new ParseUUIDPipe()) p: string,
    @Param("tid", new ParseUUIDPipe()) t: string,
    @Body() b: unknown,
  ) {
    return this.service.reorder(w, p, t, r.user.id, b);
  }
  @Post(":tid/move") move(
    @Req() r: AuthRequest,
    @Param("wid", new ParseUUIDPipe()) w: string,
    @Param("pid", new ParseUUIDPipe()) p: string,
    @Param("tid", new ParseUUIDPipe()) t: string,
    @Body() b: unknown,
  ) {
    return this.service.move(w, p, t, r.user.id, b);
  }
}
@ApiTags("tasks")
@ApiBearerAuth()
@UseGuards(AccessGuard)
@Controller("workspaces/:wid/my-tasks")
export class MyTasksController {
  constructor(private readonly service: TaskService) {}
  @Get() list(
    @Req() r: AuthRequest,
    @Param("wid", new ParseUUIDPipe()) w: string,
    @Query() q: unknown,
  ) {
    return this.service.list(w, r.user.id, q);
  }
}

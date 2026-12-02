import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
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
export class TaskRelationsController {
  constructor(private readonly service: TaskService) {}
  @Post(":tid/parent")
  parent(
    @Req() r: AuthRequest,
    @Param("wid", new ParseUUIDPipe()) wid: string,
    @Param("pid", new ParseUUIDPipe()) pid: string,
    @Param("tid", new ParseUUIDPipe()) tid: string,
    @Body() body: unknown,
  ) {
    return this.service.reparent(wid, pid, tid, r.user.id, body);
  }
  @Post(":tid/labels")
  labels(
    @Req() r: AuthRequest,
    @Param("wid", new ParseUUIDPipe()) wid: string,
    @Param("pid", new ParseUUIDPipe()) pid: string,
    @Param("tid", new ParseUUIDPipe()) tid: string,
    @Body() body: unknown,
  ) {
    return this.service.setLabels(wid, pid, tid, r.user.id, body);
  }
  @Post(":tid/dependencies")
  addDependency(
    @Req() r: AuthRequest,
    @Param("wid", new ParseUUIDPipe()) wid: string,
    @Param("pid", new ParseUUIDPipe()) pid: string,
    @Param("tid", new ParseUUIDPipe()) tid: string,
    @Body() body: unknown,
  ) {
    return this.service.dependency(wid, pid, tid, r.user.id, body);
  }
  @Delete(":tid/dependencies")
  removeDependency(
    @Req() r: AuthRequest,
    @Param("wid", new ParseUUIDPipe()) wid: string,
    @Param("pid", new ParseUUIDPipe()) pid: string,
    @Param("tid", new ParseUUIDPipe()) tid: string,
    @Body() body: unknown,
  ) {
    return this.service.dependency(wid, pid, tid, r.user.id, body, true);
  }
  @Post(":tid/checklists")
  createChecklist(
    @Req() r: AuthRequest,
    @Param("wid", new ParseUUIDPipe()) wid: string,
    @Param("pid", new ParseUUIDPipe()) pid: string,
    @Param("tid", new ParseUUIDPipe()) tid: string,
    @Body() body: unknown,
  ) {
    return this.service.createChecklist(wid, pid, tid, r.user.id, body);
  }
  @Patch(":tid/checklists/:cid")
  editChecklist(
    @Req() r: AuthRequest,
    @Param("wid", new ParseUUIDPipe()) wid: string,
    @Param("pid", new ParseUUIDPipe()) pid: string,
    @Param("tid", new ParseUUIDPipe()) tid: string,
    @Param("cid", new ParseUUIDPipe()) cid: string,
    @Body() body: unknown,
  ) {
    return this.service.editChecklist(wid, pid, tid, cid, r.user.id, body);
  }
  @Delete(":tid/checklists/:cid")
  removeChecklist(
    @Req() r: AuthRequest,
    @Param("wid", new ParseUUIDPipe()) wid: string,
    @Param("pid", new ParseUUIDPipe()) pid: string,
    @Param("tid", new ParseUUIDPipe()) tid: string,
    @Param("cid", new ParseUUIDPipe()) cid: string,
    @Body() body: unknown,
  ) {
    return this.service.editChecklist(
      wid,
      pid,
      tid,
      cid,
      r.user.id,
      body,
      true,
    );
  }
  @Post(":tid/checklists/:cid/reorder")
  reorderChecklist(
    @Req() r: AuthRequest,
    @Param("wid", new ParseUUIDPipe()) wid: string,
    @Param("pid", new ParseUUIDPipe()) pid: string,
    @Param("tid", new ParseUUIDPipe()) tid: string,
    @Param("cid", new ParseUUIDPipe()) cid: string,
    @Body() body: unknown,
  ) {
    return this.service.reorderChecklist(wid, pid, tid, cid, r.user.id, body);
  }
  @Post(":tid/checklists/:cid/items")
  createItem(
    @Req() r: AuthRequest,
    @Param("wid", new ParseUUIDPipe()) wid: string,
    @Param("pid", new ParseUUIDPipe()) pid: string,
    @Param("tid", new ParseUUIDPipe()) tid: string,
    @Param("cid", new ParseUUIDPipe()) cid: string,
    @Body() body: unknown,
  ) {
    return this.service.createChecklistItem(
      wid,
      pid,
      tid,
      cid,
      r.user.id,
      body,
    );
  }
  @Patch(":tid/checklists/:cid/items/:iid")
  editItem(
    @Req() r: AuthRequest,
    @Param("wid", new ParseUUIDPipe()) wid: string,
    @Param("pid", new ParseUUIDPipe()) pid: string,
    @Param("tid", new ParseUUIDPipe()) tid: string,
    @Param("cid", new ParseUUIDPipe()) cid: string,
    @Param("iid", new ParseUUIDPipe()) iid: string,
    @Body() body: unknown,
  ) {
    return this.service.editChecklistItem(
      wid,
      pid,
      tid,
      cid,
      iid,
      r.user.id,
      body,
    );
  }
  @Delete(":tid/checklists/:cid/items/:iid")
  removeItem(
    @Req() r: AuthRequest,
    @Param("wid", new ParseUUIDPipe()) wid: string,
    @Param("pid", new ParseUUIDPipe()) pid: string,
    @Param("tid", new ParseUUIDPipe()) tid: string,
    @Param("cid", new ParseUUIDPipe()) cid: string,
    @Param("iid", new ParseUUIDPipe()) iid: string,
    @Body() body: unknown,
  ) {
    return this.service.editChecklistItem(
      wid,
      pid,
      tid,
      cid,
      iid,
      r.user.id,
      body,
      true,
    );
  }
  @Post(":tid/checklists/:cid/items/:iid/reorder")
  reorderItem(
    @Req() r: AuthRequest,
    @Param("wid", new ParseUUIDPipe()) wid: string,
    @Param("pid", new ParseUUIDPipe()) pid: string,
    @Param("tid", new ParseUUIDPipe()) tid: string,
    @Param("cid", new ParseUUIDPipe()) cid: string,
    @Param("iid", new ParseUUIDPipe()) iid: string,
    @Body() body: unknown,
  ) {
    return this.service.reorderChecklist(
      wid,
      pid,
      tid,
      cid,
      r.user.id,
      body,
      iid,
    );
  }
}
@ApiTags("project task configuration")
@ApiBearerAuth()
@UseGuards(AccessGuard)
@Controller("workspaces/:wid/projects/:pid/task-configuration")
export class TaskConfigurationController {
  constructor(private readonly service: TaskService) {}
  @Get("")
  get(
    @Req() r: AuthRequest,
    @Param("wid", new ParseUUIDPipe()) wid: string,
    @Param("pid", new ParseUUIDPipe()) pid: string,
  ) {
    return this.service.configuration(wid, pid, r.user.id);
  }
  @Post("labels")
  createLabel(
    @Req() r: AuthRequest,
    @Param("wid", new ParseUUIDPipe()) wid: string,
    @Param("pid", new ParseUUIDPipe()) pid: string,
    @Body() body: unknown,
  ) {
    return this.service.defineLabel(wid, pid, r.user.id, body);
  }
  @Patch("labels/:id")
  editLabel(
    @Req() r: AuthRequest,
    @Param("wid", new ParseUUIDPipe()) wid: string,
    @Param("pid", new ParseUUIDPipe()) pid: string,
    @Param("id", new ParseUUIDPipe()) id: string,
    @Body() body: unknown,
  ) {
    return this.service.defineLabel(wid, pid, r.user.id, body, id);
  }
  @Delete("labels/:id")
  removeLabel(
    @Req() r: AuthRequest,
    @Param("wid", new ParseUUIDPipe()) wid: string,
    @Param("pid", new ParseUUIDPipe()) pid: string,
    @Param("id", new ParseUUIDPipe()) id: string,
    @Body() body: unknown,
  ) {
    return this.service.defineLabel(wid, pid, r.user.id, body, id, true);
  }
  @Post("statuses")
  createStatus(
    @Req() r: AuthRequest,
    @Param("wid", new ParseUUIDPipe()) wid: string,
    @Param("pid", new ParseUUIDPipe()) pid: string,
    @Body() body: unknown,
  ) {
    return this.service.defineWorkflow(wid, pid, r.user.id, body);
  }
  @Patch("statuses/:id")
  editStatus(
    @Req() r: AuthRequest,
    @Param("wid", new ParseUUIDPipe()) wid: string,
    @Param("pid", new ParseUUIDPipe()) pid: string,
    @Param("id", new ParseUUIDPipe()) id: string,
    @Body() body: unknown,
  ) {
    return this.service.defineWorkflow(wid, pid, r.user.id, body, id);
  }
  @Delete("statuses/:id")
  removeStatus(
    @Req() r: AuthRequest,
    @Param("wid", new ParseUUIDPipe()) wid: string,
    @Param("pid", new ParseUUIDPipe()) pid: string,
    @Param("id", new ParseUUIDPipe()) id: string,
    @Body() body: unknown,
  ) {
    return this.service.defineWorkflow(wid, pid, r.user.id, body, id, true);
  }
}

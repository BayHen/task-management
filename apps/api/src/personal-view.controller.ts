import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Req,
  UseGuards,
} from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { AccessGuard, AuthRequest } from "./guards";
import { PersonalViewService } from "./personal-view.service";

@ApiTags("personal task views")
@ApiBearerAuth()
@UseGuards(AccessGuard)
@Controller("workspaces/:wid/my-task-views")
export class PersonalViewController {
  constructor(private readonly service: PersonalViewService) {}

  @Get()
  list(@Req() req: AuthRequest, @Param("wid", ParseUUIDPipe) wid: string) {
    return this.service.list(wid, req.user.id);
  }
  @Put("preference")
  preference(
    @Req() req: AuthRequest,
    @Param("wid", ParseUUIDPipe) wid: string,
    @Body() body: unknown,
  ) {
    return this.service.savePreference(wid, req.user.id, body);
  }
  @Delete("preference")
  reset(@Req() req: AuthRequest, @Param("wid", ParseUUIDPipe) wid: string) {
    return this.service.resetPreference(wid, req.user.id);
  }
  @Post()
  create(
    @Req() req: AuthRequest,
    @Param("wid", ParseUUIDPipe) wid: string,
    @Body() body: unknown,
  ) {
    return this.service.create(wid, req.user.id, body);
  }
  @Patch(":id")
  update(
    @Req() req: AuthRequest,
    @Param("wid", ParseUUIDPipe) wid: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.service.update(wid, req.user.id, id, body);
  }
  @Delete(":id")
  remove(
    @Req() req: AuthRequest,
    @Param("wid", ParseUUIDPipe) wid: string,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    return this.service.remove(wid, req.user.id, id);
  }
}

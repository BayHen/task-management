import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Query,
  Req,
  UseGuards,
} from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import { AccessGuard, AuthRequest } from "./guards";
import { SearchService } from "./search.service";
@Controller("workspaces/:wid/search")
@UseGuards(AccessGuard)
export class SearchController {
  constructor(private readonly service: SearchService) {}
  @Get()
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  search(
    @Req() req: AuthRequest,
    @Param("wid", new ParseUUIDPipe()) wid: string,
    @Query() query: unknown,
  ) {
    return this.service.search(wid, req.user.id, query);
  }
}

import {
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { Throttle } from "@nestjs/throttler";
import { Response } from "express";
import { AttachmentService } from "./attachment.service";
import { AccessGuard, AuthRequest } from "./guards";

@ApiTags("attachments")
@ApiBearerAuth()
@UseGuards(AccessGuard)
@Controller("workspaces/:wid/projects/:pid/tasks/:tid/attachments")
export class AttachmentController {
  constructor(private readonly attachments: AttachmentService) {}

  @Get()
  list(
    @Req() r: AuthRequest,
    @Param("wid", ParseUUIDPipe) wid: string,
    @Param("pid", ParseUUIDPipe) pid: string,
    @Param("tid", ParseUUIDPipe) tid: string,
    @Query() query: unknown,
  ) {
    return this.attachments.list(wid, pid, tid, r.user.id, query);
  }

  @Post()
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @UseInterceptors(
    FileInterceptor("file", {
      limits: { fileSize: 10 * 1024 * 1024, files: 1, fields: 0 },
    }),
  )
  upload(
    @Req() r: AuthRequest,
    @Param("wid", ParseUUIDPipe) wid: string,
    @Param("pid", ParseUUIDPipe) pid: string,
    @Param("tid", ParseUUIDPipe) tid: string,
    @UploadedFile()
    file?: { buffer: Buffer; originalname: string; size: number },
  ) {
    return this.attachments.upload(wid, pid, tid, r.user.id, file);
  }

  @Get(":aid")
  async download(
    @Req() r: AuthRequest,
    @Res() response: Response,
    @Param("wid", ParseUUIDPipe) wid: string,
    @Param("pid", ParseUUIDPipe) pid: string,
    @Param("tid", ParseUUIDPipe) tid: string,
    @Param("aid", ParseUUIDPipe) aid: string,
  ) {
    const { item, bytes } = await this.attachments.download(
      wid,
      pid,
      tid,
      aid,
      r.user.id,
    );
    response.set({
      "Content-Type": item.mimeType,
      "Content-Length": String(bytes.length),
      "Content-Disposition": `attachment; filename="download"; filename*=UTF-8''${encodeURIComponent(item.fileName)}`,
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "sandbox; default-src 'none'",
    });
    response.end(bytes);
  }

  @Get(":aid/preview")
  async preview(
    @Req() r: AuthRequest,
    @Res() response: Response,
    @Param("wid", ParseUUIDPipe) wid: string,
    @Param("pid", ParseUUIDPipe) pid: string,
    @Param("tid", ParseUUIDPipe) tid: string,
    @Param("aid", ParseUUIDPipe) aid: string,
  ) {
    const { item, bytes } = await this.attachments.download(
      wid,
      pid,
      tid,
      aid,
      r.user.id,
    );
    if (!item.mimeType.startsWith("image/")) {
      response.set("Content-Disposition", "attachment");
    } else {
      response.set("Content-Disposition", "inline");
    }
    response.set({
      "Content-Type": item.mimeType,
      "Content-Length": String(bytes.length),
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "sandbox; default-src 'none'",
    });
    response.end(bytes);
  }

  @Delete(":aid")
  remove(
    @Req() r: AuthRequest,
    @Param("wid", ParseUUIDPipe) wid: string,
    @Param("pid", ParseUUIDPipe) pid: string,
    @Param("tid", ParseUUIDPipe) tid: string,
    @Param("aid", ParseUUIDPipe) aid: string,
  ) {
    return this.attachments.remove(wid, pid, tid, aid, r.user.id);
  }
}

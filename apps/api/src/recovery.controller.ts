import { Body, Controller, HttpCode, Post, UseGuards } from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import { ApiBody, ApiTags } from "@nestjs/swagger";
import { OriginGuard } from "./guards";
import { RecoveryService } from "./recovery.service";
@ApiTags("auth")
@Controller("auth")
@UseGuards(OriginGuard)
export class RecoveryController {
  constructor(private readonly recovery: RecoveryService) {}
  @Post("forgot-password")
  @HttpCode(202)
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @ApiBody({
    schema: {
      type: "object",
      additionalProperties: false,
      required: ["email"],
      properties: {
        email: { type: "string", format: "email", maxLength: 254 },
      },
    },
  })
  request(@Body() body: unknown) {
    return this.recovery.request(body);
  }
  @Post("reset-password")
  @HttpCode(204)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @ApiBody({
    schema: {
      type: "object",
      additionalProperties: false,
      required: ["token", "password"],
      properties: {
        token: { type: "string", minLength: 64, maxLength: 64 },
        password: { type: "string", minLength: 12, maxLength: 128 },
      },
    },
  })
  reset(@Body() body: unknown) {
    return this.recovery.reset(body);
  }
}

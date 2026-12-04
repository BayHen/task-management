import {
  Inject,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from "@nestjs/common";
import { OAuth2Client } from "google-auth-library";
import { z } from "zod";
import { ENV, Env } from "./config";

export const googleIdentity = z.object({
  sub: z.string().min(1).max(255),
  email: z
    .email()
    .max(254)
    .transform((email) => email.toLowerCase()),
  email_verified: z.literal(true),
  nonce: z.string().regex(/^[A-Za-z0-9_-]{64}$/),
  name: z.string().trim().min(1).max(500).optional(),
});

@Injectable()
export class GoogleIdentityService {
  private readonly client = new OAuth2Client({
    transporterOptions: { timeout: 10000 },
  });
  constructor(@Inject(ENV) private readonly env: Env) {}
  async verify(credential: string) {
    if (!this.env.GOOGLE_CLIENT_ID)
      throw new ServiceUnavailableException("Google login is not configured");
    try {
      const ticket = await this.client.verifyIdToken({
        idToken: credential,
        audience: this.env.GOOGLE_CLIENT_ID,
      });
      const payload = googleIdentity.parse(ticket.getPayload());
      return {
        ...payload,
        name: (payload.name ?? payload.email.split("@")[0]!).slice(0, 80),
      };
    } catch {
      throw new UnauthorizedException("Invalid Google identity");
    }
  }
}

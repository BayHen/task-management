import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { Inject, Injectable, OnModuleDestroy } from "@nestjs/common";
import { ENV, Env } from "./config";

@Injectable()
export class PrivateStorageService implements OnModuleDestroy {
  private readonly root: string;
  private readonly bucket: string | undefined;
  private readonly s3: S3Client | undefined;

  constructor(@Inject(ENV) env: Env) {
    this.root = resolve(
      env.STORAGE_DIR ?? join(process.cwd(), ".private-uploads"),
    );
    if (env.S3_ENDPOINT) {
      this.bucket = env.S3_BUCKET!;
      this.s3 = new S3Client({
        endpoint: env.S3_ENDPOINT,
        region: env.S3_REGION!,
        forcePathStyle: true,
        credentials: {
          accessKeyId: env.S3_ACCESS_KEY_ID!,
          secretAccessKey: env.S3_SECRET_ACCESS_KEY!,
        },
      });
    }
  }

  newKey() {
    return randomUUID();
  }

  async put(key: string, bytes: Buffer, mimeType: string) {
    if (this.s3) {
      await this.s3.send(
        new PutObjectCommand({
          Bucket: this.bucket,
          Key: key,
          Body: bytes,
          ContentType: mimeType,
        }),
        { abortSignal: AbortSignal.timeout(30000) },
      );
      return;
    }
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    await writeFile(join(this.root, key), bytes, { flag: "wx", mode: 0o600 });
  }

  async get(key: string) {
    if (this.s3) {
      const result = await this.s3.send(
        new GetObjectCommand({ Bucket: this.bucket, Key: key }),
        { abortSignal: AbortSignal.timeout(30000) },
      );
      if (!result.Body) throw new Error("Stored file unavailable");
      return Buffer.from(await result.Body.transformToByteArray());
    }
    return readFile(join(this.root, key));
  }

  async remove(key: string) {
    if (this.s3) {
      await this.s3.send(
        new DeleteObjectCommand({ Bucket: this.bucket, Key: key }),
        { abortSignal: AbortSignal.timeout(30000) },
      );
      return;
    }
    await rm(join(this.root, key), { force: true });
  }

  onModuleDestroy() {
    this.s3?.destroy();
  }
}

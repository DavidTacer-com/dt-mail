import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { AttachmentsController } from "./attachments.controller.js";
import { ImageProxyController } from "./image-proxy.controller.js";
import { OPEN_PART, openImapPart } from "./imap-part.js";
import { defaultFetchPolicy, IMAGE_FETCH_POLICY } from "./ssrf.js";

/** Image proxy and attachment content behind capability URLs (TASK-030c). */
@Module({
  imports: [AuthModule],
  controllers: [ImageProxyController, AttachmentsController],
  providers: [
    { provide: IMAGE_FETCH_POLICY, useValue: defaultFetchPolicy },
    { provide: OPEN_PART, useValue: openImapPart },
  ],
})
export class MediaModule {}

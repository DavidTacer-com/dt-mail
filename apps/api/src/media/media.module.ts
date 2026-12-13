import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { AttachmentPreviewController } from "./attachment-preview.controller.js";
import { newPartLimiter, PART_LIMITER } from "./attachment-source.js";
import { AttachmentsController } from "./attachments.controller.js";
import { ImageProxyController } from "./image-proxy.controller.js";
import { OPEN_PART, openImapPart } from "./imap-part.js";
import { defaultFetchPolicy, IMAGE_FETCH_POLICY } from "./ssrf.js";

/** Image proxy and attachment content behind capability URLs (TASK-030c); attachment preview for the session (TASK-053). */
@Module({
  imports: [AuthModule],
  controllers: [ImageProxyController, AttachmentsController, AttachmentPreviewController],
  providers: [
    { provide: IMAGE_FETCH_POLICY, useValue: defaultFetchPolicy },
    { provide: OPEN_PART, useValue: openImapPart },
    { provide: PART_LIMITER, useFactory: newPartLimiter },
  ],
  // One part limiter per process: invitations (TASK-063) read calendar parts through the same one.
  exports: [OPEN_PART, PART_LIMITER],
})
export class MediaModule {}

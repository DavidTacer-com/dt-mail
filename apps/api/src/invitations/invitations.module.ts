import { Module } from "@nestjs/common";
import { MediaModule } from "../media/media.module.js";
import { InvitationsController } from "./invitations.controller.js";
import { InvitationsService } from "./invitations.service.js";

/** Meeting invitations (TASK-063): reads calendar parts like the attachment preview, answers through the outbox. */
@Module({ imports: [MediaModule], controllers: [InvitationsController], providers: [InvitationsService] })
export class InvitationsModule {}

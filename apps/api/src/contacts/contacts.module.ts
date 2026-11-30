import { Module } from "@nestjs/common";
import { ContactsController } from "./contacts.controller.js";

/** `GET /contacts/suggest` (TASK-039). */
@Module({ controllers: [ContactsController] })
export class ContactsModule {}

import { Module } from "@nestjs/common";
import { SearchController } from "./search.controller.js";

/** `GET /search` (TASK-020). */
@Module({ controllers: [SearchController] })
export class SearchModule {}

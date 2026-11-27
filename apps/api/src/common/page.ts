import { applyDecorators, type Type as ClassType } from "@nestjs/common";
import { ApiExtraModels, ApiOkResponse, ApiPropertyOptional, getSchemaPath } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { IsInt, IsOptional, IsString, Max, MaxLength, Min } from "class-validator";
import { CURSOR_MAX_LENGTH, encodeCursor } from "./cursor.js";

// Keyset pagination for list endpoints (ADR-022): `where (sort_key, id) < (…)`, never OFFSET.

export const PAGE_LIMIT_DEFAULT = 50;
export const PAGE_LIMIT_MAX = 100;

export class PageQueryDto {
  @ApiPropertyOptional({ type: "integer", minimum: 1, maximum: PAGE_LIMIT_MAX, default: PAGE_LIMIT_DEFAULT })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(PAGE_LIMIT_MAX)
  limit: number = PAGE_LIMIT_DEFAULT;

  @ApiPropertyOptional({ type: String, maxLength: CURSOR_MAX_LENGTH, description: "Opaque; nextCursor of the previous page" })
  @IsOptional()
  @IsString()
  @MaxLength(CURSOR_MAX_LENGTH)
  cursor?: string;
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

/**
 * Builds a page from rows fetched with `limit + 1`: the extra row only tells that another page exists. The next cursor
 * holds the position of the last returned row.
 */
export function toPage<R, T>(rows: R[], limit: number, position: (row: R) => Record<string, string | number>, map: (row: R) => T): Page<T> {
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  return { items: items.map(map), nextCursor: rows.length > limit && last !== undefined ? encodeCursor(position(last)) : null };
}

/** 200 response `{ items: Item[], nextCursor: string | null }`. */
export function ApiPage(item: ClassType): MethodDecorator & ClassDecorator {
  return applyDecorators(
    ApiExtraModels(item),
    ApiOkResponse({
      schema: {
        type: "object",
        required: ["items", "nextCursor"],
        properties: {
          items: { type: "array", items: { $ref: getSchemaPath(item) } },
          nextCursor: { type: "string", nullable: true },
        },
      },
    }),
  ) as MethodDecorator & ClassDecorator;
}

/** Wspólne części tras Core API: koperta odpowiedzi, błędy, walidacja i stronicowanie. */
import { PageQuery, type ApiErrorBody, type ApiListResponse, type ApiResponse, type ErrorCode } from "@core/contracts";
import type { FastifyRequest } from "fastify";
import { z } from "zod";

export class ApiFailure extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    message: string,
    readonly details: ApiErrorBody["details"] = [],
  ) {
    super(message);
  }
}

export const send = <T>(request: FastifyRequest, data: T): ApiResponse<T> => ({
  data,
  meta: { requestId: request.id },
  error: null,
});

export const sendList = <T>(request: FastifyRequest, data: T[], nextCursor: string | null): ApiListResponse<T> => ({
  data,
  meta: { requestId: request.id, nextCursor },
  error: null,
});

const CursorUuid = z.uuid();
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;

export function parseInput<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) {
    const details: ApiErrorBody["details"] = result.error.issues.map((issue) => ({
      ...(issue.path.length > 0 ? { field: issue.path.map(String).join(".") } : {}),
      message: issue.message,
    }));
    throw new ApiFailure(422, "VALIDATION_FAILED", "Błędne dane wejściowe", details);
  }
  return result.data;
}

function encodeCursor(id: string): string {
  return Buffer.from(id, "utf8").toString("base64url");
}

function decodeCursor(cursor: string): string {
  if (!BASE64URL_RE.test(cursor)) {
    throw new ApiFailure(422, "VALIDATION_FAILED", "Błędne dane wejściowe", [
      { field: "cursor", message: "Nieprawidłowy kursor stronicowania" },
    ]);
  }
  const decoded = Buffer.from(cursor, "base64url").toString("utf8");
  if (!CursorUuid.safeParse(decoded).success || encodeCursor(decoded) !== cursor) {
    throw new ApiFailure(422, "VALIDATION_FAILED", "Błędne dane wejściowe", [
      { field: "cursor", message: "Nieprawidłowy kursor stronicowania" },
    ]);
  }
  return decoded;
}

export interface ParsedPage {
  limit: number;
  afterId?: string;
}

export function parsePageQuery<T extends z.ZodRawShape = Record<never, never>>(
  query: unknown,
  extraFilter?: z.ZodObject<T>,
): ParsedPage & z.infer<z.ZodObject<T>> {
  const schema = extraFilter ? PageQuery.extend(extraFilter.shape) : PageQuery;
  const parsed = parseInput(schema, query ?? {}) as { limit: number; cursor?: string } & z.infer<z.ZodObject<T>>;
  const afterId = parsed.cursor !== undefined ? decodeCursor(parsed.cursor) : undefined;
  return { ...parsed, limit: parsed.limit, ...(afterId ? { afterId } : {}) };
}

export function paginateRows<T extends { id: string }>(
  rows: readonly T[],
  limit: number,
): { items: T[]; nextCursor: string | null } {
  const hasMore = rows.length > limit;
  const items = hasMore ? rows.slice(0, limit) : [...rows];
  const last = items[items.length - 1];
  return {
    items,
    nextCursor: hasMore && last ? encodeCursor(last.id) : null,
  };
}

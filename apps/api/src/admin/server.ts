/**
 * Wejście administracyjne Core API (`/core/admin/v1`) dla MonoriseAdmin (ADR-0025, ADR-0040, ADR-0119). Operator jest
 * zawsze z tokenu, a firma jawnie w ścieżce. Każda zmiana zostawia wpis w dzienniku tej firmy w tej samej transakcji,
 * a każde żądanie ślad w logach serwera.
 */
import { IDEMPOTENCY_REPLAYED_HEADER, UpdateBillingProfile } from "@core/contracts";
import {
  CreateEmergencyAccessRequest,
  CreateSupportAccessEntry,
  ResetOwnerMfa,
  type AdminSupportAccessGrant,
} from "@core/contracts/admin";
import {
  listActiveSupportAccess,
  listEmergencyAccessRequestRefs,
  withOrganization,
  type PrismaClient,
  type Tx,
} from "@core/db";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { writeOperatorAudit, type Operator } from "../audit.js";
import { getBillingProfile, saveBillingProfile } from "../billing-profile.js";
import { ApiFailure, paginateRows, parseInput, parsePageQuery, send, sendList } from "../http.js";
import {
  executeWithIdempotency,
  extractIdempotencyKeyHeader,
  operatorPrincipal,
  parseIdempotencyKeyHeader,
} from "../idempotency.js";
import { toFastifyPath, type RouteDefinition } from "../routes.js";
import {
  createSupportAccessEntry,
  listSupportAccessGrants,
  revokeSupportAccessGrant,
  SUPPORT_ACCESS_RESOURCE_TYPE,
} from "../support-access.js";
import type { OperatorTokenVerifier } from "../tokens.js";
import {
  approveEmergencyAccessRequest,
  createEmergencyAccessRequest,
  getEmergencyAccessRequests,
  rejectEmergencyAccessRequest,
  type OperatorAction,
} from "./emergency-access.js";
import {
  getOrganizationForOperator,
  getSupportAccessGrantsForOperator,
  listOrganizationsForOperator,
  loadAcrossOrganizations,
  organizationRef,
} from "./organizations.js";
import { resetOwnerMfa } from "./owner-mfa.js";
import { ADMIN_ROUTES, EmergencyAccessFilter, OrganizationSearchFilter } from "./routes.js";

export interface AdminRoutesOptions {
  db: PrismaClient;
  verifyOperatorToken: OperatorTokenVerifier;
  getNow: () => Date;
  wakeMailWorker: () => void;
}

const OrganizationParams = z.object({ organizationId: z.uuid() });
const GrantParams = OrganizationParams.extend({ grantId: z.uuid() });
const EmergencyRequestParams = OrganizationParams.extend({ requestId: z.uuid() });

export function registerAdminRoutes(
  app: FastifyInstance,
  { db, verifyOperatorToken, getNow, wakeMailWorker }: AdminRoutesOptions,
): void {
  async function operatorOf(request: FastifyRequest, route: RouteDefinition): Promise<Operator> {
    const header = request.headers.authorization ?? "";
    const token = header.startsWith("Bearer ") ? header.slice(7) : "";
    if (!token) throw new ApiFailure(401, "UNAUTHENTICATED", "Brak tokenu dostępu");
    let claims;
    try {
      claims = await verifyOperatorToken(token);
    } catch {
      throw new ApiFailure(401, "UNAUTHENTICATED", "Token jest nieważny albo wygasł");
    }
    request.log.info({ operatorId: claims.sub, operation: route.operationId }, "żądanie operatora Monorise");
    return { id: claims.sub, name: claims.operator_name };
  }

  const get = <T>(route: RouteDefinition, handle: (request: FastifyRequest) => Promise<T>) =>
    app.route({
      method: "GET",
      url: toFastifyPath(route.path),
      handler: async (request) => {
        await operatorOf(request, route);
        return handle(request);
      },
    });

  /** Czynność w jednej firmie z opcjonalnym `Idempotency-Key`, tak jak `POST` w `/core/v1`. */
  const post = <T>(
    route: RouteDefinition,
    execute: (tx: Tx, action: OperatorAction, request: FastifyRequest) => Promise<T>,
  ) =>
    app.route({
      method: "POST",
      url: toFastifyPath(route.path),
      config: { idempotent: true },
      handler: async (request, reply) => {
        const operator = await operatorOf(request, route);
        const key = parseIdempotencyKeyHeader(extractIdempotencyKeyHeader(request));
        const { organizationId } = parseInput(OrganizationParams.loose(), request.params);
        const run = async (tx: Tx) =>
          send(request, await execute(tx, { organizationId, operator, requestId: request.id }, request));
        if (key === null) {
          const body = await withOrganization(db, organizationId, run);
          wakeMailWorker();
          return reply.status(route.successStatus).send(body);
        }
        const outcome = await executeWithIdempotency({
          db,
          organizationId,
          principal: operatorPrincipal(operator.id),
          key,
          method: route.method,
          pathTemplate: route.path,
          body: request.body,
          params: request.params as Record<string, unknown>,
          getNow,
          run: async (tx) => ({ status: route.successStatus, body: await run(tx) }),
        });
        if (outcome.replayed) void reply.header(IDEMPOTENCY_REPLAYED_HEADER, "true");
        else wakeMailWorker();
        return reply.status(outcome.status).send(outcome.body);
      },
    });

  get(ADMIN_ROUTES.listOrganizations, async (request) => {
    const query = parsePageQuery(request.query, OrganizationSearchFilter);
    const rows = await listOrganizationsForOperator(db, {
      search: query.search,
      afterId: query.afterId,
      take: query.limit + 1,
    });
    const { items, nextCursor } = paginateRows(rows, query.limit);
    return sendList(request, items, nextCursor);
  });

  get(ADMIN_ROUTES.getOrganization, async (request) => {
    const { organizationId } = parseInput(OrganizationParams, request.params);
    return send(
      request,
      await withOrganization(db, organizationId, (tx) => getOrganizationForOperator(tx, organizationId)),
    );
  });

  get(ADMIN_ROUTES.getBillingProfile, async (request) => {
    const { organizationId } = parseInput(OrganizationParams, request.params);
    const profile = await withOrganization(db, organizationId, async (tx) => {
      await organizationRef(tx, organizationId);
      return getBillingProfile(tx, organizationId);
    });
    return send(request, profile);
  });

  app.route({
    method: "PUT",
    url: toFastifyPath(ADMIN_ROUTES.updateBillingProfile.path),
    handler: async (request) => {
      const operator = await operatorOf(request, ADMIN_ROUTES.updateBillingProfile);
      const { organizationId } = parseInput(OrganizationParams, request.params);
      const body = parseInput(UpdateBillingProfile, request.body);
      const profile = await withOrganization(db, organizationId, async (tx) => {
        await organizationRef(tx, organizationId);
        return saveBillingProfile(tx, organizationId, body, (entry) =>
          writeOperatorAudit(tx, { organizationId, operator, requestId: request.id }, entry),
        );
      });
      return send(request, profile);
    },
  });

  get(ADMIN_ROUTES.listOrganizationSupportAccess, async (request) => {
    const { organizationId } = parseInput(OrganizationParams, request.params);
    const query = parsePageQuery(request.query);
    const rows = await withOrganization(db, organizationId, async (tx): Promise<AdminSupportAccessGrant[]> => {
      const organization = await organizationRef(tx, organizationId);
      const grants = await listSupportAccessGrants(tx, { afterId: query.afterId, take: query.limit + 1 });
      return grants.map((grant) => ({ ...grant, organization }));
    });
    const { items, nextCursor } = paginateRows(rows, query.limit);
    return sendList(request, items, nextCursor);
  });

  get(ADMIN_ROUTES.listActiveSupportAccess, async (request) => {
    const query = parsePageQuery(request.query);
    const refs = await listActiveSupportAccess(db, { afterId: query.afterId, take: query.limit + 1 });
    const { items, nextCursor } = paginateRows(refs, query.limit);
    return sendList(request, await loadAcrossOrganizations(db, items, getSupportAccessGrantsForOperator), nextCursor);
  });

  app.route({
    method: "POST",
    url: toFastifyPath(ADMIN_ROUTES.createSupportAccessEntry.path),
    handler: async (request, reply) => {
      const operator = await operatorOf(request, ADMIN_ROUTES.createSupportAccessEntry);
      const { organizationId, grantId } = parseInput(GrantParams, request.params);
      const { product } = parseInput(CreateSupportAccessEntry, request.body);
      const entry = await withOrganization(db, organizationId, (tx) =>
        createSupportAccessEntry(tx, { organizationId, grantId, product, operator, requestId: request.id }),
      );
      wakeMailWorker();
      return reply.status(ADMIN_ROUTES.createSupportAccessEntry.successStatus).send(send(request, entry));
    },
  });

  app.route({
    method: "DELETE",
    url: toFastifyPath(ADMIN_ROUTES.endSupportAccess.path),
    handler: async (request, reply) => {
      const operator = await operatorOf(request, ADMIN_ROUTES.endSupportAccess);
      const { organizationId, grantId } = parseInput(GrantParams, request.params);
      await withOrganization(db, organizationId, (tx) =>
        revokeSupportAccessGrant(
          tx,
          { organizationId, grantId, by: { operator } },
          {
            audit: () =>
              writeOperatorAudit(
                tx,
                { organizationId, operator, requestId: request.id },
                {
                  action: "support_access.revoked",
                  resourceType: SUPPORT_ACCESS_RESOURCE_TYPE,
                  resourceId: grantId,
                  supportAccessGrantId: grantId,
                },
              ),
          },
        ),
      );
      return reply.status(204).send();
    },
  });

  get(ADMIN_ROUTES.listEmergencyAccessRequests, async (request) => {
    const query = parsePageQuery(request.query, EmergencyAccessFilter);
    const refs = await listEmergencyAccessRequestRefs(db, {
      pending: query.pending,
      afterId: query.afterId,
      take: query.limit + 1,
    });
    const { items, nextCursor } = paginateRows(refs, query.limit);
    return sendList(request, await loadAcrossOrganizations(db, items, getEmergencyAccessRequests), nextCursor);
  });

  post(ADMIN_ROUTES.createEmergencyAccessRequest, (tx, action, request) =>
    createEmergencyAccessRequest(tx, action, parseInput(CreateEmergencyAccessRequest, request.body)),
  );
  post(ADMIN_ROUTES.approveEmergencyAccessRequest, (tx, action, request) =>
    approveEmergencyAccessRequest(tx, {
      ...action,
      emergencyRequestId: parseInput(EmergencyRequestParams, request.params).requestId,
    }),
  );
  post(ADMIN_ROUTES.rejectEmergencyAccessRequest, (tx, action, request) =>
    rejectEmergencyAccessRequest(tx, {
      ...action,
      emergencyRequestId: parseInput(EmergencyRequestParams, request.params).requestId,
    }),
  );
  post(ADMIN_ROUTES.resetOwnerMfa, (tx, action, request) =>
    resetOwnerMfa(tx, action, parseInput(ResetOwnerMfa, request.body)),
  );
}

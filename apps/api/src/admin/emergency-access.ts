/**
 * Dostęp awaryjny zespołu Monorise bez zgody Ownera (ADR-0119): tylko atak, awaria z utratą danych albo nakaz organu.
 * Jeden operator prosi i podaje powód, inny zatwierdza, a Owner od razu dostaje e-mail. Zasady dwóch osób, 24 godzin
 * i zakresu z prośby pilnuje też baza.
 */
import {
  EMERGENCY_ACCESS_REQUEST_TTL_HOURS,
  type AdminOrganizationRef,
  type CreateEmergencyAccessRequest,
  type EmergencyAccessRequest,
  type EmergencyAccessStatus,
} from "@core/contracts/admin";
import { uuidv7, type Prisma, type Tx } from "@core/db";
import { writeOperatorAudit, type Operator } from "../audit.js";
import { formatWarsawDateTime, polishList, readDbNow } from "../data-exports.js";
import { queueOwnerNotification } from "../notifications.js";
import {
  activeEntitlement,
  assertSupportableOrganization,
  entitledProducts,
  HOUR_MS,
  PORTAL_SUPPORT_ACCESS_PATH,
  SUPPORT_ACCESS_RESOURCE_TYPE,
  SupportAccessError,
} from "../support-access.js";
import { organizationRef } from "./organizations.js";

const EMERGENCY_REQUEST_RESOURCE_TYPE = "emergency_access_request";

const REQUEST_INCLUDE = {
  products: { include: { product: { select: { key: true, name: true } } } },
  grant: { select: { id: true } },
} satisfies Prisma.EmergencyAccessRequestInclude;

type RequestRow = Prisma.EmergencyAccessRequestGetPayload<{ include: typeof REQUEST_INCLUDE }>;

/** Czynność operatora w jednej firmie. */
export interface OperatorAction {
  organizationId: string;
  operator: Operator;
  requestId: string;
}

function effectiveStatus(row: Pick<RequestRow, "status" | "expiresAt">, now: Date): EmergencyAccessStatus {
  return row.status === "PENDING" && row.expiresAt.getTime() <= now.getTime() ? "EXPIRED" : row.status;
}

function serializeRequest(row: RequestRow, organization: AdminOrganizationRef, now: Date): EmergencyAccessRequest {
  return {
    id: row.id,
    organization,
    status: effectiveStatus(row, now),
    products: row.products
      .map(({ product }) => ({ key: product.key, name: product.name }))
      .sort((a, b) => a.key.localeCompare(b.key)),
    durationHours: row.durationHours,
    reason: row.reason,
    requestedBy: { operatorId: row.requestedByOperatorId, name: row.requestedByOperatorName },
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
    decidedBy:
      row.decidedByOperatorId === null || row.decidedByOperatorName === null
        ? null
        : { operatorId: row.decidedByOperatorId, name: row.decidedByOperatorName },
    decidedAt: row.decidedAt?.toISOString() ?? null,
    grantId: row.grant?.id ?? null,
  };
}

/** Wskazane prośby jednej firmy. */
export async function getEmergencyAccessRequests(
  tx: Tx,
  organization: AdminOrganizationRef,
  ids: readonly string[],
): Promise<EmergencyAccessRequest[]> {
  const rows = await tx.emergencyAccessRequest.findMany({
    where: { id: { in: [...ids] } },
    include: REQUEST_INCLUDE,
  });
  const now = await readDbNow(tx);
  return rows.map((row) => serializeRequest(row, organization, now));
}

/** Składa prośbę. Sama nie daje żadnego dostępu; w dzienniku firmy od razu jest po niej ślad. */
export async function createEmergencyAccessRequest(
  tx: Tx,
  action: OperatorAction,
  input: CreateEmergencyAccessRequest,
): Promise<EmergencyAccessRequest> {
  const { organizationId, operator } = action;
  const now = await readDbNow(tx);
  const organization = await organizationRef(tx, organizationId);
  assertSupportableOrganization(
    await tx.organization.findUniqueOrThrow({ where: { id: organizationId }, select: { status: true } }),
  );
  const products = await entitledProducts(tx, organizationId, input.products, now);
  const id = uuidv7(now.getTime());
  await tx.emergencyAccessRequest.create({
    data: {
      id,
      organizationId,
      reason: input.reason,
      durationHours: input.durationHours,
      requestedByOperatorId: operator.id,
      requestedByOperatorName: operator.name,
      expiresAt: new Date(now.getTime() + EMERGENCY_ACCESS_REQUEST_TTL_HOURS * HOUR_MS),
      createdAt: now,
    },
  });
  await tx.emergencyAccessRequestProduct.createMany({
    data: products.map((product) => ({ organizationId, requestId: id, productId: product.id })),
  });
  await writeOperatorAudit(tx, action, {
    action: "support_access.emergency_requested",
    resourceType: EMERGENCY_REQUEST_RESOURCE_TYPE,
    resourceId: id,
    metadata: {
      products: products.map(({ key }) => key),
      durationHours: input.durationHours,
      reason: input.reason,
    },
  });
  return (await getEmergencyAccessRequests(tx, organization, [id]))[0]!;
}

/** Blokuje prośbę na czas decyzji, więc dwie decyzje naraz nie przejdą, i sprawdza, czy nadal na nią czeka. */
async function lockPendingRequest(tx: Tx, id: string): Promise<{ row: RequestRow; now: Date }> {
  await tx.$queryRaw`SELECT "id" FROM "public"."emergency_access_requests" WHERE "id" = ${id}::uuid FOR UPDATE`;
  const now = await readDbNow(tx);
  const row = await tx.emergencyAccessRequest.findUnique({ where: { id }, include: REQUEST_INCLUDE });
  if (!row) throw new SupportAccessError(404, "NOT_FOUND", "Nie znaleziono prośby o dostęp awaryjny");
  const status = effectiveStatus(row, now);
  if (status !== "PENDING") {
    throw new SupportAccessError(
      409,
      "CONFLICT",
      status === "EXPIRED" ? "Ta prośba wygasła. Złóż nową." : "Ta prośba jest już rozstrzygnięta",
    );
  }
  return { row, now };
}

/** Zatwierdza cudzą prośbę: od tej chwili zespół Monorise ma dostęp, a Owner dostaje e-mail z powodem. */
export async function approveEmergencyAccessRequest(
  tx: Tx,
  action: OperatorAction & { emergencyRequestId: string },
): Promise<EmergencyAccessRequest> {
  const { organizationId, operator, emergencyRequestId } = action;
  const { row, now } = await lockPendingRequest(tx, emergencyRequestId);
  if (row.requestedByOperatorId === operator.id) {
    throw new SupportAccessError(
      403,
      "PERMISSION_DENIED",
      "Własnej prośby nie można zatwierdzić. Musi to zrobić inny operator.",
    );
  }
  const organization = await organizationRef(tx, organizationId);
  assertSupportableOrganization(
    await tx.organization.findUniqueOrThrow({ where: { id: organizationId }, select: { status: true } }),
  );
  const productIds = row.products.map(({ productId }) => productId);
  const entitled = await tx.entitlement.findMany({
    where: { ...activeEntitlement(organizationId, now), productId: { in: productIds } },
    select: { productId: true },
  });
  if (new Set(entitled.map(({ productId }) => productId)).size !== productIds.length) {
    throw new SupportAccessError(409, "CONFLICT", "Firma nie ma już dostępu do jednej z aplikacji. Złóż nową prośbę.");
  }

  await tx.emergencyAccessRequest.updateMany({
    where: { id: row.id },
    data: {
      status: "APPROVED",
      decidedAt: now,
      decidedByOperatorId: operator.id,
      decidedByOperatorName: operator.name,
    },
  });
  const grantId = uuidv7(now.getTime());
  const expiresAt = new Date(now.getTime() + row.durationHours * HOUR_MS);
  await tx.supportAccessGrant.create({
    data: {
      id: grantId,
      organizationId,
      kind: "EMERGENCY",
      reason: row.reason,
      emergencyRequestId: row.id,
      startsAt: now,
      expiresAt,
      createdAt: now,
    },
  });
  await tx.supportAccessGrantProduct.createMany({
    data: productIds.map((productId) => ({ organizationId, grantId, productId })),
  });
  const products = row.products.map(({ product }) => product).sort((a, b) => a.key.localeCompare(b.key));
  await writeOperatorAudit(tx, action, {
    action: "support_access.emergency_granted",
    resourceType: SUPPORT_ACCESS_RESOURCE_TYPE,
    resourceId: grantId,
    metadata: {
      products: products.map(({ key }) => key),
      expiresAt: expiresAt.toISOString(),
      reason: row.reason,
      emergencyRequestId: row.id,
    },
    supportAccessGrantId: grantId,
  });
  const names = polishList(products.map(({ name }) => name));
  await queueOwnerNotification(tx, {
    organizationId,
    category: "security",
    portalPath: PORTAL_SUPPORT_ACCESS_PATH,
    title: `Zespół Monorise uruchomił dostęp awaryjny do ${names}`,
    body:
      `Do ${formatWarsawDateTime(expiresAt)} zespół Monorise może oglądać dane Twojej firmy w ${names} bez Twojej ` +
      "zgody. Robimy to tylko przy ataku, awarii z utratą danych albo nakazie organu.\n\n" +
      `Powód: ${row.reason}\n\n` +
      `Prośba: ${row.requestedByOperatorName}. Zatwierdzenie: ${operator.name}.\n\n` +
      "Zespół Monorise nie może niczego zmienić, każde wejście zapisujemy w dzienniku firmy, a dostęp skończy się sam.",
    now,
  });
  return (await getEmergencyAccessRequests(tx, organization, [row.id]))[0]!;
}

/** Odrzuca prośbę. Może to zrobić także osoba, która ją złożyła, gdy dostęp nie jest już potrzebny. */
export async function rejectEmergencyAccessRequest(
  tx: Tx,
  action: OperatorAction & { emergencyRequestId: string },
): Promise<EmergencyAccessRequest> {
  const { organizationId, operator, emergencyRequestId } = action;
  const { row, now } = await lockPendingRequest(tx, emergencyRequestId);
  await tx.emergencyAccessRequest.updateMany({
    where: { id: row.id },
    data: {
      status: "REJECTED",
      decidedAt: now,
      decidedByOperatorId: operator.id,
      decidedByOperatorName: operator.name,
    },
  });
  await writeOperatorAudit(tx, action, {
    action: "support_access.emergency_rejected",
    resourceType: EMERGENCY_REQUEST_RESOURCE_TYPE,
    resourceId: row.id,
  });
  return (await getEmergencyAccessRequests(tx, await organizationRef(tx, organizationId), [row.id]))[0]!;
}

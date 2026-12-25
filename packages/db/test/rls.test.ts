import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  accountClaims,
  claimMailOutboxJobs,
  claimPushJobs,
  claimPushReceipts,
  cleanupExpiredIdempotencyKeys,
  cleanupMailOutbox,
  cleanupPushOutbox,
  cleanupUnusedPushDevices,
  createDb,
  domainOwner,
  hashToken,
  invitationByTokenHash,
  listActiveSupportAccess,
  listAdminOrganizations,
  listEmergencyAccessRequestRefs,
  listExpiredInvoices,
  listRetainedInvoiceRefs,
  releaseCompetingDomainClaims,
  releasePushDevice,
  SUPPORT_ENTRY_MAX_MS,
  supportEntryClaims,
  uuidv7,
  withOrganization,
  type Tx,
} from "../src/index.js";

// Rola aplikacji (core_app): RLS obowiązuje ją zawsze. Lokalnie: pnpm db:up && pnpm db:migrate.
const url =
  process.env.CORE_TEST_APP_DATABASE_URL ?? "postgresql://core_app:core_app@localhost:5433/monorise_core_test";
const ownerUrl =
  process.env.CORE_TEST_DATABASE_URL ?? "postgresql://core_owner:core_owner@localhost:5433/monorise_core_test";
const db = createDb(url);
const ownerDb = createDb(ownerUrl);

interface Company {
  id: string;
  domain: string;
  employeeId: string;
  accountId: string;
}

async function createCompany(name: string): Promise<Company> {
  const id = uuidv7();
  const domain = `${id.slice(-8)}-${name.toLowerCase()}.test`;
  const employeeId = uuidv7();
  const accountId = uuidv7();
  const email = `anna@${domain}`;
  await db.authUser.create({ data: { id: accountId, name: `Anna ${name}`, email, emailVerified: true } });
  await withOrganization(db, id, async (tx) => {
    await tx.organization.create({ data: { id, name, createdVia: "SELF_SIGNUP" } });
    await tx.organizationDomain.create({
      data: { id: uuidv7(), organizationId: id, domain, verificationMethod: "DNS_TXT", isPrimary: true },
    });
    await tx.employee.create({ data: { id: employeeId, organizationId: id, firstName: "Anna", lastName: name } });
    await tx.account.create({
      data: { id: accountId, organizationId: id, employeeId, email, normalizedEmail: email, status: "ACTIVE" },
    });
    await tx.organization.update({ where: { id }, data: { ownerAccountId: accountId } });
  });
  return { id, domain, employeeId, accountId };
}

let acme: Company;
let globex: Company;
let acmeKrakowId: string;
let acmeMagazynId: string;
let acmeMembershipId: string;
let globexGdanskId: string;
let globexMembershipId: string;

beforeAll(async () => {
  acme = await createCompany("Acme");
  globex = await createCompany("Globex");

  acmeKrakowId = uuidv7();
  acmeMagazynId = uuidv7();
  acmeMembershipId = uuidv7();
  await withOrganization(db, acme.id, async (tx) => {
    await tx.organizationUnit.create({
      data: { id: acmeKrakowId, organizationId: acme.id, name: "Kraków", type: "BRANCH" },
    });
    await tx.organizationUnit.create({
      data: {
        id: acmeMagazynId,
        organizationId: acme.id,
        parentId: acmeKrakowId,
        name: "Magazyn",
        type: "TEAM",
      },
    });
    await tx.unitMembership.create({
      data: {
        id: acmeMembershipId,
        organizationId: acme.id,
        unitId: acmeMagazynId,
        employeeId: acme.employeeId,
        role: "LEADER",
      },
    });
  });

  globexGdanskId = uuidv7();
  globexMembershipId = uuidv7();
  await withOrganization(db, globex.id, async (tx) => {
    await tx.organizationUnit.create({
      data: { id: globexGdanskId, organizationId: globex.id, name: "Gdańsk", type: "BRANCH" },
    });
    await tx.unitMembership.create({
      data: {
        id: globexMembershipId,
        organizationId: globex.id,
        unitId: globexGdanskId,
        employeeId: globex.employeeId,
        role: "MEMBER",
      },
    });
  });
});

afterAll(async () => {
  for (const company of [acme, globex]) {
    if (!company) continue;
    await withOrganization(db, company.id, (tx) => tx.organization.delete({ where: { id: company.id } }));
    await db.authUser.delete({ where: { id: company.accountId } });
  }
  await db.$disconnect();
  await ownerDb.$disconnect();
});

describe("separacja firm (RLS)", () => {
  it("rola aplikacji nie omija RLS i nie jest właścicielem tabel", async () => {
    const [role] = await db.$queryRaw<{ bypass: boolean; owner: boolean }[]>`
      SELECT r.rolbypassrls AS bypass,
             EXISTS (SELECT 1 FROM pg_tables t WHERE t.tableowner = current_user) AS owner
      FROM pg_roles r WHERE r.rolname = current_user`;
    expect(role).toEqual({ bypass: false, owner: false });
  });

  it("funkcje core_lookup działają bez BYPASSRLS, a właściciel tabel nie widzi przez to danych firm (MonoriseCore#256)", async () => {
    // Na AWS (RDS) roli z BYPASSRLS nie da się założyć, więc nowa tabela z prawami core_lookup potrzebuje tej polityki
    const tables = await db.$queryRaw<{ name: string; using: string | null }[]>`
      SELECT c.relname::text AS name, p.qual AS using
      FROM pg_class c
      LEFT JOIN pg_policies p ON p.schemaname = 'public' AND p.tablename = c.relname
        AND p.policyname = 'core_lookup_access' AND p.roles = '{core_lookup}' AND p.cmd = 'ALL'
      WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND c.relrowsecurity
        AND (has_any_column_privilege('core_lookup', c.oid, 'SELECT, UPDATE')
          OR has_table_privilege('core_lookup', c.oid, 'DELETE'))
      ORDER BY 1`;
    expect(tables.length).toBeGreaterThanOrEqual(17);
    expect(tables.filter(({ using }) => using !== "(CURRENT_USER = 'core_lookup'::name)")).toEqual([]);

    // core_owner jest członkiem core_lookup, ale poza funkcjami tej roli dalej obowiązuje go RLS
    expect(await ownerDb.organization.count()).toBe(0);
    expect(await ownerDb.account.count()).toBe(0);
    const [acmeClaims] = await db.$queryRaw<{ found: boolean }[]>`
      SELECT EXISTS (SELECT 1 FROM public.account_claims(${acme.accountId}::uuid)) AS found`;
    expect(acmeClaims).toEqual({ found: true });
  });

  it("firma widzi tylko swoich pracowników, jednostki, członkostwa i siebie", async () => {
    const employees = await withOrganization(db, acme.id, (tx) => tx.employee.findMany());
    expect(employees.map((e) => e.id)).toContain(acme.employeeId);
    expect(employees.every((e) => e.organizationId === acme.id)).toBe(true);

    const organizations = await withOrganization(db, acme.id, (tx) => tx.organization.findMany());
    expect(organizations.map((o) => o.id)).toEqual([acme.id]);
    expect(organizations[0]?.ownerAccountId).toBe(acme.accountId);

    const units = await withOrganization(db, acme.id, (tx) => tx.organizationUnit.findMany());
    expect(units.map((u) => u.id).sort()).toEqual([acmeKrakowId, acmeMagazynId].sort());
    expect(units.every((u) => u.organizationId === acme.id)).toBe(true);

    const memberships = await withOrganization(db, acme.id, (tx) => tx.unitMembership.findMany());
    expect(memberships.map((m) => m.id)).toEqual([acmeMembershipId]);
    expect(memberships.every((m) => m.organizationId === acme.id)).toBe(true);
  });

  it("bez wskazania firmy baza nie zwraca żadnych danych firm", async () => {
    expect(await db.employee.findMany()).toEqual([]);
    expect(await db.organization.findMany()).toEqual([]);
    expect(await db.account.findMany()).toEqual([]);
    expect(await db.organizationUnit.findMany()).toEqual([]);
    expect(await db.unitMembership.findMany()).toEqual([]);
  });

  it("nie da się zmienić ani usunąć danych innej firmy", async () => {
    const updatedEmployee = await withOrganization(db, acme.id, (tx) =>
      tx.employee.updateMany({ where: { id: globex.employeeId }, data: { jobTitle: "Przejęty" } }),
    );
    expect(updatedEmployee.count).toBe(0);
    const deletedAccount = await withOrganization(db, acme.id, (tx) =>
      tx.account.deleteMany({ where: { id: globex.accountId } }),
    );
    expect(deletedAccount.count).toBe(0);
    const updatedUnit = await withOrganization(db, acme.id, (tx) =>
      tx.organizationUnit.updateMany({ where: { id: globexGdanskId }, data: { name: "Przejęty" } }),
    );
    expect(updatedUnit.count).toBe(0);
    const deletedUnit = await withOrganization(db, acme.id, (tx) =>
      tx.organizationUnit.deleteMany({ where: { id: globexGdanskId } }),
    );
    expect(deletedUnit.count).toBe(0);
    const updatedMembership = await withOrganization(db, acme.id, (tx) =>
      tx.unitMembership.updateMany({ where: { id: globexMembershipId }, data: { role: "LEADER" } }),
    );
    expect(updatedMembership.count).toBe(0);
    const deletedMembership = await withOrganization(db, acme.id, (tx) =>
      tx.unitMembership.deleteMany({ where: { id: globexMembershipId } }),
    );
    expect(deletedMembership.count).toBe(0);
  });

  it("nie da się dopisać danych do innej firmy", async () => {
    await expect(
      withOrganization(db, acme.id, (tx) =>
        tx.employee.create({
          data: { id: uuidv7(), organizationId: globex.id, firstName: "Jan", lastName: "Intruz" },
        }),
      ),
    ).rejects.toThrow(/row-level security|violates/i);

    await expect(
      withOrganization(db, acme.id, (tx) =>
        tx.organizationUnit.create({
          data: { id: uuidv7(), organizationId: globex.id, name: "Obcy oddział", type: "BRANCH" },
        }),
      ),
    ).rejects.toThrow(/row-level security|violates/i);

    await expect(
      withOrganization(db, acme.id, (tx) =>
        tx.unitMembership.create({
          data: {
            id: uuidv7(),
            organizationId: globex.id,
            unitId: globexGdanskId,
            employeeId: globex.employeeId,
            role: "MEMBER",
          },
        }),
      ),
    ).rejects.toThrow(/row-level security|violates/i);
  });

  it("klucze złożone odrzucają rodzica, jednostkę, pracownika i Ownera z innej firmy", async () => {
    await expect(
      withOrganization(db, acme.id, (tx) =>
        tx.organizationUnit.create({
          data: {
            id: uuidv7(),
            organizationId: acme.id,
            parentId: globexGdanskId,
            name: "Zły rodzic",
            type: "TEAM",
          },
        }),
      ),
    ).rejects.toThrow(/foreign key|violates/i);

    await expect(
      withOrganization(db, acme.id, (tx) =>
        tx.unitMembership.create({
          data: {
            id: uuidv7(),
            organizationId: acme.id,
            unitId: globexGdanskId,
            employeeId: acme.employeeId,
            role: "MEMBER",
          },
        }),
      ),
    ).rejects.toThrow(/foreign key|violates/i);

    await expect(
      withOrganization(db, acme.id, (tx) =>
        tx.unitMembership.create({
          data: {
            id: uuidv7(),
            organizationId: acme.id,
            unitId: acmeKrakowId,
            employeeId: globex.employeeId,
            role: "MEMBER",
          },
        }),
      ),
    ).rejects.toThrow(/foreign key|violates/i);

    const globexMemberEmployeeId = uuidv7();
    const globexMemberAccountId = uuidv7();
    const globexMemberEmail = `jan@${globex.domain}`;
    await db.authUser.create({
      data: { id: globexMemberAccountId, name: "Jan Globex", email: globexMemberEmail, emailVerified: true },
    });
    try {
      await withOrganization(db, globex.id, async (tx) => {
        await tx.employee.create({
          data: { id: globexMemberEmployeeId, organizationId: globex.id, firstName: "Jan", lastName: "Globex" },
        });
        await tx.account.create({
          data: {
            id: globexMemberAccountId,
            organizationId: globex.id,
            employeeId: globexMemberEmployeeId,
            email: globexMemberEmail,
            normalizedEmail: globexMemberEmail,
            status: "ACTIVE",
          },
        });
      });

      // Używamy konta z Globex, które NIE jest Ownerem Globex, żeby pominąć indeks unikalny
      // organizations_ownerAccountId_key i rzeczywiście przetestować klucz złożony organizations_id_ownerAccountId_fkey.
      await expect(
        withOrganization(db, acme.id, (tx) =>
          tx.organization.update({
            where: { id: acme.id },
            data: { ownerAccountId: globexMemberAccountId },
          }),
        ),
      ).rejects.toThrow(/organizations_id_ownerAccountId_fkey|foreign key/i);
    } finally {
      await withOrganization(db, globex.id, async (tx) => {
        await tx.account.deleteMany({ where: { id: globexMemberAccountId } });
        await tx.employee.deleteMany({ where: { id: globexMemberEmployeeId } });
      });
      await db.authUser.deleteMany({ where: { id: globexMemberAccountId } });
    }
  });

  it("wyzwalacz blokuje cykle w drzewie jednostek, a FK chroni konto Ownera przed usunięciem", async () => {
    const selfId = uuidv7();
    await expect(
      withOrganization(db, acme.id, (tx) =>
        tx.organizationUnit.create({
          data: { id: selfId, organizationId: acme.id, parentId: selfId, name: "Pętla", type: "TEAM" },
        }),
      ),
    ).rejects.toThrow(/cycle/i);

    await expect(
      withOrganization(db, acme.id, (tx) =>
        tx.organizationUnit.update({ where: { id: acmeKrakowId }, data: { parentId: acmeKrakowId } }),
      ),
    ).rejects.toThrow(/cycle/i);

    await expect(
      withOrganization(db, acme.id, (tx) =>
        tx.organizationUnit.update({ where: { id: acmeKrakowId }, data: { parentId: acmeMagazynId } }),
      ),
    ).rejects.toThrow(/cycle/i);

    const subTeamId = uuidv7();
    await withOrganization(db, acme.id, (tx) =>
      tx.organizationUnit.create({
        data: { id: subTeamId, organizationId: acme.id, parentId: acmeMagazynId, name: "Zmiana A", type: "TEAM" },
      }),
    );
    await expect(
      withOrganization(db, acme.id, (tx) =>
        tx.organizationUnit.update({ where: { id: acmeKrakowId }, data: { parentId: subTeamId } }),
      ),
    ).rejects.toThrow(/cycle/i);
    await withOrganization(db, acme.id, (tx) => tx.organizationUnit.delete({ where: { id: subTeamId } }));

    await expect(
      withOrganization(db, acme.id, (tx) => tx.account.delete({ where: { id: acme.accountId } })),
    ).rejects.toThrow(/foreign key|restrict|violates/i);
  });

  it("równoległe transakcje tworzące cykl A->B i B->A są serializowane i dokładnie jedna kończy się błędem cyklu", async () => {
    const unitAId = uuidv7();
    const unitBId = uuidv7();
    await withOrganization(db, acme.id, async (tx) => {
      await tx.organizationUnit.create({
        data: { id: unitAId, organizationId: acme.id, name: "Równoległa A", type: "BRANCH" },
      });
      await tx.organizationUnit.create({
        data: { id: unitBId, organizationId: acme.id, name: "Równoległa B", type: "BRANCH" },
      });
    });

    const deferred = () => {
      let resolve!: () => void;
      const promise = new Promise<void>((r) => {
        resolve = r;
      });
      return { promise, resolve };
    };

    const db2 = createDb(url);
    const tx1Updated = deferred();
    const tx2Started = deferred();
    const allowTx1Commit = deferred();

    try {
      const tx1 = withOrganization(db, acme.id, async (tx) => {
        await tx.organizationUnit.update({ where: { id: unitAId }, data: { parentId: unitBId } });
        tx1Updated.resolve();
        await allowTx1Commit.promise;
      });

      const tx2 = tx1Updated.promise.then(() =>
        withOrganization(db2, acme.id, async (tx) => {
          tx2Started.resolve();
          await tx.organizationUnit.update({ where: { id: unitBId }, data: { parentId: unitAId } });
        }),
      );

      await tx2Started.promise;
      // Krótka chwila, by druga transakcja weszła w UPDATE i zatrzymała się na pg_advisory_xact_lock.
      await new Promise((resolve) => setTimeout(resolve, 50));
      allowTx1Commit.resolve();

      const results = await Promise.allSettled([tx1, tx2]);
      const fulfilled = results.filter((r) => r.status === "fulfilled");
      const rejected = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");

      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect(String(rejected[0]!.reason)).toMatch(/cycle/i);
    } finally {
      allowTx1Commit.resolve();
      await db2.$disconnect();
      await withOrganization(db, acme.id, async (tx) => {
        await tx.organizationUnit.updateMany({
          where: { id: { in: [unitAId, unitBId] } },
          data: { parentId: null },
        });
        await tx.organizationUnit.deleteMany({ where: { id: { in: [unitAId, unitBId] } } });
      });
    }
  });

  it("dane do tokenu i właściciel domeny działają ponad granicą firm, tylko dla wskazanego konta", async () => {
    expect(await accountClaims(db, globex.accountId)).toEqual({
      organizationId: globex.id,
      employeeId: globex.employeeId,
      authzRevision: 0,
      accountStatus: "ACTIVE",
      organizationStatus: "PENDING_VERIFICATION",
    });
    expect(await accountClaims(db, uuidv7())).toBeNull();
    // Zasada „wygrywa weryfikacja”: domain_owner zwraca wyłącznie domeny ze statusem VERIFIED
    expect(await domainOwner(db, acme.domain.toUpperCase())).toBeNull();
    expect(await domainOwner(db, "nieznana-domena.test")).toBeNull();
  });
});

describe("dziennik zdarzeń i rejestr uprawnień", () => {
  it("izoluje wpisy firm przez RLS, ukrywa wpisy platformy i blokuje UPDATE oraz DELETE", async () => {
    const acmeEntryId = uuidv7();
    const globexEntryId = uuidv7();
    const platformEntryId = uuidv7();

    await withOrganization(db, acme.id, (tx) =>
      tx.auditLog.create({
        data: {
          id: acmeEntryId,
          organizationId: acme.id,
          actorType: "ACCOUNT",
          actorAccountId: acme.accountId,
          action: "unit.created",
          resourceType: "unit",
          resourceId: acmeKrakowId,
          metadata: { type: "BRANCH" },
        },
      }),
    );

    await withOrganization(db, globex.id, (tx) =>
      tx.auditLog.create({
        data: {
          id: globexEntryId,
          organizationId: globex.id,
          actorType: "ACCOUNT",
          actorAccountId: globex.accountId,
          action: "unit.created",
          resourceType: "unit",
          resourceId: globexGdanskId,
          metadata: { type: "BRANCH" },
        },
      }),
    );

    // Wpis platformowy bez kontekstu firmy
    await db.auditLog.create({
      data: {
        id: platformEntryId,
        organizationId: null,
        actorType: "SYSTEM",
        action: "product.permissions.registered",
        resourceType: "product",
        resourceId: "core",
        metadata: { unchanged: 0 },
      },
    });

    try {
      // Firma A widzi wyłącznie swój wpis; nie widzi wpisów firmy B ani wpisów platformy
      const acmeEntries = await withOrganization(db, acme.id, (tx) => tx.auditLog.findMany());
      expect(acmeEntries.map((entry) => entry.id)).toContain(acmeEntryId);
      expect(acmeEntries.map((entry) => entry.id)).not.toContain(globexEntryId);
      expect(acmeEntries.map((entry) => entry.id)).not.toContain(platformEntryId);
      expect(acmeEntries.every((entry) => entry.organizationId === acme.id)).toBe(true);

      // Bez kontekstu firmy core_app widzi tylko wpisy platformy, nigdy wpisów firm
      const platformEntries = await db.auditLog.findMany();
      expect(platformEntries.map((entry) => entry.id)).toContain(platformEntryId);
      expect(platformEntries.every((entry) => entry.organizationId === null)).toBe(true);

      // Nie można zapisać wpisu cudzej firmy ani wpisu platformowego w kontekście firmy
      await expect(
        withOrganization(db, acme.id, (tx) =>
          tx.auditLog.create({
            data: {
              id: uuidv7(),
              organizationId: globex.id,
              actorType: "ACCOUNT",
              actorAccountId: acme.accountId,
              action: "unit.created",
              resourceType: "unit",
              resourceId: globexGdanskId,
            },
          }),
        ),
      ).rejects.toThrow(/row-level security|violates/i);

      await expect(
        withOrganization(db, acme.id, (tx) =>
          tx.auditLog.create({
            data: {
              id: uuidv7(),
              organizationId: null,
              actorType: "SYSTEM",
              action: "product.permissions.registered",
              resourceType: "product",
              resourceId: "core",
            },
          }),
        ),
      ).rejects.toThrow(/row-level security|violates/i);

      // core_app nie może ani zmieniać, ani usuwać wpisów dziennika
      await expect(
        withOrganization(db, acme.id, (tx) =>
          tx.auditLog.updateMany({ where: { id: acmeEntryId }, data: { action: "tampered" } }),
        ),
      ).rejects.toThrow(/permission denied/i);

      await expect(
        withOrganization(db, acme.id, (tx) => tx.auditLog.deleteMany({ where: { id: acmeEntryId } })),
      ).rejects.toThrow(/permission denied/i);

      // Nawet właściciel tabel (core_owner) nie może zmodyfikować wpisu dziennika
      await expect(
        ownerDb.auditLog.updateMany({ where: { id: acmeEntryId }, data: { action: "tampered" } }),
      ).rejects.toThrow(/immutable|cannot be updated/i);

      await expect(
        ownerDb.auditLog.updateMany({ where: { id: platformEntryId }, data: { action: "tampered" } }),
      ).rejects.toThrow(/immutable|cannot be updated/i);
    } finally {
      await ownerDb.auditLog.deleteMany({ where: { id: { in: [acmeEntryId, globexEntryId, platformEntryId] } } });
    }
  });

  it("usunięcie firmy kaskadowo usuwa jej wpisy dziennika (ADR-0041)", async () => {
    const temp = await createCompany("TempAudit");
    const entryId = uuidv7();
    await withOrganization(db, temp.id, (tx) =>
      tx.auditLog.create({
        data: {
          id: entryId,
          organizationId: temp.id,
          actorType: "ACCOUNT",
          actorAccountId: temp.accountId,
          action: "employee.created",
          resourceType: "employee",
          resourceId: temp.employeeId,
        },
      }),
    );

    expect(await ownerDb.auditLog.count({ where: { id: entryId } })).toBe(1);

    await withOrganization(db, temp.id, (tx) => tx.organization.delete({ where: { id: temp.id } }));
    await db.authUser.delete({ where: { id: temp.accountId } });

    expect(await ownerDb.auditLog.count({ where: { id: entryId } })).toBe(0);
    expect(await withOrganization(db, temp.id, (tx) => tx.auditLog.findMany())).toEqual([]);
  });

  it("egzekwuje prefiks klucza uprawnienia względem produktu i blokuje DELETE uprawnień dla core_app", async () => {
    const suffix = uuidv7().replaceAll("-", "").slice(-6);
    const productKey = `prod${suffix}`;
    const otherProductKey = `other${suffix}`;
    const productId = uuidv7();
    const otherProductId = uuidv7();
    const validPermId = uuidv7();
    const corePermId = uuidv7();
    const coreKey = `core.rls_test_${suffix}.read`;

    await db.product.create({ data: { id: productId, key: productKey, name: "Produkt testowy" } });
    await db.product.create({ data: { id: otherProductId, key: otherProductKey, name: "Inny produkt" } });

    try {
      // Poprawne uprawnienie produktu i platformowe core.*
      await db.permission.create({
        data: { id: validPermId, key: `${productKey}.items.read`, productId, description: "Odczyt pozycji" },
      });
      await db.permission.create({
        data: { id: corePermId, key: coreKey, productId: null, description: "Uprawnienie testowe platformy" },
      });

      // Klucz innego produktu pod tym productId -> odrzucony przez wyzwalacz
      await expect(
        db.permission.create({
          data: { id: uuidv7(), key: `${otherProductKey}.items.read`, productId, description: "Zły prefiks" },
        }),
      ).rejects.toThrow(/permissions_product_prefix|does not match product key/i);

      // Klucz core.* z przypisanym productId -> odrzucony przez CHECK
      await expect(
        db.permission.create({
          data: { id: uuidv7(), key: `core.bad_${suffix}.write`, productId, description: "Core z produktem" },
        }),
      ).rejects.toThrow(
        /permissions_core_product_consistency|permissions_product_prefix|must start with|does not match product key|check constraint|violates/i,
      );

      // Klucz produktu bez productId -> odrzucony przez CHECK
      await expect(
        db.permission.create({
          data: {
            id: uuidv7(),
            key: `${productKey}.items.orphan`,
            productId: null,
            description: "Produkt bez productId",
          },
        }),
      ).rejects.toThrow(
        /permissions_core_product_consistency|permissions_product_prefix|must start with|does not match product key|check constraint|violates/i,
      );

      // Niepoprawny format klucza -> odrzucony przez CHECK
      await expect(
        db.permission.create({
          data: { id: uuidv7(), key: `${productKey}.short`, productId, description: "Za krótki klucz" },
        }),
      ).rejects.toThrow(/permissions_key_format|check constraint|violates/i);

      // core_app nie może usuwać uprawnień ani produktów
      await expect(db.permission.delete({ where: { id: validPermId } })).rejects.toThrow(/permission denied/i);
      await expect(db.product.delete({ where: { id: otherProductId } })).rejects.toThrow(/permission denied/i);
    } finally {
      await ownerDb.permission.deleteMany({ where: { id: { in: [validPermId, corePermId] } } });
      await ownerDb.product.deleteMany({ where: { id: { in: [productId, otherProductId] } } });
    }
  });
});

describe("role, uprawnienia ról i przypisania ról (RLS i wyzwalacze)", () => {
  it("izoluje role i przypisania firm, udostępnia szablony do odczytu i blokuje modyfikację szablonów przez firmę", async () => {
    const suffix = uuidv7().replaceAll("-", "").slice(-6);
    const productKey = `roleprod${suffix}`;
    const productId = uuidv7();
    const prodPermId = uuidv7();
    const prodPerm2Id = uuidv7();
    const corePermId = uuidv7();
    const templateRoleId = uuidv7();
    const acmeRoleId = uuidv7();
    const globexRoleId = uuidv7();
    const acmeAssignmentId = uuidv7();
    const globexAssignmentId = uuidv7();

    await db.product.create({ data: { id: productId, key: productKey, name: "Produkt testowy ról" } });
    await db.permission.create({
      data: { id: prodPermId, key: `${productKey}.entries.read`, productId, description: "Odczyt wpisów" },
    });
    await db.permission.create({
      data: { id: prodPerm2Id, key: `${productKey}.entries.write`, productId, description: "Zapis wpisów" },
    });
    await db.permission.create({
      data: { id: corePermId, key: `core.role_rls_${suffix}.manage`, productId: null, description: "Uprawnienie Core" },
    });

    // Szablon roli tworzony bez kontekstu firmy (przez Core)
    await db.role.create({
      data: {
        id: templateRoleId,
        organizationId: null,
        productId,
        key: `${productKey}.viewer`,
        name: "Podgląd",
        description: "Gotowa rola produktu",
      },
    });
    await db.rolePermission.create({ data: { roleId: templateRoleId, permissionId: prodPermId } });

    try {
      // Role firmowe tworzone w kontekście firmy
      await withOrganization(db, acme.id, async (tx) => {
        await tx.role.create({
          data: { id: acmeRoleId, organizationId: acme.id, productId, name: "Kierownik Acme" },
        });
        await tx.rolePermission.create({ data: { roleId: acmeRoleId, permissionId: prodPermId } });
        await tx.roleAssignment.create({
          data: {
            id: acmeAssignmentId,
            organizationId: acme.id,
            accountId: acme.accountId,
            roleId: acmeRoleId,
            scopeType: "UNIT",
            scopeId: acmeKrakowId,
            grantedByAccountId: acme.accountId,
          },
        });
      });

      await withOrganization(db, globex.id, async (tx) => {
        await tx.role.create({
          data: { id: globexRoleId, organizationId: globex.id, productId, name: "Kierownik Globex" },
        });
        await tx.rolePermission.create({ data: { roleId: globexRoleId, permissionId: prodPermId } });
        await tx.roleAssignment.create({
          data: {
            id: globexAssignmentId,
            organizationId: globex.id,
            accountId: globex.accountId,
            roleId: globexRoleId,
            scopeType: "ORGANIZATION",
            grantedByAccountId: globex.accountId,
          },
        });
      });

      // Firma A widzi swoje role i szablony, ale nie widzi ról firmy B
      const acmeRoles = await withOrganization(db, acme.id, (tx) => tx.role.findMany());
      expect(acmeRoles.map((r) => r.id)).toContain(acmeRoleId);
      expect(acmeRoles.map((r) => r.id)).toContain(templateRoleId);
      expect(acmeRoles.map((r) => r.id)).not.toContain(globexRoleId);

      // Firma A widzi uprawnienia swoich ról i szablonów (wyzwalacz skopiował organizationId), ale nie firmy B
      const acmeRolePerms = await withOrganization(db, acme.id, (tx) => tx.rolePermission.findMany());
      expect(acmeRolePerms.some((rp) => rp.roleId === acmeRoleId && rp.organizationId === acme.id)).toBe(true);
      expect(acmeRolePerms.some((rp) => rp.roleId === templateRoleId && rp.organizationId === null)).toBe(true);
      expect(acmeRolePerms.some((rp) => rp.roleId === globexRoleId)).toBe(false);

      // Firma A widzi wyłącznie swoje przypisania
      const acmeAssignments = await withOrganization(db, acme.id, (tx) => tx.roleAssignment.findMany());
      expect(acmeAssignments.map((a) => a.id)).toEqual([acmeAssignmentId]);

      // Bez kontekstu firmy nie widać ról firmowych ani przypisań (tylko szablony)
      const noContextRoles = await db.role.findMany();
      expect(noContextRoles.map((r) => r.id)).toContain(templateRoleId);
      expect(noContextRoles.map((r) => r.id)).not.toContain(acmeRoleId);
      expect(await db.roleAssignment.findMany()).toEqual([]);

      // Firma nie może utworzyć szablonu ani zmienić istniejącego szablonu ani jego uprawnień
      await expect(
        withOrganization(db, acme.id, (tx) =>
          tx.role.create({
            data: {
              id: uuidv7(),
              organizationId: null,
              productId,
              key: `${productKey}.forged`,
              name: "Fałszywy szablon",
            },
          }),
        ),
      ).rejects.toThrow(/row-level security|violates/i);

      const updatedTemplate = await withOrganization(db, acme.id, (tx) =>
        tx.role.updateMany({ where: { id: templateRoleId }, data: { name: "Przejęty szablon" } }),
      );
      expect(updatedTemplate.count).toBe(0);

      await expect(
        withOrganization(db, acme.id, (tx) =>
          tx.rolePermission.create({
            data: { roleId: templateRoleId, permissionId: prodPerm2Id, organizationId: acme.id },
          }),
        ),
      ).rejects.toThrow(/row-level security|violates/i);

      const deletedTemplatePerm = await withOrganization(db, acme.id, (tx) =>
        tx.rolePermission.deleteMany({ where: { roleId: templateRoleId } }),
      );
      expect(deletedTemplatePerm.count).toBe(0);

      // core_app nie może usuwać ról (tylko archiwizacja)
      await expect(
        withOrganization(db, acme.id, (tx) => tx.role.delete({ where: { id: acmeRoleId } })),
      ).rejects.toThrow(/permission denied/i);

      // Rola firmowa musi mieć NULL w key, a szablon musi mieć niepusty key
      await expect(
        withOrganization(db, acme.id, (tx) =>
          tx.role.create({
            data: {
              id: uuidv7(),
              organizationId: acme.id,
              productId,
              key: `${productKey}.forbidden`,
              name: "Firmowa z kluczem",
            },
          }),
        ),
      ).rejects.toThrow(/roles_template_key_consistency|check constraint|violates/i);

      // Unikalność nazw aktywnych ról firmy bez względu na wielkość liter
      await expect(
        withOrganization(db, acme.id, (tx) =>
          tx.role.create({
            data: { id: uuidv7(), organizationId: acme.id, productId, name: "kierownik acme" },
          }),
        ),
      ).rejects.toThrow(/roles_organizationId_lower_name_active_key|unique|duplicate/i);
    } finally {
      await withOrganization(db, acme.id, (tx) => tx.roleAssignment.deleteMany({ where: { id: acmeAssignmentId } }));
      await withOrganization(db, globex.id, (tx) =>
        tx.roleAssignment.deleteMany({ where: { id: globexAssignmentId } }),
      );
      await withOrganization(ownerDb, acme.id, (tx) => tx.role.deleteMany({ where: { id: acmeRoleId } }));
      await withOrganization(ownerDb, globex.id, (tx) => tx.role.deleteMany({ where: { id: globexRoleId } }));
      await ownerDb.role.deleteMany({ where: { id: templateRoleId } });
      await ownerDb.permission.deleteMany({ where: { id: { in: [prodPermId, prodPerm2Id, corePermId] } } });
      await ownerDb.product.deleteMany({ where: { id: productId } });
    }
  });

  it("egzekwuje spójność produktu w role_permissions, archiwizację roli, granice firm oraz CHECKi w role_assignments", async () => {
    const suffix = uuidv7().replaceAll("-", "").slice(-6);
    const productKey = `chkprod${suffix}`;
    const productId = uuidv7();
    const prodPermId = uuidv7();
    const corePermId = uuidv7();
    const platformRoleId = uuidv7();
    const archivedRoleId = uuidv7();
    const globexRoleId = uuidv7();

    await db.product.create({ data: { id: productId, key: productKey, name: "Produkt walidacji" } });
    await db.permission.create({
      data: { id: prodPermId, key: `${productKey}.entries.read`, productId, description: "Odczyt wpisów" },
    });
    await db.permission.create({
      data: { id: corePermId, key: `core.chk_rls_${suffix}.read`, productId: null, description: "Odczyt Core" },
    });

    try {
      await withOrganization(db, acme.id, async (tx) => {
        await tx.role.create({
          data: { id: platformRoleId, organizationId: acme.id, productId: null, name: "Rola platformowa" },
        });
        await tx.role.create({
          data: {
            id: archivedRoleId,
            organizationId: acme.id,
            productId: null,
            name: "Zarchiwizowana",
            archivedAt: new Date(),
          },
        });
      });

      await withOrganization(db, globex.id, (tx) =>
        tx.role.create({
          data: { id: globexRoleId, organizationId: globex.id, productId: null, name: "Rola Globex" },
        }),
      );

      // Rola platformowa nie może przyjąć uprawnienia produktu
      await expect(
        withOrganization(db, acme.id, (tx) =>
          tx.rolePermission.create({ data: { roleId: platformRoleId, permissionId: prodPermId } }),
        ),
      ).rejects.toThrow(/role_permissions_product_match|does not match/i);

      // Uprawnienie platformowe do roli platformowej przechodzi
      await withOrganization(db, acme.id, (tx) =>
        tx.rolePermission.create({ data: { roleId: platformRoleId, permissionId: corePermId } }),
      );

      // Przypisanie zarchiwizowanej roli odrzucone
      await expect(
        withOrganization(db, acme.id, (tx) =>
          tx.roleAssignment.create({
            data: {
              id: uuidv7(),
              organizationId: acme.id,
              accountId: acme.accountId,
              roleId: archivedRoleId,
              scopeType: "ORGANIZATION",
              grantedByAccountId: acme.accountId,
            },
          }),
        ),
      ).rejects.toThrow(/role_assignments_role_not_archived|archived/i);

      // Rola z innej firmy odrzucona
      await expect(
        withOrganization(db, acme.id, (tx) =>
          tx.roleAssignment.create({
            data: {
              id: uuidv7(),
              organizationId: acme.id,
              accountId: acme.accountId,
              roleId: globexRoleId,
              scopeType: "ORGANIZATION",
              grantedByAccountId: acme.accountId,
            },
          }),
        ),
      ).rejects.toThrow(/role_assignments_role_org_check|does not exist|different organization/i);

      // Konto z innej firmy odrzucone kluczem złożonym
      await expect(
        withOrganization(db, acme.id, (tx) =>
          tx.roleAssignment.create({
            data: {
              id: uuidv7(),
              organizationId: acme.id,
              accountId: globex.accountId,
              roleId: platformRoleId,
              scopeType: "ORGANIZATION",
              grantedByAccountId: acme.accountId,
            },
          }),
        ),
      ).rejects.toThrow(/foreign key|violates/i);

      // Jednostka z innej firmy odrzucona wyzwalaczem
      await expect(
        withOrganization(db, acme.id, (tx) =>
          tx.roleAssignment.create({
            data: {
              id: uuidv7(),
              organizationId: acme.id,
              accountId: acme.accountId,
              roleId: platformRoleId,
              scopeType: "UNIT",
              scopeId: globexGdanskId,
              grantedByAccountId: acme.accountId,
            },
          }),
        ),
      ).rejects.toThrow(/role_assignments_unit_scope_check|does not belong/i);

      // CHECKi zakresu i zakresu dat
      await expect(
        withOrganization(db, acme.id, (tx) =>
          tx.roleAssignment.create({
            data: {
              id: uuidv7(),
              organizationId: acme.id,
              accountId: acme.accountId,
              roleId: platformRoleId,
              scopeType: "ORGANIZATION",
              scopeId: acmeKrakowId,
              grantedByAccountId: acme.accountId,
            },
          }),
        ),
      ).rejects.toThrow(/role_assignments_scope_consistency|check constraint|violates/i);

      await expect(
        withOrganization(db, acme.id, (tx) =>
          tx.roleAssignment.create({
            data: {
              id: uuidv7(),
              organizationId: acme.id,
              accountId: acme.accountId,
              roleId: platformRoleId,
              scopeType: "UNIT",
              scopeId: null,
              grantedByAccountId: acme.accountId,
            },
          }),
        ),
      ).rejects.toThrow(/role_assignments_scope_consistency|check constraint|violates/i);

      await expect(
        withOrganization(db, acme.id, (tx) =>
          tx.roleAssignment.create({
            data: {
              id: uuidv7(),
              organizationId: acme.id,
              accountId: acme.accountId,
              roleId: platformRoleId,
              scopeType: "ORGANIZATION",
              validFrom: new Date("2026-12-10T00:00:00.000Z"),
              validUntil: new Date("2026-12-01T00:00:00.000Z"),
              grantedByAccountId: acme.accountId,
            },
          }),
        ),
      ).rejects.toThrow(/role_assignments_validity_range|check constraint|violates/i);

      // Duplikat przypisania (ORGANIZATION z scopeId = NULL) odrzucony indeksem unikalnym
      const firstId = uuidv7();
      await withOrganization(db, acme.id, (tx) =>
        tx.roleAssignment.create({
          data: {
            id: firstId,
            organizationId: acme.id,
            accountId: acme.accountId,
            roleId: platformRoleId,
            scopeType: "ORGANIZATION",
            grantedByAccountId: acme.accountId,
          },
        }),
      );
      try {
        await expect(
          withOrganization(db, acme.id, (tx) =>
            tx.roleAssignment.create({
              data: {
                id: uuidv7(),
                organizationId: acme.id,
                accountId: acme.accountId,
                roleId: platformRoleId,
                scopeType: "ORGANIZATION",
                grantedByAccountId: acme.accountId,
              },
            }),
          ),
        ).rejects.toThrow(/role_assignments_accountId_roleId_scope_key|unique|duplicate/i);
      } finally {
        await withOrganization(db, acme.id, (tx) => tx.roleAssignment.deleteMany({ where: { id: firstId } }));
      }
    } finally {
      await withOrganization(ownerDb, acme.id, (tx) =>
        tx.role.deleteMany({ where: { id: { in: [platformRoleId, archivedRoleId] } } }),
      );
      await withOrganization(ownerDb, globex.id, (tx) => tx.role.deleteMany({ where: { id: globexRoleId } }));
      await ownerDb.permission.deleteMany({ where: { id: { in: [prodPermId, corePermId] } } });
      await ownerDb.product.deleteMany({ where: { id: productId } });
    }
  });

  it("izoluje entitlements między firmami (brak widoczności bez kontekstu), chroni zapisy i egzekwuje unikalność oraz CHECKi", async () => {
    const suffix = uuidv7().replaceAll("-", "").slice(-6);
    const productKey = `entprod${suffix}`;
    const productId = uuidv7();
    const acmeEntId = uuidv7();
    const globexEntId = uuidv7();
    const secondAcmeEntId = uuidv7();

    await db.product.create({ data: { id: productId, key: productKey, name: "Produkt Entitlement" } });

    const withEntitlementWrite = <T>(
      organizationId: string,
      fn: (tx: Parameters<Parameters<typeof withOrganization>[2]>[0]) => Promise<T>,
    ) =>
      withOrganization(db, organizationId, async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.entitlement_write', 'on', true)`;
        return fn(tx);
      });

    try {
      // Zapis bez flagi operatora jest zablokowany zarówno w zwykłym withOrganization, jak i bez kontekstu firmy
      await expect(
        withOrganization(db, acme.id, (tx) =>
          tx.entitlement.create({
            data: {
              id: uuidv7(),
              organizationId: acme.id,
              productId,
              sourceType: "MANUAL",
              status: "ACTIVE",
            },
          }),
        ),
      ).rejects.toThrow(/row-level security|violates/i);

      await expect(
        db.entitlement.create({
          data: {
            id: uuidv7(),
            organizationId: acme.id,
            productId,
            sourceType: "MANUAL",
            status: "ACTIVE",
          },
        }),
      ).rejects.toThrow(/row-level security|violates/i);

      // Ścieżka operatora Core (kontekst firmy + transakcyjna flaga app.entitlement_write) zapisuje wyłącznie tę firmę
      const createdAcme = await withEntitlementWrite(acme.id, (tx) =>
        tx.entitlement.create({
          data: {
            id: acmeEntId,
            organizationId: acme.id,
            productId,
            sourceType: "MANUAL",
            status: "ACTIVE",
          },
        }),
      );
      expect(createdAcme.id).toBe(acmeEntId);

      // Nawet z flagą operatora nie można zapisać wiersza innej firmy
      await expect(
        withEntitlementWrite(acme.id, (tx) =>
          tx.entitlement.create({
            data: {
              id: uuidv7(),
              organizationId: globex.id,
              productId,
              sourceType: "MANUAL",
              status: "ACTIVE",
            },
          }),
        ),
      ).rejects.toThrow(/row-level security|violates/i);

      await withEntitlementWrite(globex.id, (tx) =>
        tx.entitlement.create({
          data: {
            id: globexEntId,
            organizationId: globex.id,
            productId,
            sourceType: "MANUAL",
            status: "ACTIVE",
          },
        }),
      );

      // Bez kontekstu firmy core_app nie widzi żadnych wierszy entitlements (ścisła izolacja firm)
      expect(await db.entitlement.findMany({ where: { productId } })).toEqual([]);
      expect(await db.entitlement.findMany()).toEqual([]);

      // Firma widzi wyłącznie własny entitlement
      const acmeVisible = await withOrganization(db, acme.id, (tx) =>
        tx.entitlement.findMany({ where: { productId } }),
      );
      expect(acmeVisible.map((e) => e.id)).toEqual([acmeEntId]);

      const globexVisible = await withOrganization(db, globex.id, (tx) =>
        tx.entitlement.findMany({ where: { productId } }),
      );
      expect(globexVisible.map((e) => e.id)).toEqual([globexEntId]);

      // Zwykły kontekst firmy nie może zaktualizować nawet własnego entitlementu, a core_app nie ma DELETE
      const updatedInTenant = await withOrganization(db, acme.id, (tx) =>
        tx.entitlement.updateMany({ where: { id: acmeEntId }, data: { status: "ENDED" } }),
      );
      expect(updatedInTenant.count).toBe(0);

      await expect(
        withEntitlementWrite(acme.id, (tx) => tx.entitlement.delete({ where: { id: acmeEntId } })),
      ).rejects.toThrow(/permission denied/i);

      // Drugi nie-ENDED entitlement dla tej samej pary (firma, produkt) odrzucony indeksem częściowym
      await expect(
        withEntitlementWrite(acme.id, (tx) =>
          tx.entitlement.create({
            data: {
              id: uuidv7(),
              organizationId: acme.id,
              productId,
              sourceType: "MANUAL",
              status: "SUSPENDED",
              suspendedReason: "OVERDUE",
            },
          }),
        ),
      ).rejects.toThrow(/entitlements_organizationId_productId_open_key|unique|duplicate/i);

      // CHECKi: endsAt <= startsAt oraz suspendedReason przy statusie innym niż SUSPENDED
      await expect(
        withEntitlementWrite(acme.id, (tx) =>
          tx.entitlement.create({
            data: {
              id: uuidv7(),
              organizationId: acme.id,
              productId,
              sourceType: "MANUAL",
              status: "ENDED",
              startsAt: new Date("2026-12-10T00:00:00.000Z"),
              endsAt: new Date("2026-12-01T00:00:00.000Z"),
            },
          }),
        ),
      ).rejects.toThrow(/entitlements_period_range|check constraint|violates/i);

      await expect(
        withEntitlementWrite(acme.id, (tx) =>
          tx.entitlement.create({
            data: {
              id: uuidv7(),
              organizationId: acme.id,
              productId,
              sourceType: "MANUAL",
              status: "ENDED",
              suspendedReason: "OVERDUE",
            },
          }),
        ),
      ).rejects.toThrow(/entitlements_suspended_reason_consistency|check constraint|violates/i);

      // Po zakończeniu pierwszego (ENDED) można dodać nowy ACTIVE dla tej samej pary (firma, produkt)
      await withEntitlementWrite(acme.id, (tx) =>
        tx.entitlement.update({ where: { id: acmeEntId }, data: { status: "ENDED" } }),
      );
      const second = await withEntitlementWrite(acme.id, (tx) =>
        tx.entitlement.create({
          data: {
            id: secondAcmeEntId,
            organizationId: acme.id,
            productId,
            sourceType: "MANUAL",
            status: "ACTIVE",
          },
        }),
      );
      expect(second.id).toBe(secondAcmeEntId);
    } finally {
      await ownerDb.entitlement.deleteMany({ where: { id: { in: [acmeEntId, globexEntId, secondAcmeEntId] } } });
      await ownerDb.product.deleteMany({ where: { id: productId } });
    }
  });

  it("izoluje app_access przez RLS, pilnuje klucza złożonego, unikalności ACTIVE i CHECK status/revokedAt", async () => {
    const suffix = uuidv7().replaceAll("-", "").slice(-6);
    const productKey = `appprod${suffix}`;
    const productId = uuidv7();
    const acmeAccessId = uuidv7();
    const acmeRegrantId = uuidv7();
    const globexAccessId = uuidv7();

    await db.product.create({ data: { id: productId, key: productKey, name: "Produkt AppAccess" } });

    try {
      // Bez kontekstu firmy odczyt pusty, zapis odrzucony
      expect(await db.appAccess.findMany({ where: { productId } })).toEqual([]);
      await expect(
        db.appAccess.create({
          data: {
            id: uuidv7(),
            organizationId: acme.id,
            accountId: acme.accountId,
            productId,
            status: "ACTIVE",
            grantedByAccountId: acme.accountId,
          },
        }),
      ).rejects.toThrow(/row-level security|violates/i);

      // Zapis w kontekście firmy działa; DELETE jest zablokowane dla core_app
      await withOrganization(db, acme.id, (tx) =>
        tx.appAccess.create({
          data: {
            id: acmeAccessId,
            organizationId: acme.id,
            accountId: acme.accountId,
            productId,
            status: "ACTIVE",
            grantedByAccountId: acme.accountId,
          },
        }),
      );
      await withOrganization(db, globex.id, (tx) =>
        tx.appAccess.create({
          data: {
            id: globexAccessId,
            organizationId: globex.id,
            accountId: globex.accountId,
            productId,
            status: "ACTIVE",
            grantedByAccountId: globex.accountId,
          },
        }),
      );

      // Izolacja odczytu i aktualizacji między firmami
      const acmeRows = await withOrganization(db, acme.id, (tx) => tx.appAccess.findMany({ where: { productId } }));
      expect(acmeRows.map((row) => row.id)).toEqual([acmeAccessId]);

      const crossUpdate = await withOrganization(db, acme.id, (tx) =>
        tx.appAccess.updateMany({ where: { id: globexAccessId }, data: { status: "REVOKED", revokedAt: new Date() } }),
      );
      expect(crossUpdate.count).toBe(0);

      await expect(
        withOrganization(db, acme.id, (tx) => tx.appAccess.delete({ where: { id: acmeAccessId } })),
      ).rejects.toThrow(/permission denied/i);

      // Klucz złożony odrzuca konto z innej firmy (używamy status: REVOKED, żeby ominąć częściowy indeks ACTIVE)
      await expect(
        withOrganization(db, acme.id, (tx) =>
          tx.appAccess.create({
            data: {
              id: uuidv7(),
              organizationId: acme.id,
              accountId: globex.accountId,
              productId,
              status: "REVOKED",
              revokedAt: new Date(),
              grantedByAccountId: acme.accountId,
            },
          }),
        ),
      ).rejects.toThrow(/app_access_organizationId_accountId_fkey|foreign key/i);

      // Drugi wiersz ACTIVE dla tego samego (accountId, productId) odrzucony
      await expect(
        withOrganization(db, acme.id, (tx) =>
          tx.appAccess.create({
            data: {
              id: uuidv7(),
              organizationId: acme.id,
              accountId: acme.accountId,
              productId,
              status: "ACTIVE",
              grantedByAccountId: acme.accountId,
            },
          }),
        ),
      ).rejects.toThrow(/app_access_accountId_productId_active_key|unique|duplicate/i);

      // CHECK status/revokedAt
      await expect(
        withOrganization(db, acme.id, (tx) =>
          tx.appAccess.update({ where: { id: acmeAccessId }, data: { status: "REVOKED", revokedAt: null } }),
        ),
      ).rejects.toThrow(/app_access_status_revoked_consistency|check constraint|violates/i);

      // Po cofnięciu (REVOKED + revokedAt) można ponownie nadać dostęp nowym wierszem ACTIVE
      await withOrganization(db, acme.id, (tx) =>
        tx.appAccess.update({ where: { id: acmeAccessId }, data: { status: "REVOKED", revokedAt: new Date() } }),
      );
      const regranted = await withOrganization(db, acme.id, (tx) =>
        tx.appAccess.create({
          data: {
            id: acmeRegrantId,
            organizationId: acme.id,
            accountId: acme.accountId,
            productId,
            status: "ACTIVE",
            grantedByAccountId: acme.accountId,
          },
        }),
      );
      expect(regranted.id).toBe(acmeRegrantId);
    } finally {
      await withOrganization(ownerDb, acme.id, (tx) =>
        tx.appAccess.deleteMany({ where: { id: { in: [acmeAccessId, acmeRegrantId] } } }),
      );
      await withOrganization(ownerDb, globex.id, (tx) => tx.appAccess.deleteMany({ where: { id: globexAccessId } }));
      await ownerDb.product.deleteMany({ where: { id: productId } });
    }
  });

  it("izoluje outbox_events przez RLS (z RETURNING), blokuje DELETE dla core_app i sprawdza CHECKi", async () => {
    const acmeEventId = uuidv7();
    const globexEventId = uuidv7();
    const platformEventId = uuidv7();

    try {
      // Zdarzenie firmowe w kontekście firmy (z RETURNING)
      const acmeEvent = await withOrganization(db, acme.id, (tx) =>
        tx.outboxEvent.create({
          data: {
            id: acmeEventId,
            organizationId: acme.id,
            type: "organization.permissions.changed",
            version: 1,
            resourceType: "account",
            resourceId: acme.accountId,
            resourceVersion: 1,
            payload: { authzRevision: 1 },
            occurredAt: new Date(),
            publishedAt: null,
          },
        }),
      );
      expect(acmeEvent.id).toBe(acmeEventId);

      await withOrganization(db, globex.id, (tx) =>
        tx.outboxEvent.create({
          data: {
            id: globexEventId,
            organizationId: globex.id,
            type: "organization.permissions.changed",
            version: 1,
            resourceType: "account",
            resourceId: globex.accountId,
            resourceVersion: 1,
            payload: { authzRevision: 1 },
            occurredAt: new Date(),
            publishedAt: null,
          },
        }),
      );

      // Zdarzenie platformowe (organizationId = null) wyłącznie bez kontekstu firmy
      const platformEvent = await db.outboxEvent.create({
        data: {
          id: platformEventId,
          organizationId: null,
          type: "platform.test.recorded",
          version: 1,
          resourceType: "platform",
          resourceId: "core",
          resourceVersion: 0,
          payload: {},
          occurredAt: new Date(),
          publishedAt: null,
        },
      });
      expect(platformEvent.id).toBe(platformEventId);

      // Firma widzi wyłącznie swoje zdarzenia (nie widzi innej firmy ani platformowych)
      const acmeVisible = await withOrganization(db, acme.id, (tx) =>
        tx.outboxEvent.findMany({ where: { id: { in: [acmeEventId, globexEventId, platformEventId] } } }),
      );
      expect(acmeVisible.map((e) => e.id)).toEqual([acmeEventId]);

      // Bez kontekstu firmy widać wyłącznie zdarzenia platformowe
      const platformVisible = await db.outboxEvent.findMany({
        where: { id: { in: [acmeEventId, globexEventId, platformEventId] } },
      });
      expect(platformVisible.map((e) => e.id)).toEqual([platformEventId]);

      // Nie można dopisać zdarzenia innej firmy ani zdarzenia firmowego bez kontekstu
      await expect(
        withOrganization(db, acme.id, (tx) =>
          tx.outboxEvent.create({
            data: {
              id: uuidv7(),
              organizationId: globex.id,
              type: "organization.permissions.changed",
              version: 1,
              resourceType: "account",
              resourceId: globex.accountId,
              resourceVersion: 2,
              payload: { authzRevision: 2 },
              occurredAt: new Date(),
            },
          }),
        ),
      ).rejects.toThrow(/row-level security|violates/i);

      await expect(
        db.outboxEvent.create({
          data: {
            id: uuidv7(),
            organizationId: acme.id,
            type: "organization.permissions.changed",
            version: 1,
            resourceType: "account",
            resourceId: acme.accountId,
            resourceVersion: 2,
            payload: { authzRevision: 2 },
            occurredAt: new Date(),
          },
        }),
      ).rejects.toThrow(/row-level security|violates/i);

      // core_app nie zmienia zdarzeń (UPDATE) ani ich nie usuwa (DELETE); wysyła je tylko funkcja
      // outbox_publish_pending, która nadaje numer w kanale produktów (MonoriseCore#53)
      await expect(
        withOrganization(db, acme.id, (tx) =>
          tx.outboxEvent.update({ where: { id: acmeEventId }, data: { publishedAt: new Date() } }),
        ),
      ).rejects.toThrow(/permission denied/i);
      await db.$queryRaw`SELECT "public"."outbox_publish_pending"(1000)`;
      const published = await withOrganization(db, acme.id, (tx) =>
        tx.outboxEvent.findUniqueOrThrow({ where: { id: acmeEventId } }),
      );
      expect(published.publishedAt).not.toBeNull();
      expect(published.sequence).toEqual(expect.any(BigInt));

      await expect(
        withOrganization(db, acme.id, (tx) => tx.outboxEvent.delete({ where: { id: acmeEventId } })),
      ).rejects.toThrow(/permission denied/i);

      // CHECKi wersji i resourceVersion
      await expect(
        withOrganization(db, acme.id, (tx) =>
          tx.outboxEvent.create({
            data: {
              id: uuidv7(),
              organizationId: acme.id,
              type: "organization.permissions.changed",
              version: 0,
              resourceType: "account",
              resourceId: acme.accountId,
              resourceVersion: 1,
              payload: {},
              occurredAt: new Date(),
            },
          }),
        ),
      ).rejects.toThrow(/outbox_events_version_positive|check constraint|violates/i);

      await expect(
        withOrganization(db, acme.id, (tx) =>
          tx.outboxEvent.create({
            data: {
              id: uuidv7(),
              organizationId: acme.id,
              type: "organization.permissions.changed",
              version: 1,
              resourceType: "account",
              resourceId: acme.accountId,
              resourceVersion: -1,
              payload: {},
              occurredAt: new Date(),
            },
          }),
        ),
      ).rejects.toThrow(/outbox_events_resource_version_nonnegative|check constraint|violates/i);

      // Odbiorcy zdarzenia skierowanego (ADR-0128): bez pustej listy i bez nadawcy
      for (const recipients of [[], ["fynrafinance", "hirahr"]]) {
        await expect(
          withOrganization(db, acme.id, (tx) =>
            tx.outboxEvent.create({
              data: {
                id: uuidv7(),
                organizationId: acme.id,
                source: "hirahr",
                recipients,
                type: "hirahr.labor_cost.month_published",
                version: 1,
                resourceType: "labor_cost_month",
                resourceId: "2026-11:1",
                resourceVersion: 1,
                payload: {},
                occurredAt: new Date(),
              },
            }),
          ),
        ).rejects.toThrow(/outbox_events_recipients_valid|check constraint|violates/i);
      }
    } finally {
      await ownerDb.outboxEvent.deleteMany({ where: { id: { in: [acmeEventId, globexEventId, platformEventId] } } });
    }
  });
});

describe("zaproszenia pracowników (RLS, jeden PENDING na konto i wyszukiwanie po skrócie tokenu)", () => {
  it("izoluje zaproszenia między firmami, egzekwuje jeden PENDING na konto i ogranicza invitation_by_token_hash do samych id", async () => {
    const acmeInvitedEmpId = uuidv7();
    const acmeInvitedAccId = uuidv7();
    const acmeInvitedEmail = `jan-${acmeInvitedAccId.slice(-6)}@${acme.domain}`;

    const globexInvitedEmpId = uuidv7();
    const globexInvitedAccId = uuidv7();
    const globexInvitedEmail = `ewa-${globexInvitedAccId.slice(-6)}@${globex.domain}`;

    const acmeInvId = uuidv7();
    const acmeInv2Id = uuidv7();
    const globexInvId = uuidv7();
    const acmeTokenHash = hashToken(`acme-token-${acmeInvId}`);
    const acmeToken2Hash = hashToken(`acme-token-2-${acmeInv2Id}`);
    const globexTokenHash = hashToken(`globex-token-${globexInvId}`);
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

    await db.authUser.create({
      data: { id: acmeInvitedAccId, name: "Jan Acme", email: acmeInvitedEmail, emailVerified: false },
    });
    await db.authUser.create({
      data: { id: globexInvitedAccId, name: "Ewa Globex", email: globexInvitedEmail, emailVerified: false },
    });

    try {
      await withOrganization(db, acme.id, async (tx) => {
        await tx.employee.create({
          data: { id: acmeInvitedEmpId, organizationId: acme.id, firstName: "Jan", lastName: "Acme" },
        });
        await tx.account.create({
          data: {
            id: acmeInvitedAccId,
            organizationId: acme.id,
            employeeId: acmeInvitedEmpId,
            email: acmeInvitedEmail,
            normalizedEmail: acmeInvitedEmail,
            status: "INVITED",
          },
        });
        await tx.invitation.create({
          data: {
            id: acmeInvId,
            organizationId: acme.id,
            accountId: acmeInvitedAccId,
            email: acmeInvitedEmail,
            normalizedEmail: acmeInvitedEmail,
            tokenHash: acmeTokenHash,
            status: "PENDING",
            expiresAt,
            invitedByAccountId: acme.accountId,
          },
        });
      });

      await withOrganization(db, globex.id, async (tx) => {
        await tx.employee.create({
          data: { id: globexInvitedEmpId, organizationId: globex.id, firstName: "Ewa", lastName: "Globex" },
        });
        await tx.account.create({
          data: {
            id: globexInvitedAccId,
            organizationId: globex.id,
            employeeId: globexInvitedEmpId,
            email: globexInvitedEmail,
            normalizedEmail: globexInvitedEmail,
            status: "INVITED",
          },
        });
        await tx.invitation.create({
          data: {
            id: globexInvId,
            organizationId: globex.id,
            accountId: globexInvitedAccId,
            email: globexInvitedEmail,
            normalizedEmail: globexInvitedEmail,
            tokenHash: globexTokenHash,
            status: "PENDING",
            expiresAt,
            invitedByAccountId: globex.accountId,
          },
        });
      });

      // Izolacja odczytu między firmami oraz brak widoczności bez kontekstu firmy
      const acmeInvitations = await withOrganization(db, acme.id, (tx) => tx.invitation.findMany());
      expect(acmeInvitations.map((i) => i.id)).toEqual([acmeInvId]);
      expect(await db.invitation.findMany()).toEqual([]);

      // Firma A nie zmieni zaproszenia firmy B ani nie utworzy zaproszenia dla cudzej firmy lub cudzego konta
      const crossUpdate = await withOrganization(db, acme.id, (tx) =>
        tx.invitation.updateMany({ where: { id: globexInvId }, data: { status: "REVOKED" } }),
      );
      expect(crossUpdate.count).toBe(0);

      await expect(
        withOrganization(db, acme.id, (tx) =>
          tx.invitation.create({
            data: {
              id: uuidv7(),
              organizationId: globex.id,
              accountId: globexInvitedAccId,
              email: globexInvitedEmail,
              normalizedEmail: globexInvitedEmail,
              tokenHash: hashToken("cross-org"),
              status: "PENDING",
              expiresAt,
            },
          }),
        ),
      ).rejects.toThrow(/row-level security|violates/i);

      await expect(
        withOrganization(db, acme.id, (tx) =>
          tx.invitation.create({
            data: {
              id: uuidv7(),
              organizationId: acme.id,
              accountId: globexInvitedAccId,
              email: globexInvitedEmail,
              normalizedEmail: globexInvitedEmail,
              tokenHash: hashToken("cross-account-fk"),
              // REVOKED, żeby indeks „jedno PENDING na konto” nie zadziałał przed kluczem obcym
              status: "REVOKED",
              expiresAt,
            },
          }),
        ),
      ).rejects.toThrow(/invitations_organizationId_accountId_fkey|foreign key|violates/i);

      // core_app nie może usuwać zaproszeń
      await expect(
        withOrganization(db, acme.id, (tx) => tx.invitation.delete({ where: { id: acmeInvId } })),
      ).rejects.toThrow(/permission denied/i);

      // Co najwyżej jedno zaproszenie PENDING na konto (częściowy indeks unikalny)
      await expect(
        withOrganization(db, acme.id, (tx) =>
          tx.invitation.create({
            data: {
              id: uuidv7(),
              organizationId: acme.id,
              accountId: acmeInvitedAccId,
              email: acmeInvitedEmail,
              normalizedEmail: acmeInvitedEmail,
              tokenHash: hashToken("second-pending"),
              status: "PENDING",
              expiresAt,
            },
          }),
        ),
      ).rejects.toThrow(/invitations_accountId_pending_key|unique|duplicate/i);

      // CHECK spójności statusu i acceptedAt
      await expect(
        withOrganization(db, acme.id, (tx) =>
          tx.invitation.update({ where: { id: acmeInvId }, data: { status: "ACCEPTED", acceptedAt: null } }),
        ),
      ).rejects.toThrow(/invitations_status_accepted_consistency|check constraint|violates/i);

      // Po cofnięciu pierwszego zaproszenia można utworzyć nowe PENDING dla tego samego konta
      await withOrganization(db, acme.id, async (tx) => {
        await tx.invitation.update({ where: { id: acmeInvId }, data: { status: "REVOKED" } });
        await tx.invitation.create({
          data: {
            id: acmeInv2Id,
            organizationId: acme.id,
            accountId: acmeInvitedAccId,
            email: acmeInvitedEmail,
            normalizedEmail: acmeInvitedEmail,
            tokenHash: acmeToken2Hash,
            status: "PENDING",
            expiresAt,
          },
        });
      });

      // Funkcja SECURITY DEFINER zwraca wyłącznie (organizationId, invitationId) i null dla nieznanych skrótów
      const found = await invitationByTokenHash(db, globexTokenHash);
      expect(found).toEqual({ organizationId: globex.id, invitationId: globexInvId });
      expect(Object.keys(found!).sort()).toEqual(["invitationId", "organizationId"]);
      expect(await invitationByTokenHash(db, hashToken("nieznany-token"))).toBeNull();
    } finally {
      await withOrganization(db, acme.id, async (tx) => {
        await tx.account.deleteMany({ where: { id: acmeInvitedAccId } });
        await tx.employee.deleteMany({ where: { id: acmeInvitedEmpId } });
      });
      await withOrganization(db, globex.id, async (tx) => {
        await tx.account.deleteMany({ where: { id: globexInvitedAccId } });
        await tx.employee.deleteMany({ where: { id: globexInvitedEmpId } });
      });
      await db.authUser.deleteMany({ where: { id: { in: [acmeInvitedAccId, globexInvitedAccId] } } });
    }
  });
});

describe("klucze powtórzeń Idempotency-Key (RLS i sprzątanie wygasłych)", () => {
  it("izoluje klucze między firmami, egzekwuje CHECKi, blokuje DELETE dla core_app i usuwa wygasłe wiersze porcjami", async () => {
    const acmeActiveId = uuidv7();
    const acmeExpiredId = uuidv7();
    const acmeOtherPrincipalId = uuidv7();
    const globexActiveId = uuidv7();
    const globexExpiredId = uuidv7();
    const sharedKey = `rls-idem-${uuidv7()}`;
    const expiredKey = `rls-expired-${uuidv7()}`;
    const acmePrincipal = `account:${acme.accountId}`;
    const globexPrincipal = `account:${globex.accountId}`;
    const validHash = hashToken("POST\n/core/v1/employees\n{}");
    const futureExpiry = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const pastExpiry = new Date(Date.now() - 60 * 1000);

    // Czyścimy ewentualne wygasłe klucze z innych testów, żeby asercje dla p_limit=1 były deterministyczne
    await cleanupExpiredIdempotencyKeys(db, 10000);

    try {
      await withOrganization(db, acme.id, async (tx) => {
        await tx.idempotencyKey.create({
          data: {
            id: acmeActiveId,
            organizationId: acme.id,
            principal: acmePrincipal,
            key: sharedKey,
            method: "POST",
            path: "/core/v1/employees",
            requestHash: validHash,
            responseStatus: 201,
            responseBody: { data: { id: acmeActiveId }, meta: { requestId: "req_1" }, error: null },
            expiresAt: futureExpiry,
          },
        });
        await tx.idempotencyKey.create({
          data: {
            id: acmeExpiredId,
            organizationId: acme.id,
            principal: acmePrincipal,
            key: expiredKey,
            method: "POST",
            path: "/core/v1/employees",
            requestHash: validHash,
            responseStatus: 201,
            responseBody: { data: { id: acmeExpiredId }, meta: { requestId: "req_2" }, error: null },
            expiresAt: pastExpiry,
          },
        });
        // Inny principal w tej samej firmie może użyć tego samego klucza (np. klient maszynowy OAuth)
        await tx.idempotencyKey.create({
          data: {
            id: acmeOtherPrincipalId,
            organizationId: acme.id,
            principal: "client:timotime-web",
            key: sharedKey,
            method: "POST",
            path: "/core/v1/employees",
            requestHash: validHash,
            responseStatus: 201,
            responseBody: { data: { id: acmeOtherPrincipalId }, meta: { requestId: "req_3" }, error: null },
            expiresAt: futureExpiry,
          },
        });
      });

      await withOrganization(db, globex.id, async (tx) => {
        await tx.idempotencyKey.create({
          data: {
            id: globexActiveId,
            organizationId: globex.id,
            principal: globexPrincipal,
            key: sharedKey,
            method: "POST",
            path: "/core/v1/employees",
            requestHash: validHash,
            responseStatus: 201,
            responseBody: { data: { id: globexActiveId }, meta: { requestId: "req_4" }, error: null },
            expiresAt: futureExpiry,
          },
        });
        await tx.idempotencyKey.create({
          data: {
            id: globexExpiredId,
            organizationId: globex.id,
            principal: globexPrincipal,
            key: expiredKey,
            method: "POST",
            path: "/core/v1/employees",
            requestHash: validHash,
            responseStatus: 201,
            responseBody: { data: { id: globexExpiredId }, meta: { requestId: "req_5" }, error: null },
            expiresAt: pastExpiry,
          },
        });
      });

      // Firma A widzi wyłącznie swoje klucze, nie widzi kluczy firmy B; bez kontekstu firmy wynik jest pusty
      const acmeVisible = await withOrganization(db, acme.id, (tx) => tx.idempotencyKey.findMany());
      expect(acmeVisible.map((row) => row.id).sort()).toEqual(
        [acmeActiveId, acmeExpiredId, acmeOtherPrincipalId].sort(),
      );
      expect(acmeVisible.every((row) => row.organizationId === acme.id)).toBe(true);
      expect(await db.idempotencyKey.findMany()).toEqual([]);

      // Firma A nie może zapisać klucza w firmie B ani zmodyfikować klucza firmy B
      await expect(
        withOrganization(db, acme.id, (tx) =>
          tx.idempotencyKey.create({
            data: {
              id: uuidv7(),
              organizationId: globex.id,
              principal: globexPrincipal,
              key: `cross-${uuidv7()}`,
              method: "POST",
              path: "/core/v1/employees",
              requestHash: validHash,
              responseStatus: 201,
              responseBody: {},
              expiresAt: futureExpiry,
            },
          }),
        ),
      ).rejects.toThrow(/row-level security|violates/i);

      const crossUpdate = await withOrganization(db, acme.id, (tx) =>
        tx.idempotencyKey.updateMany({ where: { id: globexActiveId }, data: { responseStatus: 200 } }),
      );
      expect(crossUpdate.count).toBe(0);

      // core_app nie może usuwać wierszy bezpośrednio (sprząta wyłącznie funkcja SECURITY DEFINER)
      await expect(
        withOrganization(db, acme.id, (tx) => tx.idempotencyKey.delete({ where: { id: acmeActiveId } })),
      ).rejects.toThrow(/permission denied/i);

      // Unikalność (organizationId, principal, key)
      await expect(
        withOrganization(db, acme.id, (tx) =>
          tx.idempotencyKey.create({
            data: {
              id: uuidv7(),
              organizationId: acme.id,
              principal: acmePrincipal,
              key: sharedKey,
              method: "POST",
              path: "/core/v1/employees",
              requestHash: validHash,
              responseStatus: 201,
              responseBody: {},
              expiresAt: futureExpiry,
            },
          }),
        ),
      ).rejects.toThrow(/idempotency_keys_organizationId_principal_key_key|unique|duplicate/i);

      // CHECKi: principal (wymaga prefiksu account: lub client:), requestHash (64 znaki hex), status 2xx i format klucza
      for (const badPrincipal of [acme.accountId, "account:", "client:", "user:123", ""]) {
        await expect(
          withOrganization(db, acme.id, (tx) =>
            tx.idempotencyKey.create({
              data: {
                id: uuidv7(),
                organizationId: acme.id,
                principal: badPrincipal,
                key: `bad-principal-${uuidv7()}`,
                method: "POST",
                path: "/core/v1/employees",
                requestHash: validHash,
                responseStatus: 201,
                responseBody: {},
                expiresAt: futureExpiry,
              },
            }),
          ),
        ).rejects.toThrow(/idempotency_keys_principal_format|check constraint|violates/i);
      }

      for (const badHash of ["not-a-sha256", validHash.toUpperCase(), validHash.slice(0, 63)]) {
        await expect(
          withOrganization(db, acme.id, (tx) =>
            tx.idempotencyKey.create({
              data: {
                id: uuidv7(),
                organizationId: acme.id,
                principal: acmePrincipal,
                key: `bad-hash-${uuidv7()}`,
                method: "POST",
                path: "/core/v1/employees",
                requestHash: badHash,
                responseStatus: 201,
                responseBody: {},
                expiresAt: futureExpiry,
              },
            }),
          ),
        ).rejects.toThrow(/idempotency_keys_request_hash_format|check constraint|violates/i);
      }

      await expect(
        withOrganization(db, acme.id, (tx) =>
          tx.idempotencyKey.create({
            data: {
              id: uuidv7(),
              organizationId: acme.id,
              principal: acmePrincipal,
              key: `bad-status-${uuidv7()}`,
              method: "POST",
              path: "/core/v1/employees",
              requestHash: validHash,
              responseStatus: 409,
              responseBody: {},
              expiresAt: futureExpiry,
            },
          }),
        ),
      ).rejects.toThrow(/idempotency_keys_response_status_2xx|check constraint|violates/i);

      await expect(
        withOrganization(db, acme.id, (tx) =>
          tx.idempotencyKey.create({
            data: {
              id: uuidv7(),
              organizationId: acme.id,
              principal: acmePrincipal,
              key: "niedrukowalny\nklucz",
              method: "POST",
              path: "/core/v1/employees",
              requestHash: validHash,
              responseStatus: 201,
              responseBody: {},
              expiresAt: futureExpiry,
            },
          }),
        ),
      ).rejects.toThrow(/idempotency_keys_key_format|check constraint|violates/i);

      // Walidacja zakresu p_limit (0 i 10001 zgłaszają błąd)
      await expect(cleanupExpiredIdempotencyKeys(db, 0)).rejects.toThrow(/p_limit/i);
      await expect(cleanupExpiredIdempotencyKeys(db, 10001)).rejects.toThrow(/p_limit/i);

      // p_limit = 1 usuwa dokładnie jeden wygasły wiersz na wywołanie i nie rusza ważnych
      expect(await cleanupExpiredIdempotencyKeys(db, 1)).toBe(1);
      expect(await cleanupExpiredIdempotencyKeys(db, 1)).toBe(1);
      expect(await cleanupExpiredIdempotencyKeys(db, 1)).toBe(0);

      const acmeRemaining = await withOrganization(db, acme.id, (tx) => tx.idempotencyKey.findMany());
      expect(acmeRemaining.map((row) => row.id).sort()).toEqual([acmeActiveId, acmeOtherPrincipalId].sort());

      const globexRemaining = await withOrganization(db, globex.id, (tx) => tx.idempotencyKey.findMany());
      expect(globexRemaining.map((row) => row.id)).toEqual([globexActiveId]);
    } finally {
      await withOrganization(ownerDb, acme.id, (tx) =>
        tx.idempotencyKey.deleteMany({ where: { id: { in: [acmeActiveId, acmeExpiredId, acmeOtherPrincipalId] } } }),
      );
      await withOrganization(ownerDb, globex.id, (tx) =>
        tx.idempotencyKey.deleteMany({ where: { id: { in: [globexActiveId, globexExpiredId] } } }),
      );
    }
  });

  it("usunięcie firmy kaskadowo usuwa jej klucze Idempotency-Key", async () => {
    const temp = await createCompany("TempIdem");
    const keyId = uuidv7();
    await withOrganization(db, temp.id, (tx) =>
      tx.idempotencyKey.create({
        data: {
          id: keyId,
          organizationId: temp.id,
          principal: `account:${temp.accountId}`,
          key: `cascade-${uuidv7()}`,
          method: "POST",
          path: "/core/v1/employees",
          requestHash: hashToken("POST\n/core/v1/employees\n{}"),
          responseStatus: 201,
          responseBody: {},
          expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
        },
      }),
    );

    expect(await withOrganization(ownerDb, temp.id, (tx) => tx.idempotencyKey.count({ where: { id: keyId } }))).toBe(1);

    await withOrganization(db, temp.id, (tx) => tx.organization.delete({ where: { id: temp.id } }));
    await db.authUser.delete({ where: { id: temp.accountId } });

    expect(await withOrganization(ownerDb, temp.id, (tx) => tx.idempotencyKey.count({ where: { id: keyId } }))).toBe(0);
  });
});

describe("domeny firm (indeksy „wygrywa weryfikacja”, jedna domena główna, RLS i zwalnianie roszczeń)", () => {
  it("egzekwuje SELECT/UPDATE/DELETE RLS, unikalność per firma i co najwyżej jedną domenę główną", async () => {
    const acmeSecondId = uuidv7();
    const acmeThirdId = uuidv7();
    const acmeSecondDomain = `sec-${acmeSecondId.slice(-8)}.acme.test`;
    const acmeThirdDomain = `third-${acmeThirdId.slice(-8)}.acme.test`;

    const globexPrimary = await withOrganization(db, globex.id, (tx) =>
      tx.organizationDomain.findFirstOrThrow({ where: { isPrimary: true } }),
    );

    try {
      // SELECT RLS: bez kontekstu firmy brak wierszy; firma Acme widzi tylko własne domeny, nigdy Globex
      expect(await db.organizationDomain.findMany()).toEqual([]);
      const acmeDomains = await withOrganization(db, acme.id, (tx) => tx.organizationDomain.findMany());
      expect(acmeDomains.length).toBeGreaterThanOrEqual(1);
      expect(acmeDomains.every((d) => d.organizationId === acme.id)).toBe(true);
      expect(acmeDomains.map((d) => d.id)).not.toContain(globexPrimary.id);
      expect(
        await withOrganization(db, acme.id, (tx) =>
          tx.organizationDomain.findUnique({ where: { id: globexPrimary.id } }),
        ),
      ).toBeNull();

      // Próba dodania drugiej domeny głównej w tej samej firmie -> naruszenie częściowego indeksu unikalnego
      await expect(
        withOrganization(db, acme.id, (tx) =>
          tx.organizationDomain.create({
            data: {
              id: uuidv7(),
              organizationId: acme.id,
              domain: `dup-primary-${uuidv7().slice(-8)}.acme.test`,
              verificationMethod: "DNS_TXT",
              isPrimary: true,
            },
          }),
        ),
      ).rejects.toThrow(/organization_domains_organizationId_primary_key|unique|duplicate/i);

      // Wiele domen niegłównych (isPrimary = false) w tej samej firmie działa bez konfliktu
      await withOrganization(db, acme.id, async (tx) => {
        await tx.organizationDomain.create({
          data: {
            id: acmeSecondId,
            organizationId: acme.id,
            domain: acmeSecondDomain,
            status: "VERIFIED",
            verificationMethod: "DNS_TXT",
            verifiedAt: new Date(),
            isPrimary: false,
          },
        });
        await tx.organizationDomain.create({
          data: {
            id: acmeThirdId,
            organizationId: acme.id,
            domain: acmeThirdDomain,
            status: "PENDING",
            verificationMethod: "DNS_TXT",
            isPrimary: false,
          },
        });
      });

      // Duplikat tej samej domeny (bez względu na wielkość liter) w obrębie jednej firmy -> odrzucony
      await expect(
        withOrganization(db, acme.id, (tx) =>
          tx.organizationDomain.create({
            data: {
              id: uuidv7(),
              organizationId: acme.id,
              domain: acmeThirdDomain.toUpperCase(),
              status: "PENDING",
              verificationMethod: "DNS_TXT",
              isPrimary: false,
            },
          }),
        ),
      ).rejects.toThrow(/organization_domains_organizationId_domain_key|unique|duplicate/i);

      // Próba ustawienia isPrimary = true bez wcześniejszego zdjęcia flagi z obecnej głównej -> błąd unikalności
      await expect(
        withOrganization(db, acme.id, (tx) =>
          tx.organizationDomain.update({
            where: { id: acmeSecondId },
            data: { isPrimary: true },
          }),
        ),
      ).rejects.toThrow(/organization_domains_organizationId_primary_key|unique|duplicate/i);

      // RLS: firma Acme nie może zmienić ani usunąć domeny firmy Globex (0 wierszy), ani dopisać domeny dla Globex
      const crossUpdate = await withOrganization(db, acme.id, (tx) =>
        tx.organizationDomain.updateMany({ where: { id: globexPrimary.id }, data: { status: "REVOKED" } }),
      );
      expect(crossUpdate.count).toBe(0);

      const crossDelete = await withOrganization(db, acme.id, (tx) =>
        tx.organizationDomain.deleteMany({ where: { id: globexPrimary.id } }),
      );
      expect(crossDelete.count).toBe(0);

      await expect(
        withOrganization(db, acme.id, (tx) =>
          tx.organizationDomain.create({
            data: {
              id: uuidv7(),
              organizationId: globex.id,
              domain: `cross-${uuidv7().slice(-8)}.globex.test`,
              verificationMethod: "DNS_TXT",
              isPrimary: false,
            },
          }),
        ),
      ).rejects.toThrow(/row-level security|violates/i);

      // Domena Globex pozostaje nienaruszona
      const stillGlobex = await withOrganization(db, globex.id, (tx) =>
        tx.organizationDomain.findUniqueOrThrow({ where: { id: globexPrimary.id } }),
      );
      expect(stillGlobex.status).toBe(globexPrimary.status);
    } finally {
      await withOrganization(db, acme.id, (tx) =>
        tx.organizationDomain.deleteMany({ where: { id: { in: [acmeSecondId, acmeThirdId] } } }),
      );
    }
  });

  it("wspiera zasadę „wygrywa weryfikacja”, globalną unikalność wyłącznie VERIFIED oraz bezpieczne releaseCompetingDomainClaims", async () => {
    const sharedDomain = `shared-${uuidv7().slice(-8)}.claim.test`;
    const acmeClaimId = uuidv7();
    const globexClaimId = uuidv7();
    const pendingOrgId = uuidv7();
    const pendingPrimaryId = uuidv7();
    const pendingEmpId = uuidv7();
    const pendingAccId = uuidv7();
    const pendingEmail = `signup@${sharedDomain}`;

    await db.authUser.create({
      data: { id: pendingAccId, name: "Anna Signup", email: pendingEmail, emailVerified: true },
    });

    try {
      // Trzy firmy równocześnie zgłaszają niezweryfikowane roszczenie do tej samej domeny:
      // Acme (niegłówna PENDING), Globex (niegłówna FAILED) oraz PendingSignup (główna PENDING — rejestracja w toku)
      await withOrganization(db, acme.id, (tx) =>
        tx.organizationDomain.create({
          data: {
            id: acmeClaimId,
            organizationId: acme.id,
            domain: sharedDomain,
            status: "PENDING",
            verificationMethod: "DNS_TXT",
            isPrimary: false,
          },
        }),
      );
      await withOrganization(db, globex.id, (tx) =>
        tx.organizationDomain.create({
          data: {
            id: globexClaimId,
            organizationId: globex.id,
            domain: sharedDomain.toUpperCase(),
            status: "FAILED",
            verificationMethod: "DNS_TXT",
            isPrimary: false,
          },
        }),
      );
      await withOrganization(db, pendingOrgId, async (tx) => {
        await tx.organization.create({
          data: { id: pendingOrgId, name: "PendingSignup", createdVia: "SELF_SIGNUP", status: "PENDING_VERIFICATION" },
        });
        await tx.organizationDomain.create({
          data: {
            id: pendingPrimaryId,
            organizationId: pendingOrgId,
            domain: sharedDomain,
            status: "PENDING",
            verificationMethod: "DNS_TXT",
            isPrimary: true,
          },
        });
        await tx.employee.create({
          data: { id: pendingEmpId, organizationId: pendingOrgId, firstName: "Anna", lastName: "Signup" },
        });
        await tx.account.create({
          data: {
            id: pendingAccId,
            organizationId: pendingOrgId,
            employeeId: pendingEmpId,
            email: pendingEmail,
            normalizedEmail: pendingEmail,
            status: "ACTIVE",
          },
        });
        await tx.organization.update({ where: { id: pendingOrgId }, data: { ownerAccountId: pendingAccId } });
      });

      // Dopóki nikt nie zweryfikował domeny, domain_owner zwraca null
      expect(await domainOwner(db, sharedDomain.toUpperCase())).toBeNull();

      // releaseCompetingDomainClaims wymaga kontekstu firmy oraz posiadania zweryfikowanego wiersza
      await expect(releaseCompetingDomainClaims(db, sharedDomain)).rejects.toThrow(/Brak kontekstu firmy/i);
      await expect(
        withOrganization(db, acme.id, (tx) => releaseCompetingDomainClaims(tx, sharedDomain)),
      ).rejects.toThrow(/nie ma zweryfikowanej domeny/i);

      // Acme weryfikuje domenę -> domain_owner zwraca Acme (VERIFIED)
      await withOrganization(db, acme.id, (tx) =>
        tx.organizationDomain.update({
          where: { id: acmeClaimId },
          data: { status: "VERIFIED", verifiedAt: new Date() },
        }),
      );
      expect(await domainOwner(db, sharedDomain.toUpperCase())).toEqual({
        organizationId: acme.id,
        status: "VERIFIED",
      });

      // Częściowy indeks unikalny blokuje ustawienie VERIFIED dla innej firmy na tej samej domenie
      await expect(
        withOrganization(db, globex.id, (tx) =>
          tx.organizationDomain.update({
            where: { id: globexClaimId },
            data: { status: "VERIFIED", verifiedAt: new Date() },
          }),
        ),
      ).rejects.toThrow(/organization_domains_domain_verified_key|unique|duplicate/i);

      // releaseCompetingDomainClaims usuwa wyłącznie niegłówne, niezweryfikowane roszczenia innych firm (Globex),
      // ale zostawia główną niezweryfikowaną domenę rejestracji w toku (PendingSignup) oraz wiersz Acme
      const removedCount = await withOrganization(db, acme.id, (tx) =>
        releaseCompetingDomainClaims(tx, sharedDomain.toUpperCase()),
      );
      expect(removedCount).toBe(1);

      expect(
        await withOrganization(db, globex.id, (tx) =>
          tx.organizationDomain.findUnique({ where: { id: globexClaimId } }),
        ),
      ).toBeNull();

      const preservedPendingPrimary = await withOrganization(db, pendingOrgId, (tx) =>
        tx.organizationDomain.findUnique({ where: { id: pendingPrimaryId } }),
      );
      expect(preservedPendingPrimary?.status).toBe("PENDING");
      expect(preservedPendingPrimary?.isPrimary).toBe(true);

      // Próba późniejszej weryfikacji przez PendingSignup również zostaje zablokowana indeksem VERIFIED
      await expect(
        withOrganization(db, pendingOrgId, (tx) =>
          tx.organizationDomain.update({
            where: { id: pendingPrimaryId },
            data: { status: "VERIFIED", verifiedAt: new Date() },
          }),
        ),
      ).rejects.toThrow(/organization_domains_domain_verified_key|unique|duplicate/i);
    } finally {
      await withOrganization(db, acme.id, (tx) => tx.organizationDomain.deleteMany({ where: { id: acmeClaimId } }));
      await withOrganization(db, globex.id, (tx) => tx.organizationDomain.deleteMany({ where: { id: globexClaimId } }));
      await withOrganization(db, pendingOrgId, (tx) => tx.organization.deleteMany({ where: { id: pendingOrgId } }));
      await db.authUser.deleteMany({ where: { id: pendingAccId } });
    }
  });
});

describe("kolejka poczty mail_outbox (RLS, klucze złożone, CHECKi i funkcje SECURITY DEFINER)", () => {
  it("izoluje zadania firm przez RLS, wymusza złożony FK do invitations, blokuje DELETE i obsługuje claim/cleanup", async () => {
    const acmeEmpId = uuidv7();
    const acmeAccId = uuidv7();
    const acmeInvId = uuidv7();
    const acmeEmail = `outbox-acme-${acmeAccId.slice(-6)}@${acme.domain}`;
    const globexEmpId = uuidv7();
    const globexAccId = uuidv7();
    const globexInvId = uuidv7();
    const globexEmail = `outbox-globex-${globexAccId.slice(-6)}@${globex.domain}`;
    const acmeJobId = uuidv7();
    const globexJobId = uuidv7();
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

    await db.authUser.create({ data: { id: acmeAccId, name: "Jan Acme", email: acmeEmail, emailVerified: false } });
    await db.authUser.create({
      data: { id: globexAccId, name: "Jan Globex", email: globexEmail, emailVerified: false },
    });

    try {
      await withOrganization(db, acme.id, async (tx) => {
        await tx.employee.create({
          data: { id: acmeEmpId, organizationId: acme.id, firstName: "Jan", lastName: "Acme" },
        });
        await tx.account.create({
          data: {
            id: acmeAccId,
            organizationId: acme.id,
            employeeId: acmeEmpId,
            email: acmeEmail,
            normalizedEmail: acmeEmail,
            status: "INVITED",
          },
        });
        await tx.invitation.create({
          data: {
            id: acmeInvId,
            organizationId: acme.id,
            accountId: acmeAccId,
            email: acmeEmail,
            normalizedEmail: acmeEmail,
            tokenHash: hashToken(`rls-mail-acme-${acmeInvId}`),
            status: "PENDING",
            expiresAt,
          },
        });
        await tx.mailOutbox.create({
          data: {
            id: acmeJobId,
            organizationId: acme.id,
            kind: "INVITATION",
            invitationId: acmeInvId,
            status: "PENDING",
          },
        });
      });

      await withOrganization(db, globex.id, async (tx) => {
        await tx.employee.create({
          data: { id: globexEmpId, organizationId: globex.id, firstName: "Jan", lastName: "Globex" },
        });
        await tx.account.create({
          data: {
            id: globexAccId,
            organizationId: globex.id,
            employeeId: globexEmpId,
            email: globexEmail,
            normalizedEmail: globexEmail,
            status: "INVITED",
          },
        });
        await tx.invitation.create({
          data: {
            id: globexInvId,
            organizationId: globex.id,
            accountId: globexAccId,
            email: globexEmail,
            normalizedEmail: globexEmail,
            tokenHash: hashToken(`rls-mail-globex-${globexInvId}`),
            status: "PENDING",
            expiresAt,
          },
        });
        await tx.mailOutbox.create({
          data: {
            id: globexJobId,
            organizationId: globex.id,
            kind: "INVITATION",
            invitationId: globexInvId,
            status: "PENDING",
          },
        });
      });

      // Izolacja RLS i brak widoczności bez kontekstu firmy
      const acmeVisible = await withOrganization(db, acme.id, (tx) => tx.mailOutbox.findMany());
      expect(acmeVisible.map((row) => row.id)).toEqual([acmeJobId]);
      expect(await db.mailOutbox.findMany()).toEqual([]);

      // Złożony klucz obcy odrzuca zaproszenie z innej firmy
      await expect(
        withOrganization(db, acme.id, (tx) =>
          tx.mailOutbox.create({
            data: {
              id: uuidv7(),
              organizationId: acme.id,
              kind: "INVITATION",
              invitationId: globexInvId,
              status: "PENDING",
            },
          }),
        ),
      ).rejects.toThrow(/mail_outbox_organizationId_invitationId_fkey|foreign key|violates/i);

      // CHECKi spójności i ograniczenie długości lastError
      await expect(
        withOrganization(db, acme.id, (tx) =>
          tx.mailOutbox.update({ where: { id: acmeJobId }, data: { status: "SENT", sentAt: null } }),
        ),
      ).rejects.toThrow(/mail_outbox_status_sent_consistency|check constraint|violates/i);

      await expect(
        withOrganization(db, acme.id, (tx) =>
          tx.mailOutbox.update({ where: { id: acmeJobId }, data: { lastError: "x".repeat(501) } }),
        ),
      ).rejects.toThrow(/mail_outbox_last_error_length|check constraint|violates/i);

      // core_app nie może bezpośrednio usuwać wierszy
      await expect(
        withOrganization(db, acme.id, (tx) => tx.mailOutbox.delete({ where: { id: acmeJobId } })),
      ).rejects.toThrow(/permission denied/i);

      // PUBLIC nie ma EXECUTE na funkcjach SECURITY DEFINER, a core_app ma
      const [privs] = await db.$queryRaw<
        { claim_public: boolean; cleanup_public: boolean; claim_app: boolean; cleanup_app: boolean }[]
      >`
        SELECT
          has_function_privilege('public', 'public.mail_outbox_claim(integer, integer)', 'EXECUTE') AS claim_public,
          has_function_privilege('public', 'public.mail_outbox_cleanup(integer)', 'EXECUTE') AS cleanup_public,
          has_function_privilege('core_app', 'public.mail_outbox_claim(integer, integer)', 'EXECUTE') AS claim_app,
          has_function_privilege('core_app', 'public.mail_outbox_cleanup(integer)', 'EXECUTE') AS cleanup_app`;
      expect(privs).toEqual({
        claim_public: false,
        cleanup_public: false,
        claim_app: true,
        cleanup_app: true,
      });

      // Walidacja zakresów p_limit i p_lease_ms w funkcjach SECURITY DEFINER
      await expect(claimMailOutboxJobs(db, { limit: 0, leaseMs: 60_000 })).rejects.toThrow(/p_limit/i);
      await expect(claimMailOutboxJobs(db, { limit: 1001, leaseMs: 60_000 })).rejects.toThrow(/p_limit/i);
      await expect(claimMailOutboxJobs(db, { limit: 10, leaseMs: 0 })).rejects.toThrow(/p_lease_ms/i);
      await expect(claimMailOutboxJobs(db, { limit: 10, leaseMs: 3_600_001 })).rejects.toThrow(/p_lease_ms/i);
      await expect(cleanupMailOutbox(db, 0)).rejects.toThrow(/p_limit/i);
      await expect(cleanupMailOutbox(db, 10001)).rejects.toThrow(/p_limit/i);

      // Funkcja SECURITY DEFINER mail_outbox_claim rezerwuje gotowe zadania ponad granicą firm według now() bazy
      const claimed = await claimMailOutboxJobs(db, { limit: 10, leaseMs: 90_000 });
      expect(claimed.map((row) => row.id).sort()).toEqual([acmeJobId, globexJobId].sort());
      expect(
        claimed.every(
          (row) =>
            row.attempts === 1 && row.kind === "INVITATION" && row.invitationId !== null && row.notificationId === null,
        ),
      ).toBe(true);

      // Oznaczamy jedno zadanie jako SENT sprzed 31 dni (przez zegar bazy) i sprzątamy przez mail_outbox_cleanup
      await withOrganization(
        ownerDb,
        acme.id,
        (tx) =>
          tx.$executeRaw`
          UPDATE "public"."mail_outbox"
          SET "status" = 'SENT',
              "sentAt" = now() - interval '31 days',
              "lockedUntil" = NULL,
              "createdAt" = now() - interval '31 days',
              "updatedAt" = now() - interval '31 days'
          WHERE "id" = ${acmeJobId}::uuid`,
      );
      expect(await cleanupMailOutbox(db, 100)).toBeGreaterThanOrEqual(1);
      expect(
        await withOrganization(db, acme.id, (tx) => tx.mailOutbox.findUnique({ where: { id: acmeJobId } })),
      ).toBeNull();
      expect(
        await withOrganization(db, globex.id, (tx) => tx.mailOutbox.findUnique({ where: { id: globexJobId } })),
      ).not.toBeNull();
    } finally {
      await withOrganization(db, acme.id, async (tx) => {
        await tx.account.deleteMany({ where: { id: acmeAccId } });
        await tx.employee.deleteMany({ where: { id: acmeEmpId } });
      });
      await withOrganization(db, globex.id, async (tx) => {
        await tx.account.deleteMany({ where: { id: globexAccId } });
        await tx.employee.deleteMany({ where: { id: globexEmpId } });
      });
      await db.authUser.deleteMany({ where: { id: { in: [acmeAccId, globexAccId] } } });
    }
  });
});

describe("powiadomienia, preferencje i mail_outbox NOTIFICATION (MonoriseCore#86, RLS, FK złożony, CHECKi)", () => {
  it("izoluje notifications i notification_preferences przez RLS, wymusza klucze złożone i CHECKi spójności", async () => {
    const acmeNotifId = uuidv7();
    const globexNotifId = uuidv7();
    const acmeOutboxId = uuidv7();
    const acmePrefId = uuidv7();
    const globexPrefId = uuidv7();

    try {
      await withOrganization(db, acme.id, async (tx) => {
        await tx.notification.create({
          data: {
            id: acmeNotifId,
            organizationId: acme.id,
            product: "timotime",
            category: "timotime.reminders",
            recipientAccountId: acme.accountId,
            title: "Przypomnienie Acme",
            body: "Uzupełnij czas pracy za piątek.",
            actionUrl: "http://timo-time.localhost:3300/app",
            status: "QUEUED",
          },
        });
        await tx.mailOutbox.create({
          data: {
            id: acmeOutboxId,
            organizationId: acme.id,
            kind: "NOTIFICATION",
            notificationId: acmeNotifId,
            status: "PENDING",
          },
        });
        await tx.notificationPreference.create({
          data: {
            id: acmePrefId,
            organizationId: acme.id,
            accountId: acme.accountId,
            category: "timotime.reminders",
            channel: "EMAIL",
            enabled: false,
          },
        });
      });

      await withOrganization(db, globex.id, async (tx) => {
        await tx.notification.create({
          data: {
            id: globexNotifId,
            organizationId: globex.id,
            product: "kivotasks",
            category: "kivotasks.assignments",
            recipientAccountId: globex.accountId,
            title: "Zadanie Globex",
            body: "Przypisano Ci zadanie KT-1.",
            status: "QUEUED",
          },
        });
        await tx.notificationPreference.create({
          data: {
            id: globexPrefId,
            organizationId: globex.id,
            accountId: globex.accountId,
            category: "kivotasks.assignments",
            channel: "EMAIL",
            enabled: false,
          },
        });
      });

      // 1. RLS na notifications: firma widzi wyłącznie własne wiersze, bez kontekstu pusto, brak zapisu/zmiany dla innej firmy
      const acmeNotifications = await withOrganization(db, acme.id, (tx) => tx.notification.findMany());
      expect(acmeNotifications.map((n) => n.id)).toEqual([acmeNotifId]);
      expect(await db.notification.findMany()).toEqual([]);

      const crossNotifUpdate = await withOrganization(db, acme.id, (tx) =>
        tx.notification.updateMany({ where: { id: globexNotifId }, data: { status: "FAILED" } }),
      );
      expect(crossNotifUpdate.count).toBe(0);

      await expect(
        withOrganization(db, acme.id, (tx) =>
          tx.notification.create({
            data: {
              id: uuidv7(),
              organizationId: globex.id,
              product: "timotime",
              category: "timotime.reminders",
              recipientAccountId: globex.accountId,
              title: "Intruz",
              body: "Treść",
              status: "QUEUED",
            },
          }),
        ),
      ).rejects.toThrow(/row-level security|violates/i);

      // core_app nie może usuwać wierszy notifications
      await expect(
        withOrganization(db, acme.id, (tx) => tx.notification.delete({ where: { id: acmeNotifId } })),
      ).rejects.toThrow(/permission denied/i);

      // CHECKi spójności i długości na notifications
      await expect(
        withOrganization(db, acme.id, (tx) =>
          tx.notification.create({
            data: {
              id: uuidv7(),
              organizationId: acme.id,
              product: "timotime",
              category: "timotime.reminders",
              recipientAccountId: acme.accountId,
              title: "x".repeat(201),
              body: "Treść",
              status: "QUEUED",
            },
          }),
        ),
      ).rejects.toThrow(/notifications_title_length|check constraint|violates/i);

      await expect(
        withOrganization(db, acme.id, (tx) =>
          tx.notification.create({
            data: {
              id: uuidv7(),
              organizationId: acme.id,
              product: "timotime",
              category: "timotime.reminders",
              recipientAccountId: acme.accountId,
              title: "Tytuł",
              body: "y".repeat(4001),
              status: "QUEUED",
            },
          }),
        ),
      ).rejects.toThrow(/notifications_body_length|check constraint|violates/i);

      await expect(
        withOrganization(db, acme.id, (tx) =>
          tx.notification.update({ where: { id: acmeNotifId }, data: { status: "SENT", sentAt: null } }),
        ),
      ).rejects.toThrow(/notifications_status_sent_consistency|check constraint|violates/i);

      await expect(
        withOrganization(db, acme.id, (tx) =>
          tx.notification.update({ where: { id: acmeNotifId }, data: { status: "SKIPPED", skipReason: null } }),
        ),
      ).rejects.toThrow(/notifications_status_skip_reason_consistency|check constraint|violates/i);

      // 2. RLS i ograniczenia na notification_preferences
      const acmePrefs = await withOrganization(db, acme.id, (tx) => tx.notificationPreference.findMany());
      expect(acmePrefs.map((p) => p.id)).toEqual([acmePrefId]);
      expect(await db.notificationPreference.findMany()).toEqual([]);

      const crossPrefUpdate = await withOrganization(db, acme.id, (tx) =>
        tx.notificationPreference.updateMany({ where: { id: globexPrefId }, data: { enabled: true } }),
      );
      expect(crossPrefUpdate.count).toBe(0);

      const crossPrefDelete = await withOrganization(db, acme.id, (tx) =>
        tx.notificationPreference.deleteMany({ where: { id: globexPrefId } }),
      );
      expect(crossPrefDelete.count).toBe(0);

      await expect(
        withOrganization(db, acme.id, (tx) =>
          tx.notificationPreference.create({
            data: {
              id: uuidv7(),
              organizationId: globex.id,
              accountId: globex.accountId,
              category: "timotime.reminders",
              channel: "EMAIL",
              enabled: false,
            },
          }),
        ),
      ).rejects.toThrow(/row-level security|violates/i);

      // Złożony klucz obcy odrzuca konto z innej firmy
      await expect(
        withOrganization(db, acme.id, (tx) =>
          tx.notificationPreference.create({
            data: {
              id: uuidv7(),
              organizationId: acme.id,
              accountId: globex.accountId,
              category: "timotime.reminders",
              channel: "EMAIL",
              enabled: false,
            },
          }),
        ),
      ).rejects.toThrow(/notification_preferences_organizationId_accountId_fkey|foreign key|violates/i);

      // Unikalność (organizationId, accountId, category, channel), ale inny kanał (PUSH) jest dopuszczalny
      await expect(
        withOrganization(db, acme.id, (tx) =>
          tx.notificationPreference.create({
            data: {
              id: uuidv7(),
              organizationId: acme.id,
              accountId: acme.accountId,
              category: "timotime.reminders",
              channel: "EMAIL",
              enabled: true,
            },
          }),
        ),
      ).rejects.toThrow(/notification_preferences_org_account_category_channel_key|unique|duplicate/i);

      const pushPrefId = uuidv7();
      await withOrganization(db, acme.id, (tx) =>
        tx.notificationPreference.create({
          data: {
            id: pushPrefId,
            organizationId: acme.id,
            accountId: acme.accountId,
            category: "timotime.reminders",
            channel: "PUSH",
            enabled: false,
          },
        }),
      );
      await withOrganization(db, acme.id, (tx) => tx.notificationPreference.delete({ where: { id: pushPrefId } }));

      // 3. Złożony FK mail_outbox(organizationId, notificationId) -> notifications(organizationId, id) odrzuca inną firmę
      await expect(
        withOrganization(db, acme.id, (tx) =>
          tx.mailOutbox.create({
            data: {
              id: uuidv7(),
              organizationId: acme.id,
              kind: "NOTIFICATION",
              notificationId: globexNotifId,
              status: "PENDING",
            },
          }),
        ),
      ).rejects.toThrow(/mail_outbox_organizationId_notificationId_fkey|foreign key|violates/i);

      // 4. CHECK mail_outbox_kind_reference_consistency pilnuje dokładnie jednej referencji zgodnej z kind
      await expect(
        withOrganization(db, acme.id, (tx) =>
          tx.mailOutbox.create({
            data: {
              id: uuidv7(),
              organizationId: acme.id,
              kind: "NOTIFICATION",
              invitationId: null,
              notificationId: null,
              status: "PENDING",
            },
          }),
        ),
      ).rejects.toThrow(/mail_outbox_kind_reference_consistency|check constraint|violates/i);

      await expect(
        withOrganization(db, acme.id, (tx) =>
          tx.mailOutbox.create({
            data: {
              id: uuidv7(),
              organizationId: acme.id,
              kind: "INVITATION",
              invitationId: null,
              notificationId: acmeNotifId,
              status: "PENDING",
            },
          }),
        ),
      ).rejects.toThrow(/mail_outbox_kind_reference_consistency|check constraint|violates/i);

      // 5. Funkcja mail_outbox_claim zwraca notificationId dla zadań NOTIFICATION i zachowuje uprawnienia core_app
      const claimed = await claimMailOutboxJobs(db, { limit: 10, leaseMs: 90_000 });
      const claimedNotif = claimed.find((row) => row.id === acmeOutboxId);
      expect(claimedNotif).toEqual({
        id: acmeOutboxId,
        organizationId: acme.id,
        kind: "NOTIFICATION",
        invitationId: null,
        notificationId: acmeNotifId,
        attempts: 1,
      });
    } finally {
      await withOrganization(ownerDb, acme.id, async (tx) => {
        await tx.mailOutbox.deleteMany({ where: { id: acmeOutboxId } });
        await tx.notification.deleteMany({ where: { id: acmeNotifId } });
        await tx.notificationPreference.deleteMany({ where: { id: acmePrefId } });
      });
      await withOrganization(ownerDb, globex.id, async (tx) => {
        await tx.notification.deleteMany({ where: { id: globexNotifId } });
        await tx.notificationPreference.deleteMany({ where: { id: globexPrefId } });
      });
    }
  });

  it("wymusza CHECK na Employee.workSchedule, Organization.defaultWorkSchedule i Organization.timeZone oraz ustawia wartości domyślne pod RLS", async () => {
    const org = await withOrganization(db, acme.id, (tx) =>
      tx.organization.findUniqueOrThrow({
        where: { id: acme.id },
        select: { timeZone: true, defaultWorkSchedule: true },
      }),
    );
    expect(org.timeZone).toBe("Europe/Warsaw");
    expect(org.defaultWorkSchedule).toBeNull();

    const emp = await withOrganization(db, acme.id, (tx) =>
      tx.employee.findUniqueOrThrow({ where: { id: acme.employeeId }, select: { workSchedule: true } }),
    );
    expect(emp.workSchedule).toBeNull();

    // Nieprawidłowa pusta strefa czasowa odrzucona przez CHECK
    await expect(
      withOrganization(
        db,
        acme.id,
        (tx) => tx.$executeRaw`UPDATE "public"."organizations" SET "timeZone" = '   ' WHERE "id" = ${acme.id}::uuid`,
      ),
    ).rejects.toThrow(/organizations_timeZone_non_empty|check constraint|violates/i);

    // Poprawne harmonogramy JSONB przechodzą CHECK na Employee.workSchedule i Organization.defaultWorkSchedule
    const validSchedules = [
      '{"1":480,"2":480,"3":480,"4":480,"5":480}',
      '{"1":240,"2":240,"3":240}',
      '{"1":0,"7":1440}',
      "{}",
    ];
    for (const raw of validSchedules) {
      await withOrganization(
        db,
        acme.id,
        (tx) =>
          tx.$executeRaw`UPDATE "public"."employees" SET "workSchedule" = ${raw}::jsonb WHERE "id" = ${acme.employeeId}::uuid`,
      );
      await withOrganization(
        db,
        acme.id,
        (tx) =>
          tx.$executeRaw`UPDATE "public"."organizations" SET "defaultWorkSchedule" = ${raw}::jsonb WHERE "id" = ${acme.id}::uuid`,
      );
    }

    // SQL NULL czyści harmonogram pracownika i domyślny harmonogram firmy
    await withOrganization(
      db,
      acme.id,
      (tx) =>
        tx.$executeRaw`UPDATE "public"."employees" SET "workSchedule" = NULL WHERE "id" = ${acme.employeeId}::uuid`,
    );
    await withOrganization(
      db,
      acme.id,
      (tx) =>
        tx.$executeRaw`UPDATE "public"."organizations" SET "defaultWorkSchedule" = NULL WHERE "id" = ${acme.id}::uuid`,
    );

    // Niepoprawne wartości JSONB są odrzucane przez CHECK (zły klucz, >1440, <0, ułamek, typ nie-liczbowy, tablica, JSON null)
    const invalidSchedules = [
      '{"0":480}',
      '{"8":480}',
      '{"mon":480}',
      '{"1":1441}',
      '{"1":-1}',
      '{"1":480.5}',
      '{"1":"480"}',
      '{"1":null}',
      '{"1":true}',
      "[480]",
      "null",
      "480",
    ];
    for (const raw of invalidSchedules) {
      await expect(
        withOrganization(
          db,
          acme.id,
          (tx) =>
            tx.$executeRaw`UPDATE "public"."employees" SET "workSchedule" = ${raw}::jsonb WHERE "id" = ${acme.employeeId}::uuid`,
        ),
        `CHECK Employee.workSchedule powinien odrzucić ${raw}`,
      ).rejects.toThrow(/employees_workSchedule_valid|check constraint|violates/i);
      await expect(
        withOrganization(
          db,
          acme.id,
          (tx) =>
            tx.$executeRaw`UPDATE "public"."organizations" SET "defaultWorkSchedule" = ${raw}::jsonb WHERE "id" = ${acme.id}::uuid`,
        ),
        `CHECK Organization.defaultWorkSchedule powinien odrzucić ${raw}`,
      ).rejects.toThrow(/organizations_defaultWorkSchedule_valid|check constraint|violates/i);
    }
  });

  it("zużycie, limit i ostrzeżenia firmy widzi i zapisuje tylko ta firma, a raportu zużycia nie da się usunąć (ADR-0121)", async () => {
    const productId = uuidv7();
    await ownerDb.product.create({ data: { id: productId, key: `pliki${productId.slice(-6)}`, name: "Pliki" } });
    const rows = (organizationId: string) => {
      const base = { id: uuidv7(), organizationId, limitKey: "storage.bytes" };
      return {
        usage: { ...base, productId, used: 5n, measuredAt: new Date() },
        limit: { ...base, value: 10n },
        alert: { ...base, threshold: 80, sentAt: new Date() },
      };
    };
    try {
      const own = rows(acme.id);
      await withOrganization(db, acme.id, async (tx) => {
        await tx.usageRecord.create({ data: own.usage });
        await tx.organizationLimit.create({ data: own.limit });
        await tx.limitAlert.create({ data: own.alert });
      });
      const seen = await withOrganization(db, globex.id, async (tx) => [
        await tx.usageRecord.count(),
        await tx.organizationLimit.count(),
        await tx.limitAlert.count(),
      ]);
      expect(seen).toEqual([0, 0, 0]);
      const outside = await Promise.all([
        db.usageRecord.count({ where: { organizationId: acme.id } }),
        db.organizationLimit.count({ where: { organizationId: acme.id } }),
        db.limitAlert.count({ where: { organizationId: acme.id } }),
      ]);
      expect(outside).toEqual([0, 0, 0]);

      const foreign = rows(globex.id);
      const write = (run: Parameters<typeof withOrganization>[2]) => withOrganization(db, acme.id, run);
      await expect(write((tx) => tx.usageRecord.create({ data: foreign.usage }))).rejects.toThrow(/row-level security/);
      await expect(write((tx) => tx.organizationLimit.create({ data: foreign.limit }))).rejects.toThrow(
        /row-level security/,
      );
      await expect(write((tx) => tx.limitAlert.create({ data: foreign.alert }))).rejects.toThrow(/row-level security/);
      await expect(write((tx) => tx.usageRecord.deleteMany({}))).rejects.toThrow(/permission denied/);
    } finally {
      await withOrganization(ownerDb, acme.id, async (tx) => {
        await tx.usageRecord.deleteMany({});
        await tx.organizationLimit.deleteMany({});
        await tx.limitAlert.deleteMany({});
      });
      await ownerDb.product.delete({ where: { id: productId } });
    }
  });

  it("dane do faktury widzi i zapisuje tylko ta firma, a baza przyjmuje tylko NIP bez separatorów albo VAT UE (ADR-0127)", async () => {
    const profile = (organizationId: string, taxId = "1234563218") => ({
      organizationId,
      legalName: "Acme sp. z o.o.",
      taxId,
      addressLine1: "ul. Długa 1",
      postalCode: "30-001",
      city: "Kraków",
      countryCode: "PL",
      invoiceEmail: "faktury@acme.test",
    });
    const write = (run: Parameters<typeof withOrganization>[2]) => withOrganization(db, acme.id, run);
    try {
      await write((tx) => tx.billingProfile.create({ data: profile(acme.id) }));
      expect(await withOrganization(db, globex.id, (tx) => tx.billingProfile.count())).toBe(0);
      expect(await db.billingProfile.count({ where: { organizationId: acme.id } })).toBe(0);

      await expect(write((tx) => tx.billingProfile.create({ data: profile(globex.id) }))).rejects.toThrow(
        /row-level security/,
      );
      await expect(write((tx) => tx.billingProfile.deleteMany({}))).rejects.toThrow(/permission denied/);
      for (const taxId of ["123-456-32-18", "PL", "de123456789"]) {
        await expect(
          write((tx) => tx.billingProfile.updateMany({ data: { taxId } })),
          taxId,
        ).rejects.toThrow(/billing_profiles_taxId_normalized/);
      }
    } finally {
      await withOrganization(ownerDb, acme.id, (tx) => tx.billingProfile.deleteMany({}));
    }
  });

  it("faktury widzi tylko ich firma, zmienia się w nich tylko data wpłaty, a usunąć je można dopiero po terminie (ADR-0127)", async () => {
    const invoice = (organizationId: string, issueDate = "2026-12-28", extra: Record<string, unknown> = {}) => {
      const id = uuidv7();
      const random = id.replaceAll("-", "").slice(-14).toUpperCase();
      return {
        id,
        organizationId,
        kind: "INVOICE" as const,
        number: "FV 1/2026",
        ksefNumber: `1111111111-${issueDate.replaceAll("-", "")}-${random.slice(0, 12)}-${random.slice(12)}`,
        ksefEnvironment: "PRODUCTION" as const,
        issueDate: new Date(issueDate),
        currency: "PLN",
        netMinor: 1000,
        vatMinor: 230,
        grossMinor: 1230,
        vatLines: [],
        sellerName: "Monorise",
        sellerTaxId: "1111111111",
        buyerName: "Acme",
        buyerTaxId: "1234563218",
        corrects: [] as { number: string; ksefNumber: string | null }[],
        xmlSha256: "a".repeat(64),
        createdByOperatorId: uuidv7(),
        createdByOperatorName: "Ola Operator",
        ...extra,
      };
    };
    // Faktury nie da się usunąć, więc wszystko dzieje się w transakcjach, które wycofujemy
    const rollback = new Error("wycofanie");
    const attempt = async (organizationId: string, run: Parameters<typeof withOrganization>[2]) => {
      await expect(
        withOrganization(db, organizationId, async (tx) => {
          await run(tx);
          throw rollback;
        }),
      ).rejects.toBe(rollback);
    };
    const refused = (run: Parameters<typeof withOrganization>[2], reason: RegExp) =>
      expect(withOrganization(db, acme.id, run)).rejects.toThrow(reason);

    const own = invoice(acme.id);
    const context = (tx: Tx, organizationId: string) =>
      tx.$executeRaw`SELECT set_config('app.organization_id', ${organizationId}, true)`;
    await attempt(acme.id, async (tx) => {
      await tx.invoice.create({ data: own });
      await tx.invoice.update({ where: { id: own.id }, data: { paidDate: new Date("2026-12-29") } });
      await context(tx, globex.id);
      expect(await tx.invoice.count()).toBe(0);
      expect((await tx.invoice.updateMany({ data: { paidDate: null } })).count).toBe(0);
      expect((await tx.invoice.deleteMany({})).count).toBe(0);
      await context(tx, acme.id);
      expect(await tx.invoice.findMany({ select: { id: true } })).toEqual([{ id: own.id }]);
      // Lista operatora ma tylko faktury firm, których już nie ma
      const retained = await listRetainedInvoiceRefs(tx, { take: 201 });
      expect(retained.map(({ id }) => id)).not.toContain(own.id);
    });
    await refused((tx) => tx.invoice.create({ data: invoice(globex.id) }), /row-level security/);
    await refused(async (tx) => {
      await tx.invoice.create({ data: own });
      await tx.invoice.updateMany({ data: { grossMinor: 1 } });
    }, /permission denied/);
    // Także dawny termin nie wystarcza, dopóki firma istnieje
    for (const issueDate of ["2026-12-28", "2000-01-01"]) {
      await refused(async (tx) => {
        const row = invoice(acme.id, issueDate);
        await tx.invoice.create({ data: row });
        await tx.invoice.delete({ where: { id: row.id } });
      }, /przed końcem terminu przechowywania/);
    }
    for (const [constraint, extra] of [
      ["invoices_amounts", { grossMinor: 1231 }],
      ["invoices_ksefNumber_format", { sellerTaxId: "2222222222" }],
      ["invoices_corrects", { kind: "CORRECTION" }],
      ["invoices_corrects", { corrects: [{ number: "FV 0/2026", ksefNumber: null }] }],
      ["invoices_period", { periodFrom: new Date("2027-01-01") }],
      ["invoices_paidDate", { netMinor: -1000, vatMinor: 0, grossMinor: -1000, paidDate: new Date("2026-12-29") }],
    ] as const) {
      await refused((tx) => tx.invoice.create({ data: invoice(acme.id, undefined, extra) }), new RegExp(constraint));
    }

    // Firma, której danych już nie ma: baza oddaje same identyfikatory i pozwala usunąć tylko fakturę po terminie
    const goneId = uuidv7();
    const [kept, expired] = [invoice(goneId), invoice(goneId, "2000-01-01")];
    await attempt(goneId, async (tx) => {
      await tx.invoice.createMany({ data: [kept, expired] });
      const retained = await listRetainedInvoiceRefs(tx, { take: 201 });
      expect(retained.filter(({ organizationId }) => organizationId === goneId)).toEqual([
        { organizationId: goneId, id: [kept.id, expired.id].sort().at(-1) },
        { organizationId: goneId, id: [kept.id, expired.id].sort()[0] },
      ]);
      const due = await listExpiredInvoices(tx, { take: 201 });
      expect(due.filter(({ organizationId }) => organizationId === goneId)).toEqual([
        { organizationId: goneId, id: expired.id },
      ]);
      await tx.invoice.delete({ where: { id: expired.id } });
      await expect(tx.invoice.delete({ where: { id: kept.id } })).rejects.toThrow(
        /przed końcem terminu przechowywania/,
      );
    });
    for (const take of [0, 202]) {
      await expect(listRetainedInvoiceRefs(db, { take })).rejects.toThrow(/1\.\.201/);
      await expect(listExpiredInvoices(db, { take })).rejects.toThrow(/1\.\.201/);
    }
    const privileges = await db.$queryRaw<{ name: string; app: boolean; everyone: boolean; owner: string }[]>`
      SELECT p.proname AS name, pg_get_userbyid(p.proowner) AS owner,
             has_function_privilege('core_app', p.oid, 'EXECUTE') AS app,
             has_function_privilege('public', p.oid, 'EXECUTE') AS everyone
      FROM pg_proc p WHERE p.proname IN ('admin_retained_invoices', 'expired_invoices') ORDER BY 1`;
    expect(privileges).toEqual(
      ["admin_retained_invoices", "expired_invoices"].map((name) => ({
        name,
        owner: "core_lookup",
        app: true,
        everyone: false,
      })),
    );
  });

  it("eksporty danych firmy, ich części i pliki widzi i zapisuje tylko ta firma (ADR-0120)", async () => {
    const productId = uuidv7();
    await ownerDb.product.create({
      data: { id: productId, key: `export${productId.slice(-6)}`, name: "Eksport testowy" },
    });
    const acmeExportId = uuidv7();
    const acmeCorePartId = uuidv7();
    const acmeProductPartId = uuidv7();
    const acmeFileId = uuidv7();
    const globexExportId = uuidv7();
    const globexPartId = uuidv7();
    try {
      await withOrganization(db, acme.id, async (tx) => {
        await tx.dataExport.create({
          data: { id: acmeExportId, organizationId: acme.id, requestedByAccountId: acme.accountId },
        });
        await tx.dataExportPart.createMany({
          data: [
            { id: acmeCorePartId, organizationId: acme.id, exportId: acmeExportId, productId: null },
            { id: acmeProductPartId, organizationId: acme.id, exportId: acmeExportId, productId },
          ],
        });
        await tx.dataExportFile.create({
          data: {
            id: acmeFileId,
            organizationId: acme.id,
            partId: acmeProductPartId,
            attempt: 1,
            number: 1,
            storageKey: `exports/${acme.id}/${acmeExportId}/${acmeFileId}.zip`,
            sizeBytes: 128n,
          },
        });
      });

      const seenByGlobex = await withOrganization(db, globex.id, async (tx) => [
        await tx.dataExport.count(),
        await tx.dataExportPart.count(),
        await tx.dataExportFile.count(),
      ]);
      expect(seenByGlobex).toEqual([0, 0, 0]);

      const outside = await Promise.all([
        db.dataExport.count({ where: { organizationId: acme.id } }),
        db.dataExportPart.count({ where: { organizationId: acme.id } }),
        db.dataExportFile.count({ where: { organizationId: acme.id } }),
      ]);
      expect(outside).toEqual([0, 0, 0]);

      const writeAsAcme = (run: Parameters<typeof withOrganization>[2]) => withOrganization(db, acme.id, run);
      await expect(
        writeAsAcme((tx) =>
          tx.dataExport.create({
            data: { id: globexExportId, organizationId: globex.id, requestedByAccountId: globex.accountId },
          }),
        ),
      ).rejects.toThrow(/row-level security/);
      await expect(
        writeAsAcme((tx) =>
          tx.dataExportPart.create({
            data: { id: globexPartId, organizationId: globex.id, exportId: acmeExportId, productId: null },
          }),
        ),
      ).rejects.toThrow(/row-level security/);
      await expect(
        writeAsAcme((tx) =>
          tx.dataExportFile.create({
            data: {
              id: uuidv7(),
              organizationId: globex.id,
              partId: acmeProductPartId,
              attempt: 1,
              number: 2,
              storageKey: `exports/${globex.id}/${acmeExportId}/cross.zip`,
              sizeBytes: 64n,
            },
          }),
        ),
      ).rejects.toThrow(/row-level security/);

      await expect(writeAsAcme((tx) => tx.dataExport.deleteMany({}))).rejects.toThrow(/permission denied/);
      await expect(writeAsAcme((tx) => tx.dataExportPart.deleteMany({}))).rejects.toThrow(/permission denied/);
      await expect(writeAsAcme((tx) => tx.dataExportFile.deleteMany({ where: { id: acmeFileId } }))).resolves.toEqual({
        count: 1,
      });
    } finally {
      await withOrganization(ownerDb, acme.id, async (tx) => {
        await tx.dataExportFile.deleteMany({ where: { organizationId: acme.id } });
        await tx.dataExportPart.deleteMany({ where: { organizationId: acme.id } });
        await tx.dataExport.deleteMany({ where: { organizationId: acme.id } });
      });
      await ownerDb.product.delete({ where: { id: productId } });
    }
  });

  it("telefon widzi tylko firma jego osoby, a na nową osobę przechodzi wyłącznie wąską funkcją (ADR-0124)", async () => {
    const temp = await createCompany("TempPush");
    const token = `ExponentPushToken[${uuidv7()}]`;
    const device = (company: Company, value: string) => ({
      id: uuidv7(),
      organizationId: company.id,
      accountId: company.accountId,
      clientId: "acme-mobile",
      platform: "IOS" as const,
      token: value,
    });
    const countIn = (company: Company) => withOrganization(ownerDb, company.id, (tx) => tx.pushDevice.count());
    const asAcme = (run: Parameters<typeof withOrganization>[2]) => withOrganization(db, acme.id, run);
    try {
      await withOrganization(db, temp.id, (tx) => tx.pushDevice.create({ data: device(temp, token) }));

      expect(await asAcme((tx) => tx.pushDevice.count())).toBe(0);
      expect(await db.pushDevice.count()).toBe(0);
      expect(await asAcme((tx) => tx.pushDevice.deleteMany({}))).toEqual({ count: 0 });
      await expect(
        asAcme((tx) => tx.pushDevice.create({ data: device(temp, `ExponentPushToken[${uuidv7()}]`) })),
      ).rejects.toThrow(/row-level security/);
      // Osoba z innej firmy przy własnej firmie: odrzuca klucz złożony
      await expect(
        asAcme((tx) =>
          tx.pushDevice.create({
            data: { ...device(acme, `ExponentPushToken[${uuidv7()}]`), accountId: temp.accountId },
          }),
        ),
      ).rejects.toThrow(/foreign key/i);
      // Ten sam telefon nie może należeć do dwóch osób, a aplikacja nie przepisze go zwykłym zapisem
      await expect(asAcme((tx) => tx.pushDevice.create({ data: device(acme, token) }))).rejects.toThrow(/unique/i);
      await expect(
        withOrganization(db, temp.id, (tx) => tx.pushDevice.updateMany({ data: { accountId: temp.accountId } })),
      ).rejects.toThrow(/permission denied/);

      expect(await withOrganization(db, temp.id, (tx) => releasePushDevice(tx, token, temp.accountId))).toBe(0);
      expect(await countIn(temp)).toBe(1);
      expect(await asAcme((tx) => releasePushDevice(tx, token, acme.accountId))).toBe(1);
      expect(await countIn(temp)).toBe(0);

      await expect(cleanupUnusedPushDevices(db, 0)).rejects.toThrow(/p_limit/i);
      await expect(cleanupUnusedPushDevices(db, 10001)).rejects.toThrow(/p_limit/i);

      await withOrganization(db, temp.id, (tx) => tx.pushDevice.create({ data: device(temp, token) }));
    } finally {
      await withOrganization(db, temp.id, (tx) => tx.organization.delete({ where: { id: temp.id } }));
      await db.authUser.delete({ where: { id: temp.accountId } });
    }
    expect(await countIn(temp)).toBe(0);
  });

  /** Powiadomienie z krótką treścią i telefon odbiorcy w jednej firmie. */
  const seedPush = async (company: Company) => {
    const notificationId = uuidv7();
    const deviceId = uuidv7();
    await withOrganization(db, company.id, async (tx) => {
      await tx.notification.create({
        data: {
          id: notificationId,
          organizationId: company.id,
          product: "kivotasks",
          category: "kivotasks.assignments",
          recipientAccountId: company.accountId,
          title: "Nowe zadanie",
          body: "Treść",
          pushBody: "Nowe zadanie dla Ciebie: MAG-12",
          pushPath: "/issues/MAG-12",
        },
      });
      await tx.pushDevice.create({
        data: {
          id: deviceId,
          organizationId: company.id,
          accountId: company.accountId,
          clientId: "acme-mobile",
          platform: "ANDROID",
          token: `ExponentPushToken[${uuidv7()}]`,
        },
      });
    });
    return { organizationId: company.id, notificationId, deviceId };
  };

  it("kolejkę push widzi tylko jej firma, a usunięty telefon znika z niej razem z wierszami (ADR-0124)", async () => {
    const asAcme = (run: Parameters<typeof withOrganization>[2]) => withOrganization(db, acme.id, run);
    const temp = await createCompany("TempPushQueue");
    try {
      const own = await seedPush(acme);
      const foreign = await seedPush(temp);
      const row = (refs: typeof own) => ({ id: uuidv7(), ...refs });
      await withOrganization(db, temp.id, (tx) => tx.pushOutbox.create({ data: row(foreign) }));
      await asAcme((tx) => tx.pushOutbox.create({ data: row(own) }));

      expect(await asAcme((tx) => tx.pushOutbox.findMany({ select: { deviceId: true } }))).toEqual([
        { deviceId: own.deviceId },
      ]);
      expect(await db.pushOutbox.count()).toBe(0);
      expect(await asAcme((tx) => tx.pushOutbox.updateMany({ data: { status: "CANCELLED" } }))).toEqual({ count: 1 });
      await expect(asAcme((tx) => tx.pushOutbox.create({ data: row(foreign) }))).rejects.toThrow(/row-level security/);
      // Cudzy telefon albo powiadomienie przy własnej firmie: odrzucają klucze złożone
      for (const refs of [
        { ...own, deviceId: foreign.deviceId },
        { ...own, notificationId: foreign.notificationId },
      ]) {
        await expect(asAcme((tx) => tx.pushOutbox.create({ data: row(refs) }))).rejects.toThrow(/foreign key/i);
      }
      await expect(asAcme((tx) => tx.pushOutbox.create({ data: row(own) }))).rejects.toThrow(/unique/i);
      await expect(asAcme((tx) => tx.pushOutbox.deleteMany({}))).rejects.toThrow(/permission denied/);
      await expect(asAcme((tx) => tx.pushOutbox.updateMany({ data: { deviceId: own.deviceId } }))).rejects.toThrow(
        /permission denied/,
      );

      await asAcme((tx) => tx.pushDevice.delete({ where: { id: own.deviceId } }));
      expect(await asAcme((tx) => tx.pushOutbox.count())).toBe(0);
      expect(await withOrganization(db, temp.id, (tx) => tx.pushOutbox.count())).toBe(1);
      await withOrganization(ownerDb, acme.id, (tx) => tx.notification.delete({ where: { id: own.notificationId } }));
    } finally {
      await withOrganization(db, temp.id, (tx) => tx.organization.delete({ where: { id: temp.id } }));
      await db.authUser.delete({ where: { id: temp.accountId } });
    }
  });

  it("kolejkę push wszystkich firm obsługują tylko wąskie funkcje, według zegara bazy (ADR-0124)", async () => {
    const temp = await createCompany("TempPushClaim");
    const own = await seedPush(acme);
    const foreign = await seedPush(temp);
    const ids = { acme: uuidv7(), temp: uuidv7() };
    const change = (company: Company, assignments: string) =>
      withOrganization(ownerDb, company.id, (tx) =>
        tx.$executeRawUnsafe(`UPDATE "public"."push_outbox" SET ${assignments}`),
      );
    const read = (company: Company) => withOrganization(db, company.id, (tx) => tx.pushOutbox.findFirst({}));
    try {
      await withOrganization(db, acme.id, (tx) => tx.pushOutbox.create({ data: { id: ids.acme, ...own } }));
      await withOrganization(db, temp.id, (tx) => tx.pushOutbox.create({ data: { id: ids.temp, ...foreign } }));

      // Najdawniejsze zadania mają pierwszeństwo, więc ten test nie zabierze zadań innym plikom testów
      await change(acme, `"nextAttemptAt" = '2000-01-01', "createdAt" = now() - interval '61 minutes'`);
      await change(temp, `"nextAttemptAt" = '2000-01-02', "createdAt" = now() - interval '59 minutes'`);
      const claimed = await claimPushJobs(db, { limit: 2, leaseMs: 60_000 });
      expect(claimed.sort((a, b) => Number(b.expired) - Number(a.expired))).toEqual([
        { id: ids.acme, organizationId: acme.id, attempts: 1, expired: true },
        { id: ids.temp, organizationId: temp.id, attempts: 1, expired: false },
      ]);
      const ofTemp = { limit: 10, leaseMs: 60_000, organizationId: temp.id };
      expect(await claimPushJobs(db, ofTemp)).toEqual([]); // rezerwacja trwa
      await change(temp, `"lockedUntil" = now() - interval '1 second'`);
      expect(await claimPushJobs(db, { ...ofTemp, organizationId: acme.id })).toEqual([]);
      expect(await claimPushJobs(db, ofTemp)).toMatchObject([{ id: ids.temp, attempts: 2 }]);

      const sent = `"status" = 'SENT', "ticketId" = 'bilet', "lockedUntil" = NULL`;
      await change(acme, `${sent}, "sentAt" = now() - interval '23 hours', "receiptCheckAt" = '2000-01-01'`);
      await change(temp, `${sent}, "sentAt" = now() - interval '22 hours', "receiptCheckAt" = '2000-01-02'`);
      const receipts = await claimPushReceipts(db, { limit: 2, retryMs: 60_000 });
      expect(new Set(receipts.map(({ id }) => id))).toEqual(new Set([ids.acme, ids.temp]));
      expect(receipts[0]).toMatchObject({ ticketId: "bilet" });
      expect(await claimPushReceipts(db, { limit: 2, retryMs: 60_000, organizationId: temp.id })).toEqual([]);
      expect((await read(acme))!.receiptCheckAt).toBeNull(); // ostatnie pytanie
      expect((await read(temp))!.receiptCheckAt!.getTime()).toBeGreaterThan(Date.now());

      // Sprzątanie nie patrzy na stan, tylko na wiek
      await change(acme, `"createdAt" = now() - interval '31 days'`);
      await change(temp, `"createdAt" = now() - interval '29 days'`);
      expect(await cleanupPushOutbox(db, 1000)).toBeGreaterThanOrEqual(1);
      expect(await read(acme)).toBeNull();
      expect(await read(temp)).not.toBeNull();

      for (const [limit, leaseMs] of [
        [0, 1000],
        [1001, 1000],
        [1, 0],
        [1, 3_600_001],
      ] as const) {
        await expect(claimPushJobs(db, { limit, leaseMs })).rejects.toThrow(/musi być w zakresie/);
        await expect(claimPushReceipts(db, { limit, retryMs: leaseMs })).rejects.toThrow(/musi być w zakresie/);
      }
      await expect(cleanupPushOutbox(db, 10_001)).rejects.toThrow(/musi być w zakresie/);
      const privileges = await db.$queryRaw<{ name: string; app: boolean; everyone: boolean; owner: string }[]>`
        SELECT p.proname AS name, pg_get_userbyid(p.proowner) AS owner,
               has_function_privilege('core_app', p.oid, 'EXECUTE') AS app,
               has_function_privilege('public', p.oid, 'EXECUTE') AS everyone
        FROM pg_proc p WHERE p.proname LIKE 'push\\_outbox\\_%' ORDER BY 1`;
      expect(privileges).toEqual(
        ["push_outbox_claim", "push_outbox_claim_receipts", "push_outbox_cleanup"].map((name) => ({
          name,
          owner: "core_lookup",
          app: true,
          everyone: false,
        })),
      );
    } finally {
      await withOrganization(ownerDb, acme.id, async (tx) => {
        await tx.notification.delete({ where: { id: own.notificationId } });
        await tx.pushDevice.delete({ where: { id: own.deviceId } });
      });
      await withOrganization(db, temp.id, (tx) => tx.organization.delete({ where: { id: temp.id } }));
      await db.authUser.delete({ where: { id: temp.accountId } });
    }
  });

  it("zgodę na dostęp serwisowy widzi tylko jej firma, a udzielonej nie da się przedłużyć ani wznowić (ADR-0119)", async () => {
    const productId = uuidv7();
    await ownerDb.product.create({
      data: { id: productId, key: `support${productId.slice(-6)}`, name: "Wsparcie testowe" },
    });
    const startsAt = new Date();
    const inHours = (hours: number) => new Date(startsAt.getTime() + hours * 60 * 60 * 1000);
    const grant = (organization: { id: string; accountId: string }, hours = 48) => ({
      id: uuidv7(),
      organizationId: organization.id,
      grantedByAccountId: organization.accountId,
      startsAt,
      expiresAt: inHours(hours),
    });
    const own = grant(acme);
    const asAcme = (run: Parameters<typeof withOrganization>[2]) => withOrganization(db, acme.id, run);
    try {
      await asAcme(async (tx) => {
        await tx.supportAccessGrant.create({ data: own });
        await tx.supportAccessGrantProduct.create({ data: { organizationId: acme.id, grantId: own.id, productId } });
      });

      const counts = (client: Pick<typeof db, "supportAccessGrant" | "supportAccessGrantProduct">) =>
        Promise.all([client.supportAccessGrant.count(), client.supportAccessGrantProduct.count()]);
      expect(await withOrganization(db, acme.id, counts)).toEqual([1, 1]);
      expect(await withOrganization(db, globex.id, counts)).toEqual([0, 0]);
      expect(await counts(db)).toEqual([0, 0]);

      await expect(asAcme((tx) => tx.supportAccessGrant.create({ data: grant(globex) }))).rejects.toThrow(
        /row-level security/,
      );
      await expect(
        withOrganization(db, globex.id, (tx) =>
          tx.supportAccessGrantProduct.create({ data: { organizationId: globex.id, grantId: own.id, productId } }),
        ),
      ).rejects.toThrow(/foreign key/i);

      for (const data of [grant(acme, 0.5), grant(acme, 7 * 24 + 1), { ...grant(acme), grantedByAccountId: null }]) {
        await expect(asAcme((tx) => tx.supportAccessGrant.create({ data }))).rejects.toThrow(/check constraint/);
      }

      const where = { id: own.id };
      for (const data of [{ expiresAt: inHours(100) }, { reason: "inny" }]) {
        await expect(asAcme((tx) => tx.supportAccessGrant.updateMany({ where, data }))).rejects.toThrow(
          /permission denied/,
        );
      }
      await expect(asAcme((tx) => tx.supportAccessGrant.deleteMany({ where }))).rejects.toThrow(/permission denied/);
      await expect(asAcme((tx) => tx.supportAccessGrantProduct.deleteMany({}))).rejects.toThrow(/permission denied/);

      // Wejście operatora: tylko do aplikacji ze zgody, bilet na minutę i do jednego użycia
      const createdAt = new Date();
      const entry = (id = uuidv7()) => ({
        id,
        organizationId: acme.id,
        grantId: own.id,
        productId,
        operatorId: uuidv7(),
        operatorName: "Ola Operator",
        ticketHash: hashToken(id),
        ticketExpiresAt: new Date(createdAt.getTime() + 60_000),
        createdAt,
      });
      const entered = entry();
      const addEntry = (data: ReturnType<typeof entry>) => asAcme((tx) => tx.supportAccessEntry.create({ data }));
      await addEntry(entered);
      expect(await withOrganization(db, globex.id, (tx) => tx.supportAccessEntry.count())).toBe(0);
      expect(await db.supportAccessEntry.count()).toBe(0);
      await expect(addEntry({ ...entry(), organizationId: globex.id })).rejects.toThrow(/row-level security/);
      await expect(addEntry({ ...entry(), productId: uuidv7() })).rejects.toThrow(/foreign key/i);
      for (const data of [
        { ...entry(), ticketExpiresAt: new Date(createdAt.getTime() + 61_000) },
        { ...entry(), ticketHash: "bilet jawnym tekstem" },
        { ...entry(), enteredAt: new Date(createdAt.getTime() + 60_000) },
      ]) {
        await expect(addEntry(data)).rejects.toThrow(/check constraint/);
      }
      const use = (client: typeof db, enteredAt: Date | null) =>
        withOrganization(client, acme.id, (tx) =>
          tx.supportAccessEntry.updateMany({ where: { id: entered.id }, data: { enteredAt } }),
        );
      await use(db, new Date(createdAt.getTime() + 1000));
      for (const client of [db, ownerDb]) await expect(use(client, null)).rejects.toThrow(/jednorazowy/);
      for (const data of [{ operatorName: "Ktoś inny" }, { ticketExpiresAt: createdAt }]) {
        await expect(asAcme((tx) => tx.supportAccessEntry.updateMany({ data }))).rejects.toThrow(/permission denied/);
      }
      await expect(asAcme((tx) => tx.supportAccessEntry.deleteMany({}))).rejects.toThrow(/permission denied/);

      await asAcme((tx) => tx.supportAccessGrant.updateMany({ where, data: { status: "EXPIRED" } }));
      for (const client of [db, ownerDb]) {
        await expect(
          withOrganization(client, acme.id, (tx) =>
            tx.supportAccessGrant.updateMany({ where, data: { status: "ACTIVE" } }),
          ),
        ).rejects.toThrow(/nie można zmienić/);
      }
    } finally {
      await withOrganization(ownerDb, acme.id, (tx) => tx.supportAccessGrant.deleteMany({}));
      await ownerDb.product.delete({ where: { id: productId } });
    }
  });

  it("dostęp awaryjny wymaga prośby zatwierdzonej przez drugą osobę, także z pominięciem kodu (ADR-0119)", async () => {
    const [productId, otherProductId] = [uuidv7(), uuidv7()];
    for (const id of [productId, otherProductId]) {
      await ownerDb.product.create({ data: { id, key: `awaria${id.slice(-6)}`, name: "Awaria testowa" } });
    }
    const [ola, piotr] = [uuidv7(), uuidv7()];
    const now = new Date();
    const inHours = (hours: number, from = now) => new Date(from.getTime() + hours * 60 * 60 * 1000);
    const request = (organizationId = acme.id) => ({
      id: uuidv7(),
      organizationId,
      reason: "Awaria z utratą danych",
      durationHours: 4,
      requestedByOperatorId: ola,
      requestedByOperatorName: "Ola Operator",
      expiresAt: inHours(24),
      createdAt: now,
    });
    const asAcme = <T>(run: Parameters<typeof withOrganization<T>>[2]) => withOrganization(db, acme.id, run);
    const addRequest = (data: ReturnType<typeof request>) =>
      asAcme(async (tx) => {
        await tx.emergencyAccessRequest.create({ data });
        await tx.emergencyAccessRequestProduct.create({
          data: { organizationId: data.organizationId, requestId: data.id, productId },
        });
      });
    const decidedAt = new Date(now.getTime() + 1000);
    const decide = (id: string, data: Record<string, unknown>, client = db) =>
      withOrganization(client, acme.id, (tx) =>
        tx.emergencyAccessRequest.updateMany({
          where: { id },
          data: {
            status: "APPROVED",
            decidedAt,
            decidedByOperatorId: piotr,
            decidedByOperatorName: "Piotr Operator",
            ...data,
          },
        }),
      );
    const grant = (emergencyRequestId: string | null) => ({
      id: uuidv7(),
      organizationId: acme.id,
      kind: "EMERGENCY" as const,
      reason: "Awaria z utratą danych",
      emergencyRequestId,
      startsAt: decidedAt,
      expiresAt: inHours(4, decidedAt),
    });
    const addGrant = (data: Record<string, unknown> & ReturnType<typeof grant>, client = db) =>
      withOrganization(client, acme.id, (tx) => tx.supportAccessGrant.create({ data }));
    try {
      const own = request();
      await addRequest(own);
      const counts = (client: Pick<typeof db, "emergencyAccessRequest" | "emergencyAccessRequestProduct">) =>
        Promise.all([client.emergencyAccessRequest.count(), client.emergencyAccessRequestProduct.count()]);
      expect(await asAcme(counts)).toEqual([1, 1]);
      expect(await withOrganization(db, globex.id, counts)).toEqual([0, 0]);
      expect(await counts(db)).toEqual([0, 0]);
      await expect(addRequest(request(globex.id))).rejects.toThrow(/row-level security/);
      for (const data of [
        { ...request(), durationHours: 25 },
        { ...request(), reason: "awaria    " },
        { ...request(), expiresAt: inHours(25) },
      ]) {
        await expect(addRequest(data)).rejects.toThrow(/check constraint/);
      }

      // Bez zatwierdzenia przez inną osobę nie ma dostępu
      await expect(
        asAcme((tx) =>
          tx.emergencyAccessRequest.create({
            data: {
              ...request(),
              status: "APPROVED",
              decidedAt,
              decidedByOperatorId: piotr,
              decidedByOperatorName: "Piotr Operator",
            },
          }),
        ),
      ).rejects.toThrow(/czekać na decyzję/);
      await expect(addGrant(grant(own.id))).rejects.toThrow(/zatwierdzonej przez drugiego operatora/);
      await expect(addGrant(grant(null))).rejects.toThrow(/zatwierdzonej przez drugiego operatora/);
      await expect(addGrant({ ...grant(null), kind: "CONSENT" as never })).rejects.toThrow(/check constraint/);
      for (const data of [
        { decidedByOperatorId: ola },
        { decidedAt: own.expiresAt },
        { decidedByOperatorName: null },
      ]) {
        await expect(decide(own.id, data)).rejects.toThrow(/check constraint/);
      }
      for (const data of [{ reason: "Inny powód awarii" }, { durationHours: 24 }]) {
        await expect(asAcme((tx) => tx.emergencyAccessRequest.updateMany({ data }))).rejects.toThrow(
          /permission denied/,
        );
      }

      await decide(own.id, {});
      for (const client of [db, ownerDb]) {
        await expect(decide(own.id, { status: "REJECTED" }, client)).rejects.toThrow(/nie można zmienić/);
        await expect(
          withOrganization(client, acme.id, (tx) =>
            tx.emergencyAccessRequestProduct.create({
              data: { organizationId: acme.id, requestId: own.id, productId: otherProductId },
            }),
          ),
        ).rejects.toThrow(/nie można zmienić/);
      }

      // Czas, powód i aplikacje dostępu są dokładnie z prośby, a jedna prośba daje jeden dostęp
      const approved = grant(own.id);
      for (const data of [
        { ...approved, expiresAt: inHours(5, decidedAt) },
        { ...approved, startsAt: now, expiresAt: inHours(4) },
        { ...approved, reason: "Zupełnie inny powód" },
      ]) {
        for (const client of [db, ownerDb]) {
          await expect(addGrant(data, client)).rejects.toThrow(/zatwierdzonej przez drugiego operatora/);
        }
      }
      await expect(addGrant({ ...approved, grantedByAccountId: acme.accountId })).rejects.toThrow(/check constraint/);
      await addGrant(approved);
      await expect(addGrant(grant(own.id))).rejects.toThrow(/unique/i);
      const addProduct = (id: string) =>
        asAcme((tx) =>
          tx.supportAccessGrantProduct.create({
            data: { organizationId: acme.id, grantId: approved.id, productId: id },
          }),
        );
      await addProduct(productId);
      await expect(addProduct(otherProductId)).rejects.toThrow(/nie obejmuje tej aplikacji/);

      // Zgodę kończy osoba z firmy albo operator, nigdy obie strony naraz
      const end = (data: Record<string, unknown>) =>
        asAcme((tx) =>
          tx.supportAccessGrant.updateMany({
            where: { id: approved.id },
            data: { status: "REVOKED", revokedAt: new Date(), revokedByOperatorId: piotr, ...data },
          }),
        );
      await expect(end({})).rejects.toThrow(/check constraint/);
      await expect(
        end({ revokedByOperatorName: "Piotr Operator", revokedByAccountId: acme.accountId }),
      ).rejects.toThrow(/check constraint/);
      await end({ revokedByOperatorName: "Piotr Operator" });
    } finally {
      await withOrganization(ownerDb, acme.id, async (tx) => {
        await tx.supportAccessGrant.deleteMany({});
        await tx.emergencyAccessRequest.deleteMany({});
      });
      await ownerDb.product.deleteMany({ where: { id: { in: [productId, otherProductId] } } });
    }
  });

  it("wejście w trybie wsparcia gaśnie po 12 godzinach, nawet przy dłuższej zgodzie (ADR-0119)", async () => {
    const productId = uuidv7();
    const key = `wejscie${productId.slice(-6)}`;
    await ownerDb.product.create({ data: { id: productId, key, name: "Wejście", registrationClientId: `${key}-web` } });
    const hoursAgo = (hours: number) => new Date(Date.now() - hours * 60 * 60 * 1000);
    const grantId = uuidv7();
    const enteredHoursAgo = async (hours: number) => {
      const id = uuidv7();
      const createdAt = hoursAgo(hours);
      const enteredAt = new Date(createdAt.getTime() + 1000);
      await withOrganization(db, acme.id, (tx) =>
        tx.supportAccessEntry.create({
          data: {
            id,
            organizationId: acme.id,
            grantId,
            productId,
            operatorId: uuidv7(),
            operatorName: "Ola Operator",
            ticketHash: hashToken(id),
            ticketExpiresAt: new Date(createdAt.getTime() + 60_000),
            enteredAt,
            createdAt,
          },
        }),
      );
      return { id, enteredAt };
    };
    try {
      await withOrganization(db, acme.id, async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.entitlement_write', 'on', true)`;
        await tx.entitlement.create({
          data: {
            id: uuidv7(),
            organizationId: acme.id,
            productId,
            sourceType: "MANUAL",
            status: "ACTIVE",
            startsAt: hoursAgo(48),
          },
        });
        await tx.supportAccessGrant.create({
          data: {
            id: grantId,
            organizationId: acme.id,
            grantedByAccountId: acme.accountId,
            startsAt: hoursAgo(24),
            expiresAt: hoursAgo(-24),
          },
        });
        await tx.supportAccessGrantProduct.create({ data: { organizationId: acme.id, grantId, productId } });
      });
      const working = await enteredHoursAgo(11);
      const ended = await enteredHoursAgo(13);
      expect((await supportEntryClaims(db, working.id))?.expiresAt).toEqual(
        new Date(working.enteredAt.getTime() + SUPPORT_ENTRY_MAX_MS),
      );
      expect(await supportEntryClaims(db, ended.id)).toBeNull();
    } finally {
      await withOrganization(ownerDb, acme.id, async (tx) => {
        await tx.supportAccessGrant.deleteMany({});
        await tx.$executeRaw`SELECT set_config('app.entitlement_write', 'on', true)`;
        await tx.entitlement.deleteMany({ where: { productId } });
      });
      await ownerDb.product.delete({ where: { id: productId } });
    }
  });

  it("listy dla operatorów mają limit, a dziennik zapisuje nazwisko tylko przy operatorze (ADR-0040)", async () => {
    for (const take of [0, 202]) {
      await expect(listAdminOrganizations(db, { take })).rejects.toThrow(/1\.\.201/);
      await expect(listActiveSupportAccess(db, { take })).rejects.toThrow(/1\.\.201/);
      await expect(listEmergencyAccessRequestRefs(db, { pending: false, take })).rejects.toThrow(/1\.\.201/);
    }
    expect(await listAdminOrganizations(db, { search: acme.domain.toUpperCase(), take: 10 })).toMatchObject([
      { id: acme.id, name: "Acme", primaryDomain: acme.domain, activeAccounts: 1, products: [] },
    ]);
    await expect(
      withOrganization(db, acme.id, (tx) =>
        tx.auditLog.create({
          data: {
            id: uuidv7(),
            organizationId: acme.id,
            actorType: "ACCOUNT",
            actorAccountId: acme.accountId,
            actorOperatorName: "Ola Operator",
            action: "test.operator_name",
            resourceType: "account",
            resourceId: acme.accountId,
            metadata: {},
          },
        }),
      ),
    ).rejects.toThrow(/check constraint/);
  });
});

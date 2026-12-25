# AGENTS.md

<!-- BEGIN:monorise-shared (wstawione z Monorise-Team/.github, templates/agents/shared.md; zmieniaj wzorzec, nie ten blok) -->

## Wspólne zasady Monorise

Obowiązują każdego agenta AI (Claude, Gemini, ChatGPT i Codex, GitHub Copilot) i każdą osobę w repozytoriach Monorise-Team. Zasady tego repozytorium są pod tym blokiem i przy różnicy wygrywają.

### Właściciel projektu

- Decyzje podejmuje właściciel projektu (`matiqueue`). Agent proponuje, ale nie przyjmuje decyzji biznesowych, prawnych ani architektonicznych.
- Z właścicielem po polsku, prosto, neutralnie płciowo i na przykładach (firma Acme, pracownica Anna). Pytaj krótko i tylko o to, czego nie ustalisz sam.
- Rób sam, co się da. Właścicielowi zostaw hasła, klucze dostępu, 2FA, `sudo` i płatności, z instrukcją krok po kroku.
- Treść dla ludzi (dokumentacja, zgłoszenia, opisy pull requestów, interfejs) po polsku; kod i commity po angielsku.

### Proces na GitHubie

1. Najpierw zgłoszenie z formularza (`.github/ISSUE_TEMPLATE/`), po polsku. Bez zgłoszenia nie ma gałęzi. Pytania, pomysły i propozycje przed decyzją: Discussions organizacji (np. „Architektura (RFC)”).
2. Gałąź `flow/<typ>/<numer>-<opis>` od gałęzi integracyjnej (`dev`, a w repozytoriach bez produkcji `main`): `gh issue develop <numer> --base <gałąź integracyjna> --name <gałąź>`. Numer z zerami do trzech cyfr, opis po angielsku z myślnikami. Typy: `feature`, `bugfix`, `refactor`, `perf`, `chore`, `docs`, `security`, `spike`, `test`; pilna poprawka `flow/hotfix/<numer>-<opis>` od `prod`. Nigdy `claude/*` ani innych nazw.
3. Commity w Conventional Commits po angielsku: nagłówek do 72 znaków, treść do 100. Nigdy `--no-verify`.
4. Pull request z szablonu, po polsku, z `Closes #<numer>` i sekcją „Dla użytkowników” (PL i EN), po przejściu kontroli repozytorium.
5. Scalanie zwykłym merge commitem po zielonym CI. Logowanie, uprawnienia, struktura bazy i dostęp do skrzynek: dopiero po zgodzie właściciela.
6. Wydanie: pull request `dev` → `prod`; Release Please liczy wersję, tworzy tag i opis wydania. Wersji nie zmieniamy ręcznie. Wdrożenia: produkcja z `prod`, podgląd tylko z gałęzi `preview` (ADR-0097).
7. Karta na tablicy „Monorise”: 🛠️ In Progress przy gałęzi, 👀 Code Review przy pull requeście.
8. Ważne pull requesty (bezpieczeństwo, logowanie, uprawnienia, baza, skrzynki, wspólne workflow i skrypty, utrzymanie i większe zmiany kodu) po zielonym CI dostają przegląd Copilota: `gh pr edit <numer> --add-reviewer "@copilot"`. Jego uwagi poprawiasz albo odpowiadasz na nie przed scaleniem.

Szczegóły: [zasady współpracy](https://github.com/Monorise-Team/.github/blob/main/CONTRIBUTING.md).

### Zanim uznasz zadanie za gotowe

- README (repozytorium i zmienionej paczki) oraz część o repozytorium w `AGENTS.md` opisują nowy stan.
- Zgłoszenie ma typ, pola (`Priority`, `Effort`, `Start date`, `Target date`), relacje, milestone, kartę, gałąź rozwojową i etykiety `area:` (nowy obszar dopisz w `labels/repos.json` w Monorise-Team/.github); pull request ma `area:`, milestone i `Closes #<numer>`. Etykiet `type:`, `prio:` i `meta:` nie używamy; braki uzupełnia `node scripts/repo-setup.mjs meta` w Monorise-Team/.github.
- Opis, strona i tematy repozytorium na GitHubie zgadzają się z `labels/repos.json` w Monorise-Team/.github.
- Zmiana decyzji, stanu budowy albo otwartych spraw: osobne zgłoszenie i pull request w MonoriseDocumentation.
- Nowa trwała zasada albo zmiana kierunku trafia do wzorca tych zasad. Nie zostawiaj wiedzy tylko w rozmowie.

### Bezpieczeństwo i decyzje

- Żadnych sekretów, haseł, tokenów ani danych osobowych w kodzie, logach, zgłoszeniach i opisach. Do testów konta w domenach `.test`.
- Bez force push, `git reset --hard`, `git clean`, przepisywania historii i usuwania `dev`, `prod` i `main`. Nie usuwaj plików spoza zadania.
- Podatność, którą da się wykorzystać, zgłoś prywatnie według `SECURITY.md`.
- Decyzje są w ADR-ach w MonoriseDocumentation; zmiana decyzji to nowy ADR po zgodzie właściciela. Niczego nie wymyślaj: modeli danych, endpointów, zdarzeń, usług ani zależności.
- Stałe ustalenia: pnpm i Turborepo, jedna wersja paczek `@monorise-team/*`, wygląd, ikony i tapety tylko z `@monorise-team/ui` i tokenów (źródło zasobów: MonoriseAssets, ADR-0113), aplikacje na telefon (AvenMail, TimoTime, KivoTasks) w React Native (Expo) na iPhone'a i Androida, z wyglądem wersji webowej z `@monorise-team/mobile`, API `{ data, meta, error }`, firma z tokenu albo sesji i dane firm przez RLS, PostgreSQL z Prismą.
- Paczki `@monorise-team/*` są prywatne w GitHub Packages. Przed `pnpm install` ustaw `GITHUB_PACKAGES_TOKEN` (lokalnie `$(gh auth token)`); repozytorium, które korzysta z paczki, potrzebuje do niej dostępu („Manage Actions access”). Paczki z zewnątrz instalujemy dopiero 3 dni po publikacji.

### Agenci AI

- Claude jest tech leadem: architektura, podział pracy, przegląd i integracja. Gemini (przez Relay Bridge), ChatGPT i Codex oraz GitHub Copilot dostają dobrze określone zadania.
- Agent wykonawczy pracuje na gałęzi z zadania, uruchamia kontrole, commituje, otwiera najwyżej szkic pull requestu i raportuje. Nie scala, nie wypycha na `dev`, `prod` ani `main`, nie zmienia architektury i nie zleca pracy dalej.
- Dla Claude: Use the relay-bridge skill: delegate well-defined work to Gemini, review it, integrate it yourself. Najpierw zgłoszenie; gałąź zakłada samo zlecenie (`branch`, `base_ref`), więc bez `gh issue develop`; `push` i `open_pull_request` włączone; `working_directory` to katalog główny repozytorium. Przed scaleniem przejrzyj diff, uruchom kontrole, sprawdź `review_checklist` i `report_mismatches`, potem `cleanup_task_worktree`. Bez sekretów i danych klientów w zleceniu.

### Nowe repozytorium (np. TimoTime)

Nazwę i przeznaczenie ustala właściciel. Potem: wpis w `labels/repos.json` w Monorise-Team/.github, `scripts/repo-setup.mjs` z poleceniami `labels`, `sync`, `about` i `protect`, część o repozytorium w `AGENTS.md`, README, dostęp do paczek i Renovate, wpis w MonoriseDocumentation. Wzór: produkt jak AvenMail, biblioteki jak MonoriseShared.

### Kierunek

Gotowe biblioteki: `config`, `tokens`, `ui`, `mobile` (ADR-0124), `auth` (ADR-0098), `permissions`, `events`, `sdk` i `testing`. Zasoby graficzne `ui` codziennie synchronizuje z MonoriseAssets (ADR-0113), a każdy produkt startuje we własnym motywie z `productThemes` (AvenMail Moonlight, TimoTime Gold, KivoTasks Ruby, HiraHR Amethyst, FynraFinance Emerald; Portal i Core Mono). Core (`/core/v1`, OpenAPI z kodu) ma strukturę firmy, role z zakresem, zaproszenia, dostęp do aplikacji, migawkę uprawnień, dziennik, kanał zdarzeń z katalogiem zdarzeń Core i produktów oraz audytem z produktów (ADR-0100, ADR-0105), `Idempotency-Key`, konta, dane i domeny firmy (ADR-0101), reset hasła, MFA (aplikacja z kodami, klucze dostępu, kody zapasowe; wymagane od Ownera, przy uprawnieniach zmieniających Core i z `mfa: true` w produktach albo od całej firmy, pole `mfa` w tokenach, ADR-0117), powiadomienia e-mail z kategoriami produktów (ADR-0048), wymiar pracy, strefę czasową i kalendarz dni wolnych firmy (ADR-0107). Z tych bibliotek korzystają MonorisePortal (panel firmy), MonoriseAdmin (panel operatorów Monorise: `/core/admin/v1`, osobne logowanie tylko kluczem dostępu, ADR-0025) i TimoTime (czas pracy z przypomnieniami). Na serwerach wszystko działa w kontenerach na AWS (ADR-0125): produkty, Portal i Admin budują obraz ze wspólnego przepisu `containers/` w Monorise-Team/.github, a nowe wymagane ustawienie serwera dopisz do `required-settings.ts`, `container.json` i MonoriseInfrastructure (OpenTofu, serwery testowe na żądanie).

Produkty (szczegóły w kartach w MonoriseDocumentation i w `docs/agents/` repozytoriów): KivoTasks (zadania i projekty wzorem Linear, ADR-0103) ma etapy 0–3 (zadania, projekty, cykle, triage z ADR-0108, zapisane widoki, goście z ADR-0109) i z etapu 4 grupowanie, szablony, archiwum, inicjatywy z mapą drogową, SLA w dniach roboczych, statystyki, import z CSV i Jiry oraz integracje z GitHubem (ADR-0112) i Slackiem (ADR-0114), obie z uprawnieniem `kivotasks.integrations.manage` tylko w zakresie całej firmy. HiraHR (kadry, ADR-0104) ma podstawy: kartotekę z danymi wrażliwymi szyfrowanymi AES-256-GCM i dostępnymi tylko w zakresie całej firmy, urlopy z saldami i akceptacją oraz akta osobowe w częściach A–E. FynraFinance (finanse firmy, ADR-0111) ma podstawy: wydatki z akceptacją i rozliczeniem, przychody, budżety jednostek z ostrzeżeniami, raport wyniku i eksport miesiąca dla biura rachunkowego; ustawienia tylko w zakresie całej firmy.

Gotowe integracje (`Plans/integrations/analiza.md`): nieobecności z HiraHR w TimoTime i KivoTasks (K-05), wspólny kalendarz dni wolnych w Core (ADR-0107), zespoły KivoTasks według struktury firmy (K-12), zmiany kadrowe z HiraHR w Core (K-06, ADR-0106, `core:employees.sync` tylko dla HiraHR), czas pracy na zadaniach w KivoTasks z porównaniem w TimoTime (K-09 i K-10, ADR-0115), e-maile z KivoTasks (K-14), kilka kont w jednej przeglądarce z „Przełącz konto” (K-01, ADR-0116, najwyżej 5), zaproszenie jednym krokiem i przełącznik aplikacji `AppSwitcher` (K-23, ADR-0118), listy przyjęć i odejść w KivoTasks (K-07, ADR-0123: daty z umów w HiraHR przez `hirahr.employment.*`, bez HiraHR ze zdarzeń Core), zatwierdzanie miesiąca w TimoTime z ewidencją czasu pracy w HiraHR (K-11, ADR-0122: zamkniętego miesiąca pilnuje baza, `timotime.timesheet.*` z rosnącą wersją), wspólny limit miejsca na pliki firmy (K-22, ADR-0121: `createStorageLimit` z `sdk`, blokada tylko nowych plików), faktury za Monorise z numerem KSeF (K-20, ADR-0127: operator dodaje XML, UPO i PDF w MonoriseAdmin, firma ma „Rozliczenia” w Portalu z rolą „Rozliczenia”, FynraFinance robi z nich wydatki; dodana faktura się nie zmienia, błąd poprawia korekta), koszty pracy i rentowność projektów (K-19, ADR-0128: HiraHR po kliknięciu przekazuje FynraFinance tylko sumy od trzech osób, zdarzeniem skierowanym, które w `events` ma stałych odbiorców; pensje osób nie wychodzą z HiraHR) oraz eksport danych firmy, usunięcie danych osoby i usunięcie firmy 30 dni po końcu umowy (K-26, ADR-0120: zlecenia i potwierdzenia w Core, `createDataExports`, `createPersonRemovals` i `createDataDeletions` z `sdk`; nową tabelę produktu dopisz do eksportu i usuwania, a jej polityki RLS zaczynaj od warunku firmy, bo inaczej baza nie używa indeksów; pilnują tego testy). HiraHR, FynraFinance i KivoTasks oznaczają wrażliwe uprawnienia `mfa: true` (K-02). Aplikacje mają jedno miejsce „Ustawienia” w stopce paska (`SettingsLayout`, „Wygląd” pierwszy, sekcje firmy z uprawnieniem); nowe ustawienia dodawaj tam, zasady są w kontrakcie produktu. Dostęp serwisowy (K-24, ADR-0119): Owner daje w Portalu czasową zgodę na wybrane aplikacje, a operator ogląda je z MonoriseAdmin w trybie wsparcia, tylko do odczytu. Odczyty dla operatora oznacz `support: true` (nigdy dane wrażliwe ani razem z `mfa: true`), a przy nowej trasie produktu sprawdź listę tras trybu wsparcia. Na telefonie działają KivoTasks z push (K-21, ADR-0124), AvenMail (zakres jak w przeglądarce) i logowanie kodem QR z komputera (K-03, ADR-0126); została próba na prawdziwych telefonach. Lista integracji jest skończona, następne są serwery testowe na AWS (ADR-0125).

### Utrzymanie tych zasad

Ten blok, `GEMINI.md`, `.github/copilot-instructions.md` i `sync-shared.yml` powstają z `templates/agents/` w Monorise-Team/.github; zmieniaj je tylko tam. Codzienna synchronizacja sama dodaje, zmienia i usuwa je w repozytoriach. Tech lead aktualizuje „Kierunek” po każdym większym kroku.

Pod tym blokiem w `AGENTS.md` trzymaj tylko zasady repozytorium i linki; szczegóły (opisy modułów, funkcje bazy, polecenia, przykłady) przenoś do `docs/agents/<temat>.md` i linkuj z `AGENTS.md`. Limit `AGENTS.md` w Antigravity to 24 000 bajtów UTF-8 (ostrzeżenie powyżej 20 000).

<!-- END:monorise-shared -->

## Czym jest MonoriseCore

Serwer platformy Monorise: jedno logowanie (`auth.monorise.studio`), firmy, pracownicy, konta, role i uprawnienia (`api.monorise.studio`). Produkty (AvenMail, TimoTime) logują się przez Core (ADR-0095). Przestrzeń robocza pnpm z Turborepo (ADR-0092), baza przez Prisma (ADR-0096).

- `apps/auth`: Next.js + Better Auth: logowanie, drugi składnik z obowiązkowym ekranem „Zabezpiecz konto” (ADR-0117), kilka kont w jednej przeglądarce z ekranem „Kontynuuj jako…” (ADR-0116), reset hasła (`/forgot-password`, `/reset-password`), zakładanie firmy, aktywacja zaproszeń (`/invite`) z powrotem do aplikacji, „Twoje aplikacje” na `/account` (ADR-0118), wejście operatora w trybie wsparcia (`/support/enter`, ADR-0119), domeny, JWT/JWKS, OAuth 2.1 (PKCE, M2M).
- `apps/api`: Core API w Fastify (`/core/v1`, ADR-0044): RLS, `Idempotency-Key`; firmy (z wymogiem MFA od wszystkich), domeny, kalendarz dni wolnych (ADR-0107), pracownicy (ze stanem i resetem MFA, ADR-0117), zaproszenia (w jednej transakcji, ADR-0118), jednostki, role, `app-access`, migawka, powiadomienia, preferencje (ADR-0048) i telefony (ADR-0124), wspólny limit miejsca na pliki firmy (`usage.ts`, ADR-0121), eksport danych firmy z częścią Core i usunięcie firmy po końcu umowy (`organization-deletion.ts`, ADR-0120), zgody na dostęp serwisowy (`support-access.ts`, ADR-0119) oraz osobne wejście operatorów `/core/admin/v1` (`src/admin/`: firmy, bilety, dostęp awaryjny, reset MFA Ownera).
- `packages/db`: Prisma (modele w `prisma/schema.prisma`), RLS, `withOrganization`.
- `apps/operator-auth` i `packages/operator-db`: logowanie operatorów Monorise (ADR-0025), osobna baza `monorise_operators`, tylko klucz dostępu, tokeny dla MonoriseAdmin; konta zakłada `pnpm operator` w terminalu.
- `packages/contracts`: schematy Zod i typy API, pola tokenów, `CORE_PERMISSIONS`, `NOTIFICATION_CATEGORIES`, `polishPublicHolidays`, darmowe domeny pocztowe.

## Zasady kodu

1. **Firma zawsze z zaufanego źródła** (token, sesja), nigdy z treści żądania, adresu ani formularza (ADR-0037).
2. **Dane firm tylko przez `withOrganization`** z `@core/db`: ustawia firmę w transakcji, a RLS odcina inne firmy. Aplikacje łączą się rolą `core_app`, nie właścicielem.
3. **Wyszukiwanie i sprzątanie ponad granicą firm** tylko przez wąskie funkcje bazy w roli `core_lookup` (`account_claims`, `domain_owner`, `organization_domains_release_competing_claims`, `invitation_by_token_hash`, `outbox_publish_pending`, `product_event_feed`, `idempotency_keys_cleanup_expired`, `mail_outbox_*`, `push_*`, `data_export*`, `data_deletion_claim`, `organization_deletions_attention`, `support_access_*`, `admin_*`; opis w README). Bez `BYPASSRLS` (RDS): jej nowa tabela dostaje politykę `core_lookup_access`. Nową funkcję opisz w PR jako zmianę bezpieczeństwa.
4. **Każda tabela z danymi firmy** ma w migracji `ENABLE` + `FORCE` RLS i testy izolacji. `audit_log` jest niezmienny (tylko `SELECT`/`INSERT` dla `core_app`, wyzwalacz blokujący `UPDATE` także dla `core_owner`).
5. **Tokeny** (ADR-0023): JWT EdDSA (5 min). Użytkownik: `org_id`, `employee_id`, `azp`, `sid`, `amr`, `mfa`, `authz_rev` (bez uprawnień). `mfa` i `amr` ustawia tylko hak tworzenia sesji w `apps/auth/src/server/mfa.ts`; tokeny produktów mają tylko `mfa`, a wydanie i odświeżenie tokenu bez MFA, gdy jest wymagane, kończy się `invalid_grant` / `mfa_required`. Maszynowy (`client_credentials`, zakresy `core:permissions.register`, `core:permissions.read`, `core:directory.read`, `core:events.read`, `core:notifications.send`, `core:usage.report`) bez `org_id`: manifesty, migawki, katalog, zdarzenia i powiadomienia produktów. Token wsparcia (`SupportTokenClaims`, ADR-0119) ma `support_grant_id`, `support_exp` i `act` zamiast `employee_id`; wydaje go tylko `apps/auth/src/server/support.ts` za bilet operatora, po sprawdzeniu zgody przy każdym wydaniu i odświeżeniu. Token operatora (`OperatorTokenClaims`) otwiera tylko `/core/admin/v1`.
6. **Klienci OAuth tylko z kodu**: `ensureFirstPartyClients` (`pnpm oauth:seed`) rejestruje klientów (z PKCE) i produkty (`avenmail`, `timotime`, `kivotasks`). Rejestracja HTTP wyłączona; zmiany klientów/adresów powrotu opisz w PR. Telefon (`isPhoneClient`) nie widzi zakładania firmy. Logowanie operatorów (`pnpm operator client`) jest rozłączne: nie importuje `@core/db` ani `apps/auth`. Nowa trasa działa dopiero po dopisaniu do `ALLOWED_PATHS`, a rola `operators_app` nie dostaje zapisu do kont, linków i klientów OAuth.
7. **Komunikaty logowania** nie zdradzają, czy konto istnieje. Darmowe skrzynki (Gmail, WP, Onet…) nie zakładają firm (ADR-0019). Adres osoby tylko z `requestInfo`, nie z `X-Forwarded-For`.
8. **API** w formacie `{ data, meta, error }` ze stałymi kodami błędów z `@core/contracts` (wyjątki: `GET /core/v1/openapi.json` zwraca czysty dokument OpenAPI, a `GET` i `POST /core/v1/notifications/unsubscribe/{token}` dla `Accept: text/html` zwracają stronę HTML z restrykcyjnymi nagłówkami bezpieczeństwa). Listy przyjmują `?limit=` (1–100, domyślnie 50) i `?cursor=` oraz zwracają `meta.nextCursor`. Operacje `POST` z tokenem użytkownika rejestrujemy przez wspólny `registerPostRoute`, a uwierzytelnione maszynowe `POST` przez `executeWithIdempotency` z `clientPrincipal` (nagłówek `Idempotency-Key`, odpowiedź powtórzona z `Idempotency-Replayed: true`, ważność 24 h, okresowe sprzątanie przez `idempotency_keys_cleanup_expired` / `CORE_IDEMPOTENCY_CLEANUP_INTERVAL_MS`). `Idempotency-Key` nie działa przy publicznym wypisaniu z powiadomień i bilecie wejścia wsparcia (Core nie zapisuje odpowiedzi z sekretem).
9. **Katalog ścieżek i OpenAPI**: każdy nowy endpoint Core API dopisujesz do `apps/api/src/routes.ts`, a operatorów do `src/admin/routes.ts`, ze schematami Zod i uruchamiasz `pnpm openapi` (CI sprawdza oba pliki w `openapi/`). Zmiana operatora zawsze zostawia `writeOperatorAudit` w dzienniku firmy.
10. **Dane osoby** (ADR-0120): zmiana danych pracownika bierze `lockEmployee` przed odczytem, a nowe miejsce z danymi osoby dopisujesz do `anonymizeEmployee` (test przeszukuje wszystkie tabele). Nową tabelę dopisujesz do eksportu firmy w `apps/api/src/core-data-export.ts` albo do `NOT_EXPORTED_MODELS` z powodem (test sprawdza listę modeli).
11. **Jedna wersja**: po zmianie zależności `@monorise-team/*` używaj `pnpm shared:update`; `pnpm check:versions` musi przechodzić.

## Polecenia

```bash
pnpm install && pnpm setup:env && pnpm db:up && pnpm storage:up && pnpm db:migrate
pnpm dev                 # logowanie: localhost:3100, Core API: localhost:3200, poczta (Mailpit): localhost:8125
pnpm oauth:seed          # lokalni klienci OAuth AvenMail i TimoTime (sekrety w apps/auth/.data/)
pnpm entitlement:grant   # daje firmie dostęp do produktu (-- --organization <id|domena> --product <klucz>)
pnpm organization:offboard # kończy umowę firmy (-- --organization <id|domena> --confirm-name "<nazwa>"), także organization:extend i organization:cancel-offboarding
pnpm limit:set           # limit miejsca na pliki jednej firmy (-- --organization <id|domena> --storage 50GB), limit:reset przywraca domyślny
pnpm invitation:create   # tworzy zaproszenie pracownika z CLI (-- --organization <id|domena> --email ... --first-name ... --last-name ...)
pnpm openapi             # generuje openapi/*.json z kodu (pnpm openapi:check je sprawdza)
pnpm check               # przed pull requestem (wymaga bazy z pnpm db:up)
```

Nowa migracja: zmień `packages/db/prisma/schema.prisma`, potem w `packages/db` `pnpm exec prisma migrate dev --create-only --name <opis>`, dopisz RLS dla nowych tabel z danymi firm i uruchom testy.

## Wyjątki i uwagi tego repozytorium

- Zmiany w logowaniu, uprawnieniach i strukturze bazy scalane są dopiero po zgodzie właściciela projektu.
- Zapisy w Core API wymagają odpowiednich uprawnień `core.*` w zakresie (`@monorise-team/permissions`) albo Ownera; `PUT /organization/owner` tylko dla Ownera.
- Sekrety z `.env` i `apps/auth/.data/` nigdy nie trafiają do zlecanych zadań.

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
- Stałe ustalenia: pnpm i Turborepo, jedna wersja paczek `@monorise-team/*`, wygląd, ikony i tapety tylko z `@monorise-team/ui` i tokenów (źródło zasobów: MonoriseAssets, ADR-0113), API `{ data, meta, error }`, firma z tokenu albo sesji i dane firm przez RLS, PostgreSQL z Prismą.
- Paczki `@monorise-team/*` są prywatne w GitHub Packages. Przed `pnpm install` ustaw `GITHUB_PACKAGES_TOKEN` (lokalnie `$(gh auth token)`); repozytorium, które korzysta z paczki, potrzebuje do niej dostępu („Manage Actions access”). Paczki z zewnątrz instalujemy dopiero 3 dni po publikacji.

### Agenci AI

- Claude jest tech leadem: architektura, podział pracy, przegląd i integracja. Gemini (przez Relay Bridge), ChatGPT i Codex oraz GitHub Copilot dostają dobrze określone zadania.
- Agent wykonawczy pracuje na gałęzi z zadania, uruchamia kontrole, commituje, otwiera najwyżej szkic pull requestu i raportuje. Nie scala, nie wypycha na `dev`, `prod` ani `main`, nie zmienia architektury i nie zleca pracy dalej.
- Dla Claude: Use the relay-bridge skill: delegate well-defined work to Gemini, review it, integrate it yourself. Najpierw zgłoszenie; gałąź zakłada samo zlecenie (`branch`, `base_ref`), więc bez `gh issue develop`; `push` i `open_pull_request` włączone; `working_directory` to katalog główny repozytorium. Przed scaleniem przejrzyj diff, uruchom kontrole, sprawdź `review_checklist` i `report_mismatches`, potem `cleanup_task_worktree`. Bez sekretów i danych klientów w zleceniu.

### Nowe repozytorium (np. TimoTime)

Nazwę i przeznaczenie ustala właściciel. Potem: wpis w `labels/repos.json` w Monorise-Team/.github, `scripts/repo-setup.mjs` z poleceniami `labels`, `sync`, `about` i `protect`, część o repozytorium w `AGENTS.md`, README, dostęp do paczek i Renovate, wpis w MonoriseDocumentation. Wzór: produkt jak AvenMail, biblioteki jak MonoriseShared.

### Kierunek

Gotowe biblioteki: `config`, `tokens`, `ui`, `auth` (ADR-0098), `permissions`, `events`, `sdk` i `testing`. Zasoby graficzne (ikony i znaki produktów i marki, tapety sześciu motywów, dalej banery) mają jedno źródło w publicznym MonoriseAssets (ADR-0113, podgląd <https://monorise-team.github.io/monorise-assets/>); `ui` codziennie je synchronizuje (`ProductIcon`, `MonoriseMark`, favikony, `WALLPAPER_URLS`), a każdy produkt startuje we własnym motywie z `productThemes` (AvenMail Moonlight, TimoTime Gold, KivoTasks Ruby, HiraHR Amethyst, FynraFinance Emerald; Portal i Core Mono). Core (`/core/v1`, OpenAPI z kodu) ma strukturę firmy, role z zakresem, zaproszenia z kolejką e-maili, dostęp do aplikacji, migawkę uprawnień, dziennik, kanał zdarzeń z pełnym katalogiem zdarzeń Core, zdarzeniami produktów i wpisami audytu z produktów (ADR-0100, ADR-0105), `Idempotency-Key`, edycję i wyłączanie kont, dane firmy i domeny (ADR-0101), reset hasła, powiadomienia (ADR-0048) oraz wymiar pracy i strefę czasową firmy. MonorisePortal (panel firmy) i TimoTime (próba integracji z Core, przypomnienia według wymiaru pracy) korzystają z tych bibliotek i wyglądu `ui`. KivoTasks (zadania i projekty wzorem Linear, ADR-0103) ma etapy 0–3: szkielet; zespoły, zadania, wyszukiwanie, lista, tablica, karta zadania i ⌘K; komentarze ze wzmiankami, historia, obserwujący, skrzynka i załączniki w magazynie zgodnym z S3; projekty z kamieniami i osią czasu, cykle, triage (ADR-0108), zapisane widoki i goście w projekcie (ADR-0109: zakres `RESOURCE`, widoczni i odbierani w Portalu), a z etapu 4 grupowanie listy, szablony, archiwum zadań oraz inicjatywy z mapą drogową (oś czasu według inicjatyw), terminy reakcji SLA (reguły zespołu według priorytetu w godzinach albo dniach roboczych z kalendarza firmy, ostrzeżenia i przekroczenia w skrzynce) i statystyki (zakładka zespołu z tempem tygodniowym, czasem realizacji i podziałem otwartych zadań, przebieg cyklu i projektu w czasie; wykresy `BarList`, `LineChart` i `StatTile` w `ui`) oraz import z CSV i Jiry (zakładka „Import” w ustawieniach zespołu: podgląd z dopasowaniem kolumn, statusów i osób po imieniu i nazwisku, import bez powiadomień i SLA, cofnięcie całego importu) oraz integracja z GitHubem (ADR-0112: aplikacja GitHub tylko do odczytu pull requestów, osobna na środowisko, lokalnie `pnpm github:app` i `pnpm github:relay` przez smee.io; „Połącz z GitHubem” na stronie „Integracje” z uprawnieniem `kivotasks.integrations.manage` tylko w zakresie całej firmy i sprawdzeniem dostępu osoby w GitHubie, „Odłącz” odinstalowuje aplikację; podpisany webhook, pull requesty przy zadaniach po identyfikatorze w gałęzi, tytule i opisie oraz ręcznie po adresie, automatyczne statusy zespołu tylko do przodu) oraz integracja ze Slackiem (ADR-0114, części 4h-1 i 4h-2: „Połącz ze Slackiem” na stronie „Integracje” z tym samym uprawnieniem, przestrzeń tylko dla jednej firmy, token aplikacji zaszyfrowany z wymianą kluczy; konto osoby łączone prywatnym linkiem ważnym 10 minut i potwierdzane na stronie `/slack`, bez dopasowania po e-mailu; zadania z wiadomości i `/kivotasks` na świeżych uprawnieniach połączonej osoby; powiadomienia zespołu na jednym kanale przez kolejkę w bazie, bez opisu i nigdy na kanałach współdzielonych z inną firmą; podgląd linków tylko dla połączonych osób z dostępem do zadania; lokalnie testowa aplikacja Slack z manifestu (`pnpm slack:app`) i przekaźnik Socket Mode (`pnpm slack:relay`) z lokalnym adresem HTTPS powrotu z autoryzacji, w testach atrapa API przez `SLACK_API_URL`). HiraHR (kadry wzorem Personio i polskiego prawa pracy, ADR-0104) ma etap 0 (szkielet: logowanie, uprawnienia `hirahr.*` z danymi wrażliwymi tylko w zakresie całej firmy, powłoka), etap 1 (kartoteka: dane osobowe, umowy z historią, stanowiska, dane wrażliwe szyfrowane AES-256-GCM z dziennikiem dostępu, widoczność z katalogu Core), etap 2 (urlopy: salda 20/26 dni z etatu, wnioski w dniach pracy z wymiaru Core i polskich świąt, akceptacja kierownika, wpisy kadr, zwolnienia lekarskie tylko dla kadr firmy, kalendarz zespołu, e-maile o wnioskach przez Core w kategorii `hirahr.leave`) i etap 3 (akta osobowe w częściach A–E: pliki szyfrowane w aplikacji w magazynie zgodnym z S3, lokalnie MinIO, dostęp `documents.*` w zasięgu, dziennik akt, termin przechowywania z art. 94 pkt 9b KP). Podstawy HiraHR są gotowe. Gotowe integracje (`Plans/integrations/analiza.md`): nieobecności z HiraHR w TimoTime i KivoTasks (K-05), wspólny kalendarz dni wolnych firmy w Core (święta ustawowe i dni wolne ustawiane w Portalu; HiraHR liczy z niego urlopy, TimoTime przypomnienia, KivoTasks pokazuje dni wolne przy terminach; ADR-0107), zespoły KivoTasks śledzą strukturę firmy (K-12) i zmiany kadrowe z HiraHR w Core: umowy, zatrudnianie nowej osoby i nazwy stanowisk (K-06, ADR-0106: zakres `core:employees.sync` tylko dla HiraHR, konto zostaje w Portalu) oraz czas pracy na zadaniach w KivoTasks z raportem „Obecność a czas na zadaniach” w TimoTime (K-09 i K-10, ADR-0115: dzienne sumy osób przez kanał zdarzeń Core). FynraFinance (finanse firmy wzorem Pleo i Spendesk, ADR-0111) ma etap 0 (logowanie, uprawnienia `fynrafinance.*` z ustawieniami tylko w zakresie całej firmy, powłoka; port 3700, baza 5438), etap 1 (wydatki: dokument w magazynie zgodnym z S3, kwoty w groszach z VAT, waluty z kursem średnim NBP albo ręcznym, jednostki Core jako MPK, kategorie, akceptacja kierownika z powodem odrzucenia, rozliczenie przez księgowość, e-maile przez Core w kategorii `fynrafinance.expenses`), etap 2 (przychody z dokumentami i kategoriami bez akceptacji, budżety jednostek na miesiąc, kwartał albo rok, ogólne albo na kategorię, z planem i wykonaniem netto w złotych, ostrzeżenia przy 80% i 100% w skrzynce i e-mailem w kategorii `fynrafinance.budgets`, wpływ wydatku na budżety przed akceptacją) i etap 3 (raport przychodów, kosztów i wyniku jednostek z poddrzewem za miesiąc, kwartał albo rok, według kategorii i miesięcy, z plikiem CSV, `reports.read`; eksport miesiąca dla biura rachunkowego w ZIP z plikami CSV dla polskiego Excela i dokumentami, `entries.manage`, z wpisem w dzienniku Core; termin przechowywania dokumentu do 31 grudnia szóstego roku po roku dokumentu). Podstawy FynraFinance są gotowe. Dalej: według wyboru właściciela kolejne pozycje analizy integracji (`K-14` e-maile o wzmiankach i terminach przez Core). AvenMail czeka (jego warstwa platformy jest już podłączona do Core).

### Utrzymanie tych zasad

Ten blok, `GEMINI.md`, `.github/copilot-instructions.md` i `sync-shared.yml` powstają z `templates/agents/` w Monorise-Team/.github; zmieniaj je tylko tam. Codzienna synchronizacja sama dodaje, zmienia i usuwa je w repozytoriach. Tech lead aktualizuje „Kierunek” po każdym większym kroku.

Pod tym blokiem w `AGENTS.md` trzymaj tylko zasady repozytorium i linki; szczegóły (opisy modułów, funkcje bazy, polecenia, przykłady) przenoś do `docs/agents/<temat>.md` i linkuj z `AGENTS.md`. Limit `AGENTS.md` w Antigravity to 24 000 bajtów UTF-8 (ostrzeżenie powyżej 20 000).

<!-- END:monorise-shared -->

Zasady specyficzne dla repozytorium MonoriseCore.

## Czym jest MonoriseCore

Serwer platformy Monorise: jedno logowanie (`auth.monorise.studio`), firmy, pracownicy, konta, role i uprawnienia (`api.monorise.studio`). Produkty (AvenMail, TimoTime) logują się przez Core (ADR-0095). Przestrzeń robocza pnpm z Turborepo (ADR-0092), baza przez Prisma (ADR-0096). Decyzje są w repozytorium MonoriseDocumentation.

- `apps/auth`: Next.js + Better Auth: logowanie, reset hasła (`/forgot-password`, `/reset-password`), zakładanie firmy, aktywacja zaproszeń (`/invite`), domeny, JWT/JWKS, OAuth 2.1 (PKCE, M2M).
- `apps/api`: Core API w Fastify (`/core/v1`, ADR-0044): RLS, `Idempotency-Key`; firmy, domeny, kalendarz dni wolnych (ADR-0107), pracownicy, zaproszenia, jednostki, role, `app-access`, migawka, powiadomienia i preferencje (ADR-0048).
- `packages/db`: Prisma (struktura, zaproszenia, role, `OrganizationDayOff`, `Entitlement`, `AppAccess`, `OutboxEvent`, `MailOutbox`, `Notification`, `NotificationPreference`, `AuditLog`, `IdempotencyKey`), RLS, `withOrganization`.
- `packages/contracts`: schematy Zod i typy API, pola tokenów, `CORE_PERMISSIONS`, `NOTIFICATION_CATEGORIES`, `polishPublicHolidays`, darmowe domeny pocztowe.

## Zasady kodu

1. **Firma zawsze z zaufanego źródła** (token, sesja), nigdy z treści żądania, adresu ani formularza (ADR-0037).
2. **Dane firm tylko przez `withOrganization`** z `@core/db`: ustawia firmę w transakcji, a RLS odcina inne firmy. Aplikacje łączą się rolą `core_app` (bez właściciela tabel i `BYPASSRLS`).
3. **Wyszukiwanie i sprzątanie ponad granicą firm** tylko przez wąskie funkcje bazy w roli `core_lookup` (`account_claims`, `domain_owner`, `organization_domains_release_competing_claims`, `invitation_by_token_hash`, `outbox_publish_pending`, `product_event_feed`, `idempotency_keys_cleanup_expired`, `mail_outbox_claim`, `mail_outbox_cleanup`; działanie opisuje README). Nowa funkcja to zmiana bezpieczeństwa — opisz ją w PR.
4. **Każda tabela z danymi firmy** ma w migracji `ENABLE` + `FORCE` RLS i testy izolacji. `audit_log` jest niezmienny (tylko `SELECT`/`INSERT` dla `core_app`, wyzwalacz blokujący `UPDATE` także dla `core_owner`).
5. **Tokeny** (ADR-0023): JWT EdDSA (5 min). Użytkownik: `org_id`, `employee_id`, `sid`, `amr`, `authz_rev` (bez uprawnień). Maszynowy (`client_credentials`, zakresy `core:permissions.register`, `core:permissions.read`, `core:directory.read`, `core:events.read`, `core:notifications.send`) bez `org_id`: manifesty, migawki, katalog, zdarzenia i powiadomienia produktów.
6. **Klienci OAuth tylko z kodu**: `ensureFirstPartyClients` (`pnpm oauth:seed`) rejestruje klientów (z PKCE) i produkty (`avenmail`, `timotime`, `kivotasks`). Rejestracja HTTP wyłączona; zmiany klientów/adresów powrotu opisz w PR.
7. **Komunikaty logowania** nie zdradzają, czy konto istnieje. Darmowe skrzynki (Gmail, WP, Onet…) nie zakładają firm (ADR-0019).
8. **API** w formacie `{ data, meta, error }` ze stałymi kodami błędów z `@core/contracts` (wyjątki: `GET /core/v1/openapi.json` zwraca czysty dokument OpenAPI, a `GET` i `POST /core/v1/notifications/unsubscribe/{token}` dla `Accept: text/html` zwracają stronę HTML z restrykcyjnymi nagłówkami bezpieczeństwa). Listy przyjmują `?limit=` (1–100, domyślnie 50) i `?cursor=` oraz zwracają `meta.nextCursor`. Operacje `POST` z tokenem użytkownika rejestrujemy przez wspólny `registerPostRoute`, a uwierzytelnione maszynowe `POST` (`POST /core/v1/organizations/{organizationId}/notifications`) przez `executeWithIdempotency` z `clientPrincipal` (nagłówek `Idempotency-Key`, odpowiedź powtórzona z `Idempotency-Replayed: true`, ważność 24 h, okresowe sprzątanie przez `idempotency_keys_cleanup_expired` / `CORE_IDEMPOTENCY_CLEANUP_INTERVAL_MS`). Publiczne `POST /core/v1/notifications/unsubscribe/{token}` (RFC 8058, `application/x-www-form-urlencoded` i `multipart/form-data`) nie używa `Idempotency-Key`.
9. **Katalog ścieżek i OpenAPI**: każdy nowy endpoint Core API dopisujesz do `apps/api/src/routes.ts` ze schematami Zod i uruchamiasz `pnpm openapi` (CI sprawdza `openapi/core-api.json`).
10. **Jedna wersja**: po zmianie zależności `@monorise-team/*` używaj `pnpm shared:update`; `pnpm check:versions` musi przechodzić.

## Polecenia

```bash
pnpm install && pnpm setup:env && pnpm db:up && pnpm db:migrate
pnpm dev                 # logowanie: localhost:3100, Core API: localhost:3200, poczta (Mailpit): localhost:8125
pnpm oauth:seed          # lokalni klienci OAuth AvenMail i TimoTime (sekrety w apps/auth/.data/)
pnpm entitlement:grant   # przyznaje firmie dostęp do produktu (-- --organization <id|domena> --product <klucz>)
pnpm invitation:create   # tworzy zaproszenie pracownika z CLI (-- --organization <id|domena> --email ... --first-name ... --last-name ...)
pnpm openapi             # generuje openapi/core-api.json z kodu (pnpm openapi:check sprawdza aktualność)
pnpm check               # obowiązkowo przed pull requestem (wymaga bazy z pnpm db:up)
```

Nowa migracja: zmień `packages/db/prisma/schema.prisma`, potem w `packages/db` `pnpm exec prisma migrate dev --create-only --name <opis>`, dopisz RLS dla nowych tabel z danymi firm i uruchom testy.

## Wyjątki i uwagi tego repozytorium

- `pnpm check` wymaga uruchomionej bazy danych (`pnpm db:up`).
- Zmiany w logowaniu, uprawnieniach i strukturze bazy scalane są dopiero po zgodzie właściciela projektu.
- Zapisy w Core API wymagają odpowiednich uprawnień `core.*` w zakresie (`@monorise-team/permissions`) albo Ownera; `PUT /organization/owner` tylko dla Ownera.
- Sekrety z `.env` i `apps/auth/.data/` nigdy nie trafiają do zlecanych zadań.

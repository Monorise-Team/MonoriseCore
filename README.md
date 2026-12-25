# MonoriseCore

Serwer platformy Monorise: logowanie (`auth.monorise.studio`), firmy, pracownicy, role i uprawnienia (`api.monorise.studio`). Produkty Monorise logują swoich użytkowników przez Core.

## Uruchomienie lokalne

Potrzebne: Node 24, pnpm 11, Docker oraz token do paczek `@monorise-team/*` z GitHub Packages:

```bash
export GITHUB_PACKAGES_TOKEN=$(gh auth token)   # po gh auth refresh -s read:packages
pnpm install
pnpm setup:env      # pliki .env.local z losowym sekretem i adresami lokalnej bazy
pnpm db:up          # PostgreSQL i Mailpit w Dockerze (kontenery monorise-core-*)
pnpm storage:up     # lokalny magazyn S3 MinIO na eksporty firmy i faktury, z utworzeniem zasobnika
pnpm db:migrate
pnpm dev
```

- logowanie i zakładanie firmy: http://localhost:3100,
- logowanie operatorów Monorise: http://operators.localhost:3110 (`pnpm --filter @core/operator-auth dev`),
- Core API: http://localhost:3200/core/v1/health,
- maile (potwierdzenie adresu, zmiana hasła, zaproszenia): http://localhost:8125.

Lokalnie domenę firmy można potwierdzić bez rekordu DNS (przycisk „Potwierdź bez DNS”, sterowany zmienną `CORE_DEV_TRUST_DOMAINS=1` w `apps/auth` i `apps/api`).

### Role bazy

Role zakłada `docker/postgres-init.sql`: `core_owner` (właściciel tabel, migracje), `core_app` (aplikacje) i `core_lookup` (właściciel wąskich funkcji ponad granicą firm). Żadna z nich nie ma `BYPASSRLS`, bo na AWS (RDS) nie da się go nadać. Funkcje `core_lookup` widzą wiersze wszystkich firm przez polityki `core_lookup_access`, które działają tylko wewnątrz tych funkcji, więc `core_owner` i `core_app` nic przez nie nie zyskują. Nowa tabela, do której `core_lookup` dostaje prawa, potrzebuje w migracji takiej samej polityki; pilnuje tego test w `packages/db/test/rls.test.ts`.

Baza założona przed 24.12.2026 ma jeszcze starą cechę roli. Po migracji wyłącz ją, żeby praca lokalna wyglądała jak na AWS:

```bash
docker exec monorise-core-database psql -U postgres -c "ALTER ROLE core_lookup NOBYPASSRLS"
```

## Obrazy kontenerów

Na serwerach testowych i produkcji Core działa z obrazów budowanych z jednego `Dockerfile` (ADR-0062, ADR-0066):

| Cel             | Port | Co uruchamia                                                                                       | Kontrola stanu    |
| --------------- | ---- | -------------------------------------------------------------------------------------------------- | ----------------- |
| `auth`          | 3100 | logowanie                                                                                          | `/api/health`     |
| `operator-auth` | 3110 | logowanie operatorów                                                                               | `/api/health`     |
| `api`           | 3200 | Core API i zadania w tle                                                                           | `/core/v1/health` |
| `tools`         | -    | jednorazowo: migracje, `pnpm oauth:seed`, `pnpm operator` i pozostałe polecenia; nigdy jako serwer | -                 |

```bash
export GITHUB_PACKAGES_TOKEN=$(gh auth token)
docker build --target api --secret id=github_packages_token,env=GITHUB_PACKAGES_TOKEN -t monorise-core-api .
node scripts/container-smoke.mjs   # próba całości, gdy zbudowane są wszystkie cztery obrazy
```

- Ustawienia są tylko w zmiennych środowiskowych z tabel poniżej. Obraz nie zawiera żadnych wartości, a kontrola stanu logowania zwraca błąd, gdy brakuje wymaganej zmiennej.
- Limity zapytań w logowaniu działają tylko z `NODE_ENV=production`: 30 prób hasła albo kodu na 10 sekund z jednego adresu (za nim bywa cała firma) i 1200 zapytań o token na minutę, bo produkt odświeża tokeny wszystkich osób z jednego adresu. Zgadywanie haseł zatrzymuje osobny [limit błędnych haseł](#limit-błędnych-haseł-adr-0024), który działa zawsze. Oba sprawdza próba obrazów.
- Kontrola stanu nie sprawdza bazy, żeby jej przerwa nie wyłączyła wszystkich serwerów naraz.
- Serwery działają jako zwykły użytkownik `node`. Core API po `SIGTERM` kończy trwające żądania i zadania w tle.
- Migracje uruchamia się osobno dla każdej bazy z adresem jej właściciela w `DATABASE_URL`: `pnpm --filter @core/db run migrate:deploy` i `pnpm --filter @core/operator-db run migrate:deploy`.
- Sekrety aplikacji losuje na serwerze infrastruktura (MonoriseInfrastructure) i podaje je aplikacji oraz poleceniom z obrazu `tools`: `CORE_OAUTH_CLIENT_SECRETS` dla `pnpm oauth:seed` (JSON `{"kivotasks-web": "<sekret>"}` z każdym klientem poufnym) i `OPERATOR_ADMIN_CLIENT_SECRET` dla `pnpm operator client`. Sekret ma od 32 do 128 znaków, a podany ponownie zastępuje poprzedni. Poza adresami lokalnymi brak tych zmiennych kończy się błędem, bo sekret zapisany w pliku zniknąłby razem z kontenerem.
- Baza na AWS przyjmuje tylko połączenia szyfrowane. Certyfikaty RDS dla Frankfurtu są w każdym obrazie w `/etc/ssl/rds.pem`, a adres bazy kończy się na `?sslmode=verify-full&sslrootcert=/etc/ssl/rds.pem`. Migracje Prismy potrzebują jeszcze `&sslaccept=strict&sslcert=/etc/ssl/rds.pem`, bo bez tego nie sprawdzają certyfikatu.
- Workflow `Containers` buduje obrazy na procesorze ARM i uruchamia próbę: pusta baza założona kontem bez superużytkownika i tylko z szyfrowaniem (jak w RDS), migracje, trzy serwery i zapytanie z tokenem maszynowym.
- Na serwery testowe kod wchodzi tylko z gałęzi `preview` (ADR-0097): przy pull requeście wydania albo po `gh workflow run deploy-preview.yml`. Kroki opisuje [README organizacji](https://github.com/Monorise-Team/.github#wdrożenia-na-serwery-testowe).

## Zmienne środowiskowe

Polecenie `pnpm setup:env` tworzy lokalne pliki `.env.local` (istniejących nie nadpisuje) ze wspólnym sekretem `CORE_DOMAIN_VERIFICATION_SECRET` dla `apps/auth` i `apps/api`.

### `apps/auth`

| Zmienna                           | Wymagana                           | Opis                                                                                                                                                                                                                                 |
| --------------------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `BETTER_AUTH_SECRET`              | tak                                | Sekret sesji i podpisów Better Auth (nigdy nie trafia do `apps/api`).                                                                                                                                                                |
| `CORE_DOMAIN_VERIFICATION_SECRET` | na prod. tak (poza prod. zalecana) | Wspólny z `apps/api` sekret HMAC-SHA256 do rekordów DNS TXT weryfikacji domen (na produkcji wymagany, po przycięciu spacji min. 32 znaki, bez fallbacku); poza produkcją `apps/auth` może wrócić do `BETTER_AUTH_SECRET`.            |
| `BETTER_AUTH_URL`                 | nie                                | Publiczny adres serwera logowania (`iss` tokenów JWT, domyślnie `http://localhost:3100`).                                                                                                                                            |
| `CORE_DATABASE_URL`               | tak                                | Połączenie PostgreSQL roli `core_app` (bez uprawnień właściciela i `BYPASSRLS`).                                                                                                                                                     |
| `CORE_TOKEN_AUDIENCE`             | nie                                | Odbiorcy tokenów JWT rozdzieleni przecinkami (domyślnie `http://localhost:3200`).                                                                                                                                                    |
| `CORE_SMTP_URL`                   | nie                                | Transport poczty (`smtp://…` albo `memory`, domyślnie `memory`).                                                                                                                                                                     |
| `CORE_MAIL_FROM`                  | nie                                | Nadawca wiadomości e-mail (domyślnie `Monorise <no-reply@monorise.studio>`).                                                                                                                                                         |
| `CORE_TRUSTED_PROXIES`            | na AWS tak                         | Sieci load balancera po przecinku (np. `10.0.0.0/20,10.0.16.0/20`). Dziennik i limity prób biorą adres dopisany przez te sieci do `X-Forwarded-For`, a pomijają to, co wpisał klient. Lokalnie puste; błędny wpis zatrzymuje serwer. |
| `CORE_ADMIN_WEB_URL`              | na prod. do trybu wsparcia         | Adres MonoriseAdmin, z którego `/support/enter` przyjmuje bilety (lokalnie `http://admin.localhost:3800`). Na produkcji bez tej zmiennej nikt nie wejdzie w trybie wsparcia (ADR-0119).                                              |
| `CORE_DEV_TRUST_DOMAINS`          | nie                                | `1` wyłącznie gdy `NODE_ENV` ma wartość `development` lub `test` — włącza potwierdzanie głównej domeny bez DNS (`trustLocally: true`).                                                                                               |

### `apps/operator-auth`

| Zmienna                    | Wymagana   | Opis                                                                                                                                           |
| -------------------------- | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `OPERATOR_AUTH_SECRET`     | tak        | Sekret sesji i ciasteczek logowania operatorów. Inny niż `BETTER_AUTH_SECRET`.                                                                 |
| `OPERATOR_AUTH_URL`        | tak        | Adres logowania operatorów, a zarazem wystawca tokenów (`iss`). Klucze dostępu działają tylko pod jego hostem. Na produkcji wymaga `https://`. |
| `OPERATORS_DATABASE_URL`   | tak        | Baza `monorise_operators`, rola `operators_app`.                                                                                               |
| `OPERATOR_TRUSTED_PROXIES` | na AWS tak | Sieci load balancera, jak `CORE_TRUSTED_PROXIES`.                                                                                              |
| `OPERATOR_TOKEN_AUDIENCE`  | tak        | Odbiorca tokenów (`aud`): administracyjne wejście Core API, lokalnie `http://localhost:3200/core/admin/v1`.                                    |

Polecenia `pnpm operator` czytają z `packages/operator-db/.env` adres właściciela tabel (`DATABASE_URL`, rola `operators_owner`) oraz `OPERATOR_AUTH_URL`, `OPERATOR_ADMIN_WEB_URL` (adres MonoriseAdmin) i `OPERATOR_TOKEN_AUDIENCE`.

### `apps/api`

| Zmienna                                 | Wymagana            | Opis                                                                                                                                                                                                                                       |
| --------------------------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `CORE_DATABASE_URL`                     | tak                 | Połączenie PostgreSQL roli `core_app` (wszystkie dane firm przez RLS).                                                                                                                                                                     |
| `CORE_DOMAIN_VERIFICATION_SECRET`       | tak                 | Wspólny z `apps/auth` sekret HMAC-SHA256 do wyliczania rekordów DNS TXT weryfikacji domen firmy (na produkcji wymagany, po przycięciu spacji min. 32 znaki).                                                                               |
| `CORE_AUTH_ISSUER`                      | tak                 | Wystawca tokenów JWT (`iss`, np. `http://localhost:3100`).                                                                                                                                                                                 |
| `CORE_AUTH_JWKS_URL`                    | tak                 | Adres kluczy publicznych JWKS serwera logowania.                                                                                                                                                                                           |
| `CORE_AUTH_URL`                         | nie                 | Adres serwera logowania do linków zaproszeń (domyślnie `CORE_AUTH_ISSUER`).                                                                                                                                                                |
| `CORE_API_AUDIENCE`                     | tak                 | Oczekiwany odbiorca tokenów JWT (`aud`, np. `http://localhost:3200`).                                                                                                                                                                      |
| `CORE_OPERATOR_AUTH_ISSUER`             | do MonoriseAdmin    | Wystawca tokenów operatorów (`OPERATOR_AUTH_URL`). Trzy zmienne operatorów ustawia się razem; bez żadnej z nich `/core/admin/v1` nie istnieje (`404`), a niepełny zestaw zatrzymuje start.                                                 |
| `CORE_OPERATOR_AUTH_JWKS_URL`           | do MonoriseAdmin    | Klucze publiczne logowania operatorów (lokalnie `http://operators.localhost:3110/api/auth/jwks`).                                                                                                                                          |
| `CORE_ADMIN_API_AUDIENCE`               | do MonoriseAdmin    | Odbiorca tokenów operatorów, ten sam co `OPERATOR_TOKEN_AUDIENCE`.                                                                                                                                                                         |
| `CORE_API_URL`                          | na prod. `https://` | Publiczny adres Core API używany do budowania linków wypisania RFC 8058 (domyślnie `CORE_API_AUDIENCE`); na produkcji wymagany jako poprawny adres `https://` bez danych logowania i parametrów zapytania.                                 |
| `CORE_SMTP_URL`                         | nie                 | Transport poczty kanału logowania dla zaproszeń (`smtp://…` albo `memory`).                                                                                                                                                                |
| `CORE_MAIL_FROM`                        | nie                 | Nadawca wiadomości kanału logowania (domyślnie `Monorise <no-reply@monorise.studio>`).                                                                                                                                                     |
| `CORE_NOTIFICATIONS_SMTP_URL`           | na prod. tak        | Osobny transport SMTP kanału powiadomień produktów (`smtp://…`, `smtps://…` albo lokalnie `memory`); na produkcji wymagany poprawny adres `smtp://`/`smtps://` (`memory` odrzucane przy starcie), poza produkcją wraca do `CORE_SMTP_URL`. |
| `CORE_NOTIFICATIONS_FROM`               | na prod. tak        | Nadawca wiadomości kanału powiadomień; na produkcji wymagany przy starcie i bez znaków CR/LF, poza produkcją wraca do `CORE_MAIL_FROM`.                                                                                                    |
| `CORE_NOTIFICATIONS_UNSUBSCRIBE_SECRET` | na prod. tak        | Sekret HMAC-SHA256 (na produkcji wymagany, po przycięciu spacji min. 32 znaki) do podpisywania tokenów jednoklikowego wypisania RFC 8058; w `development` i `test` wyprowadzany z `CORE_DOMAIN_VERIFICATION_SECRET`.                       |
| `CORE_DEV_TRUST_DOMAINS`                | nie                 | `1` wyłącznie gdy `NODE_ENV` ma wartość `development` lub `test` — włącza lokalne potwierdzanie domen (`trustLocally: true`) w `POST .../verify`.                                                                                          |
| `CORE_OUTBOX_PUBLISH_INTERVAL_MS`       | nie                 | Odstęp wysyłki zdarzeń outbox w ms (domyślnie `1000`, `0` wyłącza).                                                                                                                                                                        |
| `CORE_MAIL_OUTBOX_INTERVAL_MS`          | nie                 | Odstęp pracy workera transakcyjnej kolejki poczty (`mail_outbox`) w ms (domyślnie `1000`, `0` wyłącza).                                                                                                                                    |
| `CORE_EXPO_ACCESS_TOKEN`                | nie                 | Klucz Expo do wysyłki powiadomień na telefon (ADR-0124); bez niego Core nie wysyła push i nie zapisuje ich w kolejce.                                                                                                                      |
| `CORE_PUSH_OUTBOX_INTERVAL_MS`          | nie                 | Odstęp pracy wysyłki push (`push_outbox`) w ms (domyślnie `1000`, `0` wyłącza, np. gdy wysyła inna instancja).                                                                                                                             |
| `CORE_IDEMPOTENCY_CLEANUP_INTERVAL_MS`  | nie                 | Odstęp sprzątania wygasłych kluczy `Idempotency-Key`, nieużywanych telefonów i starej kolejki push w ms (domyślnie 1 godzina, `0` wyłącza).                                                                                                |
| `CORE_DATA_EXPORTS_INTERVAL_MS`         | nie                 | Odstęp pracy w tle przy eksportach firmy, usuwaniu firm po końcu umowy i wygasaniu dostępu serwisowego w ms (domyślnie `30000`, `0` wyłącza).                                                                                              |
| `CORE_S3_ENDPOINT`                      | nie                 | Adres S3 dla archiwów eksportu firmy (lokalnie `http://127.0.0.1:9042`; na produkcji wyłącznie `https://`).                                                                                                                                |
| `CORE_S3_REGION`                        | nie                 | Region S3 dla eksportów firmy (domyślnie `eu-central-1`).                                                                                                                                                                                  |
| `CORE_S3_BUCKET`                        | na prod. tak        | Zasobnik (bucket) na archiwa eksportu firmy i pliki faktur (lokalnie `monorise-core-exports`).                                                                                                                                             |
| `CORE_S3_FORCE_PATH_STYLE`              | nie                 | Adresowanie ścieżkowe S3 (`true` domyślnie poza produkcją dla MinIO, `false` na produkcji).                                                                                                                                                |
| `CORE_S3_ACCESS_KEY_ID`                 | nie                 | Klucz dostępu S3 (ustaw oba z sekretem albo oba zostaw puste dla domyślnego łańcucha poświadczeń).                                                                                                                                         |
| `CORE_S3_SECRET_ACCESS_KEY`             | nie                 | Sekret dostępu S3 (ustaw oba z kluczem albo oba zostaw puste dla domyślnego łańcucha poświadczeń).                                                                                                                                         |
| `CORE_TRUSTED_PROXIES`                  | na AWS tak          | To samo ustawienie co w `apps/auth`: bez niego dziennik zapisałby adres load balancera zamiast adresu osoby.                                                                                                                               |
| `CORE_STORAGE_LIMIT_BYTES`              | nie                 | Domyślny limit miejsca na pliki jednej firmy w bajtach, wspólny dla wszystkich produktów (domyślnie `10737418240`, czyli 10 GB, ADR-0121).                                                                                                 |
| `CORE_BILLING_SELLER_TAX_ID`            | nie                 | NIP Monorise, 10 cyfr (ADR-0127). Bez niego nie da się dodać faktury, bo Core nie sprawdzi sprzedawcy; błędny zatrzymuje start serwera.                                                                                                    |
| `CORE_KSEF_ALLOW_TEST`                  | nie                 | `1` pozwala na serwerze testowym dodawać faktury ze środowisk testowych KSeF. Na produkcji nie ustawiamy; poza trybem produkcyjnym są przyjmowane zawsze.                                                                                  |

## Logowanie i zmiana hasła (`apps/auth`)

Ekran logowania (`/sign-in`) pozwala zalogować się adresem e-mail i hasłem, założyć firmę (`/sign-up`) albo rozpocząć zmianę zapomnianego hasła („Nie pamiętam hasła” → `/forgot-password`).

- **Jednolita odpowiedź bez wyroczni czasowej**: formularz `/forgot-password` zawsze pokazuje ten sam komunikat niezależnie od tego, czy konto istnieje. Wiadomości logowania (potwierdzenie adresu e-mail przy rejestracji oraz reset hasła) są wysyłane od razu w tle z 3 szybkimi próbami (`0 s`, `2 s`, `5 s`, limit 30 s na próbę i krótsze limity gniazda SMTP), poza kolejką `mail_outbox` (ta służy wyłącznie do zaproszeń). Endpoint żądania resetu chroni wbudowany limit częstotliwości Better Auth.
- **Jednorazowy link i unieważnienie sesji**: link na `/reset-password?token=…` jest ważny 30 minut i działa raz. Po ustawieniu nowego hasła (12–128 znaków) kończone są wszystkie sesje Better Auth oraz tokeny dostępu i odświeżania OAuth, a telefony do powiadomień push są usuwane (`revokeUserAuthTokens`); do dziennika firmy trafia wpis `account.password_reset` (bez haseł i tokenów).

- **Konta tylko od nas**: konto powstaje przez założenie firmy (`POST /api/signup`) albo zaproszenie. Trasa biblioteki `/api/auth/sign-up/email` jest wyłączona, bo zakładałaby konto bez firmy, które zajmuje czyjś adres e-mail.

### Hasła z wycieków (ADR-0024)

Jan aktywuje konto i wpisuje hasło, którego używał w sklepie, z którego wyciekły dane. Core odmawia i prosi o inne hasło, a zaproszenie działa dalej.

- **Gdzie**: założenie firmy, aktywacja zaproszenia, nowe hasło z linku i zmiana hasła w sesji. Logowanie z hasłem ustawionym wcześniej nie jest sprawdzane.
- **Co wychodzi z serwera**: tylko 5 pierwszych znaków skrótu SHA-1 do publicznej listy [Pwned Passwords](https://haveibeenpwned.com/Passwords) (bez klucza i konta). Usługa odsyła końcówki wszystkich haseł z tym początkiem, a porównuje je Core. Hasło, adres e-mail i adres IP osoby nigdzie nie idą.
- **Awaria usługi** (błąd, 3 sekundy bez odpowiedzi): hasło przechodzi bez sprawdzenia, a w logach zostaje ostrzeżenie z powodem. Serwer logowania potrzebuje wyjścia HTTPS do `api.pwnedpasswords.com`.
- **Testy** nie pytają internetu: `test/leaked-passwords-service.ts` podstawia usługę. Kod: `src/server/leaked-passwords.ts`.

### Limit błędnych haseł (ADR-0024)

Ktoś zna adres Anny i zgaduje jej hasło z wielu komputerów. Po 10 błędnych hasłach logowanie na jej konto z nieznanych urządzeń ma przerwę do 15 minut, a Anna na swoim laptopie loguje się bez przeszkód.

- **Liczniki** są w bazie (`auth.password_attempts`), więc działają przy kilku serwerach logowania. Okno trwa 15 minut od pierwszego błędnego hasła:

  | Licznik          | Limit | Po co                                                                                    |
  | ---------------- | ----- | ---------------------------------------------------------------------------------------- |
  | konto            | 10    | wszystkie nieznane urządzenia razem, więc zmiana adresu nic nie daje                     |
  | znane urządzenie | 10    | osobno dla każdej przeglądarki, w której ta osoba już się zalogowała                     |
  | adres sieciowy   | 100   | jedno hasło sprawdzane na wielu kontach; nie liczy poprawnych haseł ani znanych urządzeń |
  | sesja            | 10    | hasło na stronie konta, gdy ktoś przejął zalogowaną przeglądarkę                         |

- **W przerwie** hasła nie sprawdzamy: poprawne i błędne dostaje `429 TOO_MANY_PASSWORD_ATTEMPTS` z `Retry-After`, a kolejne próby jej nie wydłużają. Konto, którego nie ma, liczy się i odpowiada tak samo.
- **Znane urządzenie** to podpisane ciasteczko `HttpOnly` `monorise.known_device` (rok, najwyżej 10 kont, bez adresów e-mail). Powstaje po pełnym logowaniu, także drugim krokiem i kluczem dostępu, oraz po ustawieniu nowego hasła z linku.
- **Wyjście z przerwy** na nowym urządzeniu: klucz dostępu, „Nie pamiętam hasła” albo odczekanie.
- **Dane**: klucz licznika to skrót HMAC, więc tabela nie zawiera adresów e-mail ani IP. Wygasłe wiersze usuwa logowanie. Kod: `src/server/password-attempts.ts`.

## „Twoje aplikacje” i powrót do aplikacji (ADR-0118)

Anna zaprosiła Jana i włączyła mu TimoTime. Jan ustawia hasło, loguje się i na stronie konta (`/account`) od razu widzi, z czego może korzystać.

- **„Twoje aplikacje”**: produkty z aktywnym dostępem i „Panel firmy” dla osób, które mogą otworzyć Portal. Regułę liczy `accountApps` w `@core/db`, ta sama co dla `apps` w `GET /core/v1/me`. Linki prowadzą przez logowanie aplikacji z `login_hint`, a adresy pochodzą z `@monorise-team/config/apps` (`src/server/app-links.ts`). Lista jest w środowisku lokalnym i produkcyjnym; stałych adresów podglądu jeszcze nie ma.
- **Powrót do aplikacji po aktywacji**: `/oauth2/authorize` zapamiętuje w ciasteczku `monorise-last-app` (`HttpOnly`, godzina) identyfikator klienta OAuth, z którego osoba przyszła się zalogować. Jeśli potem aktywuje zaproszenie w tej samej przeglądarce i ma dostęp do tej aplikacji, po zalogowaniu od razu jest w niej (powrót przez logowanie aplikacji), a w innym przypadku widzi „Twoje aplikacje”. Adres pochodzi wyłącznie z rejestru klientów OAuth, nigdy z żądania.

## Kilka kont w jednej przeglądarce (ADR-0116)

Anna pracuje w dwóch firmach i ma konta `anna@acme.com` i `anna@beta.com`. Loguje się na oba w jednej przeglądarce („Dodaj konto” na stronie konta albo na ekranie wyboru); każde ma własną sesję i własne ciasteczko `HttpOnly` (wtyczka wielu sesji Better Auth).

- **Najwyżej 5 kont** w jednej przeglądarce. Szóste logowanie dostaje odmowę `TOO_MANY_ACCOUNTS`; ponowne logowanie konta, które już jest w przeglądarce, przechodzi.
- **„Kontynuuj jako…” (`/select-account`)**: logowanie z produktu trafia tu, gdy w przeglądarce jest więcej niż jedno konto, gdy aplikacja wymusi wybór (`prompt=select_account`) albo gdy wskaże w `login_hint` inne konto niż aktywne. Z jednym kontem Core od razu wraca do produktu, jak wcześniej.
- **Przedłużanie sesji:** `/oauth2/authorize` przedłuża sesję przeglądarki tylko wtedy, gdy od razu wraca do produktu (`mayRefreshSession`). Inaczej wtyczka OAuth uznałaby nowe ciasteczko za świeże logowanie i pominęła `prompt=login` oraz wybór konta. Testy takich wejść wysyłają `Sec-Fetch-Mode: navigate`, jak przeglądarka; bez tego nagłówka błąd się nie pokaże.
- **`login_hint`**: wskazane konto z tej przeglądarki wybiera się samo; adres, którego nie ma w przeglądarce, trafia do formularza logowania. Podpowiedź nigdy nie loguje bez hasła.
- **Lista kont** pokazuje tylko konta, które mogą się logować (aktywne konto w firmie, która nie jest wstrzymana ani usunięta). Tokeny sesji nie trafiają do przeglądarki: wybór i wylogowanie to akcje serwera, które szukają sesji po jej identyfikatorze (`src/server/account-actions.ts`, `src/server/browser-accounts.ts`).
- **Strona konta** (`/account`): przełączanie na inne konto, „Wyloguj z tego konta” i „Wyloguj ze wszystkich kont” (np. na wspólnym komputerze).

## Drugi składnik logowania (MFA, ADR-0117)

Anna chroni konto drugim składnikiem w sekcji „Bezpieczeństwo” na stronie konta (`/account`). Po haśle logowanie prosi o kod z aplikacji, kod zapasowy albo klucz dostępu; sam klucz dostępu (odcisk palca, twarz, PIN urządzenia) loguje bez hasła i też liczy się jako MFA.

- **Aplikacja z kodami** (TOTP: 6 cyfr co 30 s, kod QR i klucz do ręcznego wpisania): działa po potwierdzeniu pierwszym kodem. Włączenie, usunięcie i nowe kody zapasowe wymagają hasła.
- **Klucze dostępu** (WebAuthn, wtyczka `@better-auth/passkey`): najwyżej 10 na konto (`TOO_MANY_PASSKEYS`), każdy z nazwą, zawsze z potwierdzeniem osoby na urządzeniu (`userVerification: required`), tylko dla adresu logowania. Pierwszy klucz włącza drugi krok logowania hasłem.
- **Kody zapasowe**: 10 jednorazowych kodów, zaszyfrowanych w bazie i pokazanych tylko raz; nowy zestaw unieważnia poprzedni.
- **Zaufane urządzenie**: „Nie pytaj o kod na tym urządzeniu przez 30 dni” (podpisane ciasteczko `HttpOnly`); zmiana hasła usuwa zaufane urządzenia.
- **Limit prób**: po 5 błędnych kodach konto ma 5 minut przerwy. Komunikaty nie zdradzają, czy konto istnieje.
- **Sesja i tokeny**: sesja ma pola `mfa` i `amr` (`pwd`, `otp`, `pop`) ustawiane tylko przy jej tworzeniu (`src/server/mfa.ts`); token Core niesie `mfa` i `amr`, a token produktu tylko `mfa`. Usunięcie ostatniej metody wyłącza MFA (gdy MFA nie jest wymagane).
- **Dziennik i e-mail**: każda zmiana trafia do dziennika firmy (`account.mfa.totp_enabled`, `totp_removed`, `passkey_added`, `passkey_removed`, `backup_codes_regenerated`, `disabled`, bez sekretów) i wysyła e-mail do osoby.

### Kto musi mieć MFA

Drugi składnik jest obowiązkowy dla (`accountMfaRequirement` w `@core/db`, kolejność powodów):

1. **Ownera** firmy (`OWNER`);
2. **wszystkich w firmie**, gdy firma włączy `Organization.mfaRequiredForAll` (`ORGANIZATION`);
3. **osoby z aktywną rolą** (w dowolnym zakresie, bez zarchiwizowanych, wygasłych i przyszłych przypisań), która ma uprawnienie z `requiresMfa` (`PERMISSION`). Core oznacza tak wszystkie `core.*` poza odczytem (`core.audit.read` i `core.billing.read`); produkt oznacza swoje uprawnienia polem `mfa: true` w manifeście (`PUT /core/v1/products/{productKey}/permissions`), np. dane wrażliwe w HiraHR.

Jak to działa:

- **Ekran „Zabezpiecz konto”** (`/secure-account`): po zalogowaniu Anna, Owner firmy Acme, bez drugiego składnika trafia tu zamiast do produktu (`postLogin` dostawcy OAuth) albo na stronę konta. Dodaje aplikację z kodami albo klucz dostępu, zapisuje kody zapasowe i „Kontynuuj” wraca do produktu. Ekranu nie da się pominąć: Core sprawdza wymóg jeszcze raz przy „Kontynuuj”, przy wydaniu kodu i przy wymianie na token. Gdy konto ma już MFA, ale sesja powstała bez niego (np. sprzed włączenia), ekran prosi o ponowne zalogowanie.
- **Odświeżanie tokenów**: gdy osoba bez MFA w sesji musi mieć MFA (np. firma właśnie włączyła wymóg), `POST /api/auth/oauth2/token` dla `authorization_code` i `refresh_token` zwraca `400 invalid_grant` z `error_description: mfa_required`; produkt wylogowuje i odsyła do logowania.
- **Rodzina tokenów z MFA**: kod wydany sesji z MFA dostaje wewnętrzny znacznik (`referenceId = "mfa"`), który przechodzi na każdy odświeżony token, więc token z `offline_access` zachowuje `mfa: true` także po wygaśnięciu sesji logowania. Produkty go nie widzą.
- **Ostatnia metoda**: osoba, która musi mieć MFA, nie usunie ostatniej metody (najpierw dodaje inną). Ścieżki wtyczek zmieniające MFA bez hasła i dziennika (`/two-factor/disable`, `/passkey/delete-passkey`, `/passkey/update-passkey`) są wyłączone (`disabledPaths`); zmiany idą tylko przez akcje serwera strony konta.

### Administracja MFA w Core API

- **„Wymagaj MFA od wszystkich”**: `PUT /core/v1/organization/mfa-requirement` z `{ "requiredForAll": true }` zmienia tylko Owner (nawet `core.organization.manage` nie wystarcza). Stan widać w `GET /core/v1/organization` (`mfaRequiredForAll`), a zmiana trafia do dziennika (`organization.mfa_requirement.changed`). Działa od razu: najbliższe odświeżenie tokenu produktu osoby bez MFA w sesji dostaje `mfa_required`.
- **Reset MFA osoby**: Jan zgubił telefon i kody zapasowe, więc Anna wywołuje `POST /core/v1/employees/{employeeId}/mfa/reset` (`Idempotency-Key`). Core usuwa aplikację z kodami, kody zapasowe, klucze dostępu i zaufane urządzenia, wyłącza drugi krok logowania, kończy sesje i cofa tokeny OAuth (`resetAccountMfa` w `@core/db`), zapisuje `account.mfa.reset` w dzienniku i po zatwierdzeniu transakcji wysyła Janowi e-mail z kategorii `security`. Wymaga Ownera albo `core.employees.manage` w zakresie tej osoby (jej jednostka, przodek albo cała firma); nie da się zresetować MFA sobie ani Ownerowi (to robi zespół Monorise, patrz „Wejście administracyjne”).
- **Stan MFA na liście pracowników**: `GET /core/v1/employees` zwraca `mfa: { enabled, required }` tylko dla pracowników, którymi wywołujący może zarządzać (te same zasady co przy resecie); dla pozostałych i dla pracowników bez konta `mfa: null`. `required` liczy jedno zapytanie na stronę (`mfaRequiredAccountIds`).

Ekrany są w Portalu (przełącznik, kolumna „MFA”, „Zresetuj MFA”), a produkty oznaczają wrażliwe uprawnienia `mfa: true` (ADR-0117).

## Logowanie telefonu kodem QR (ADR-0126)

Anna pracuje na komputerze i chce mieć TimoTime na nowym telefonie. Na stronie konta wybiera „Zaloguj telefon”, wpisuje hasło i skanuje kod w aplikacji. Telefon pokazuje 47, Anna wpisuje 47 na komputerze i na telefonie wybiera „Kontynuuj”.

- **Tylko w jedną stronę**: kod powstaje na zalogowanym komputerze i loguje na konto tej osoby. Cudzy, podsunięty kod nie da więc nikomu dostępu do konta Anny.
- **Potwierdzenie przed kodem** (`src/server/qr-confirmation.ts`): hasło, na koncie z MFA razem z kodem z aplikacji, albo klucz dostępu. Zaufane urządzenie i kody zapasowe nie wystarczą. Hasło i kod mają wspólny limit 10 prób w 15 minut.
- **Kody** (`auth.qr_sign_ins`, `src/server/qr-sign-in.ts`): jeden na konto, najwyżej 10 na godzinę. Każdy krok (zeskanowanie, numer, „Kontynuuj”) trwa najwyżej 2 minuty i jest jednym zapytaniem z warunkiem, więc dwa telefony naraz nie użyją jednego kodu. W bazie są tylko skróty kodu i klucza telefonu. Jeden błędny numer, nowy kod, zamknięcie okna albo wylogowanie komputera unieważnia kod.
- **Umowa z aplikacją**: kod QR to `<adres logowania>/qr#<kod>`. Aplikacja sprawdza adres i otwiera zwykłe `/oauth2/authorize` z PKCE, `prompt=login` i dopiskiem `#qr=<kod>`. Część po `#` zostaje w przeglądarce, więc kod nie trafia do logów. Działa tylko dla klientów `*-mobile`.
- **Sesja telefonu** jest osobna i ma `mfa` oraz `amr` z potwierdzenia na komputerze. Konto, które musi mieć MFA, a potwierdziło się samym hasłem, trafia na „Zabezpiecz konto”. Nazwisko i firmę telefon poznaje dopiero po dobrym numerze.
- **Dziennik i e-mail**: `account.qr_sign_in.approved` i `account.qr_sign_in.rejected` z aplikacją i rodzajem telefonu, bez kodu i numeru, oraz e-mail „Zalogowano telefon na Twoje konto Monorise”.
- **Zwykły aparat** otwiera stronę `/qr`, która nie loguje, tylko mówi, żeby zeskanować kod w aplikacji.

## Logowanie produktów przez Core

Produkty logują użytkowników przez Core w OAuth 2.1 (kod autoryzacji z PKCE). Przykład: Anna otwiera AvenMail, trafia na ekran logowania Core, a po zalogowaniu wraca do AvenMail z kodem, który serwer AvenMail wymienia na token dla swojego API.

Lokalnie aplikacje Monorise rejestruje polecenie:

```bash
pnpm oauth:seed     # klienci OAuth AvenMail, TimoTime, KivoTasks, HiraHR, FynraFinance i MonorisePortal, ich API oraz wpisy w rejestrze produktów
```

Sekrety nowych klientów poufnych (serwery AvenMail, TimoTime, KivoTasks, HiraHR, FynraFinance i MonorisePortal) trafiają do `apps/auth/.data/oauth-clients.json`, poza repozytorium; w bazie zostaje tylko ich skrót. Ponowne uruchomienie niczego nie psuje i nie zmienia istniejących sekretów.

| Klient             | Rodzaj                       | Powrót po zalogowaniu                                                                            |
| ------------------ | ---------------------------- | ------------------------------------------------------------------------------------------------ |
| `avenmail-web`     | poufny (serwer AvenMail)     | `http://aven-mail.localhost:3000/api/auth/callback`                                              |
| `avenmail-desktop` | publiczny (Tauri)            | `http://127.0.0.1/oauth/callback` (dowolny port, RFC 8252)                                       |
| `avenmail-mobile`  | publiczny (Expo)             | `avenmail://oauth/callback`, lokalnie też `exp://127.0.0.1:8081/--/oauth/callback` (Expo Go)     |
| `timotime-web`     | poufny (serwer TimoTime)     | `http://timo-time.localhost:3300/api/auth/callback`                                              |
| `kivotasks-web`    | poufny (serwer KivoTasks)    | `http://kivotasks.localhost:3500/api/auth/callback`                                              |
| `kivotasks-mobile` | publiczny (Expo)             | `kivotasks://oauth/callback`, lokalnie też `exp://127.0.0.1:8081/--/oauth/callback` (Expo Go)    |
| `hirahr-web`       | poufny (serwer HiraHR)       | `http://hirahr.localhost:3600/api/auth/callback`                                                 |
| `fynrafinance-web` | poufny (serwer FynraFinance) | `http://fynrafinance.localhost:3700/api/auth/callback`                                           |
| `timotime-mobile`  | publiczny (Expo)             | `timotime://oauth/callback`, lokalnie też `exp://127.0.0.1:8081/--/oauth/callback` (Expo Go)     |
| `monorise-portal`  | poufny (serwer Portalu)      | `http://portal.localhost:3400/api/auth/callback` (zmienna `CORE_PORTAL_WEB_URL`); tylko Core API |

**Logowanie z telefonu (ADR-0124):** aplikację na telefon Core poznaje po kliencie publicznym, który wraca własnym adresem (`isPhoneClient` w `apps/auth/src/server/return-to-product.ts`). Ekran logowania nie pokazuje wtedy „Załóż konto firmy”, a po wysłaniu linku do zmiany hasła zamiast odnośnika do logowania podpowiada powrót do aplikacji. Przykład: Jan w KivoTasks na telefonie widzi samo logowanie, a Anna w przeglądarce dalej może założyć firmę.

Token dostępu jest ważny 5 minut, a token odświeżania (zakres `offline_access`) 30 dni. Token odświeżania jest jednorazowy: przez 20 sekund po użyciu ten sam stary token dostaje tę samą odpowiedź (dwa żądania przeglądarki naraz), a później jego ponowne użycie unieważnia wszystkie tokeny tej osoby w tej aplikacji. Nieaktywne konto albo wstrzymana firma dostaje przy odświeżaniu odmowę `invalid_grant`, więc aplikacja kończy sesję. Rejestrowanie aplikacji przez HTTP jest wyłączone. Poufni klienci produktów (`avenmail-web`, `timotime-web`, `kivotasks-web`, `hirahr-web`, `fynrafinance-web`) mogą dodatkowo pobierać 5-minutowy token maszynowy (`grant_type=client_credentials`) z zakresami `core:permissions.register`, `core:permissions.read`, `core:directory.read` oraz `core:events.read` dla zasobu Core API, a klienci produktów korzystających z modułu powiadomień (`timotime-web`, `kivotasks-web`) dodatkowo z zakresem `core:notifications.send`; klienci publiczni nigdy nie dostają tego grantu, a przepływ użytkownika w przeglądarce nie przyjmuje tych zakresów.

## Struktura firmy i Owner (etap 1 dziedziny Core)

Każda firma ma jednego Ownera (`Organization.ownerAccountId`, ustawianego przy samorejestracji; `GET /core/v1/me` zwraca `account.isOwner`). Drzewo jednostek organizacyjnych (`OrganizationUnit`: `BRANCH`, `DEPARTMENT`, `TEAM`) i przypisania pracowników (`UnitMembership`: `MEMBER`, `LEADER`) są chronione przez RLS, klucze złożone wewnątrz firmy i wyzwalacz blokujący cykle.

Dostępne endpointy Core API (`/core/v1`):

- `GET /core/v1/me`, `GET /core/v1/organization`, `PATCH /core/v1/organization` — konto (z `isOwner`), pracownik (z `workSchedule` oraz wyliczonym `effectiveWorkSchedule`), aplikacje do przełącznika aplikacji (`apps.products`: klucze produktów z aktywnym dostępem firmy i konta, Owner widzi wszystkie produkty firmy; `apps.portal`: Owner albo choć jedno uprawnienie `core.*`, ADR-0118) oraz odczyt i zmiana nazwy, strefy czasowej firmy (`timeZone`, domyślnie `Europe/Warsaw`, walidowana jako poprawna strefa IANA) i domyślnego harmonogramu pracy firmy (`defaultWorkSchedule`, opcjonalny obiekt JSONB albo `null`; wymaga `core.organization.manage` w zakresie `ORGANIZATION` albo Ownera),
- `POST /core/v1/organization/domains`, `POST /core/v1/organization/domains/{domainId}/verify`, `PUT /core/v1/organization/domains/{domainId}/primary`, `DELETE /core/v1/organization/domains/{domainId}` — zarządzanie domenami e-mail firmy (limit 20 domen, weryfikacja DNS TXT lub lokalne `trustLocally`, atomowa zmiana głównej domeny, blokada usunięcia głównej, ostatniej zweryfikowanej i używanej domeny; wymaga `core.organization.manage` w zakresie `ORGANIZATION` albo Ownera; w `GET /core/v1/organization` oraz na stronie `/account` w `apps/auth` instrukcje DNS TXT dla domen `PENDING`/`FAILED` widzą wyłącznie konta z tym uprawnieniem albo Owner; `POST /api/organization/domain/verify` w `apps/auth` egzekwuje te same uprawnienia).
- `GET /core/v1/organization/calendar?year=YYYY`, `POST /core/v1/organization/days-off`, `DELETE /core/v1/organization/days-off/{dayOffId}` — wspólny kalendarz dni wolnych firmy (ADR-0107): łączy polskie święta ustawowe (`polishPublicHolidays` w `@core/contracts`, w tym Wigilię od 2025 roku i święta ruchome od Wielkanocy) z dniami wolnymi wyznaczonymi przez firmę (`organization_days_off` z RLS) oraz zwraca `weekendHolidays` (święta ustawowe wypadające w sobotę, podpowiedź z art. 130 § 2 KP dla Portalu). Odczyt dostępny dla każdego aktywnego pracownika firmy; dodawanie (`Idempotency-Key`, `409` przy duplikacie daty) i usuwanie wymaga `core.organization.manage` w zakresie `ORGANIZATION` albo Ownera, zapisuje wpis w dzienniku (`organization.day_off.created` / `organization.day_off.deleted`), podbija `organizations.version` i publikuje zdarzenie `organization.calendar.updated` z `{ year }`.
  - **Zasada „wygrywa weryfikacja”**: wiele firm może mieć tę samą domenę jako niezweryfikowane roszczenie (`PENDING`/`FAILED`, unikalne w obrębie jednej firmy), natomiast globalnie unikalna jest wyłącznie domena `VERIFIED`. Kto pierwszy udowodni rekord DNS TXT, przejmuje domenę, a funkcja bazy `organization_domains_release_competing_claims` (`SECURITY DEFINER`, `core_lookup`) usuwa w tej samej transakcji niezweryfikowane, niegłówne roszczenia innych firm. Wyjątek: niezweryfikowana **główna** domena innej firmy (samorejestracja w toku) nie jest usuwana po cichu — przy późniejszej próbie weryfikacji tamta firma dostaje wyraźny błąd `409 CONFLICT`. Każde rozpoznanie właściciela domeny (`domain_owner`, samorejestracja, zaproszenia, `workEmail`, CLI) uznaje wyłącznie domeny `VERIFIED`. Potwierdzenie głównej domeny lub ustawienie zweryfikowanej domeny jako głównej w Core API przenosi firmę z `PENDING_VERIFICATION` do `ACTIVE` z wpisem audytu `organization.activated` (nigdy nie odblokowuje `SUSPENDED` ani `OFFBOARDING`). Przy zmianie `CORE_DOMAIN_VERIFICATION_SECRET` sprawdzanie rekordu TXT akceptuje zarówno zapisany skrót (`verificationTokenHash`), jak i wartość wyliczoną z bieżącego sekretu. Darmowe skrzynki pocztowe oraz ich subdomeny (np. `gmail.com`, `mail.gmail.com`, `pm.me`, `tuta.com`, `tutanota.com`, `wp.pl`, `onet.pl`) są odrzucane zarówno przy rejestracji, jak i przy dodawaniu domeny.
- `GET /core/v1/employees`, `POST /core/v1/employees`, `PATCH /core/v1/employees/{employeeId}`, `POST /core/v1/employees/{employeeId}/deactivate`, `POST /core/v1/employees/{employeeId}/reactivate`, `POST /core/v1/employees/{employeeId}/mfa/reset` — stronicowana lista (ze stanem MFA dla osób, które mogą zarządzać pracownikiem), dodawanie, edycja danych (w tym harmonogramu pracy `workSchedule`, z weryfikacją domeny `workEmail` i synchronizacją nazwy konta logowania), wyłączanie i przywracanie kont logowania pracowników (z natychmiastowym usunięciem sesji i tokenów OAuth oraz zachowaniem przypisań ról i `AppAccess`) oraz reset MFA (ADR-0117, opis wyżej).
  - **Harmonogram pracy (`Employee.workSchedule`, `Organization.defaultWorkSchedule`) i strefa czasowa firmy (`Organization.timeZone`)**:
    - `Employee.workSchedule` i `Organization.defaultWorkSchedule` to opcjonalne obiekty JSONB (domyślnie `null` = nieustawiony), w których kluczami są dni tygodnia ISO (`"1"` = poniedziałek, …, `"7"` = niedziela), a wartościami liczby całkowite minut pracy `0–1440`; brak klucza oznacza dzień wolny (np. Anna pełny etat: `{"1":480,"2":480,"3":480,"4":480,"5":480}`, Jan 12 h/tydz.: `{"1":240,"2":240,"3":240}`). Poprawność pilnują jednocześnie schemat Zod `WorkSchedule` oraz ograniczenia `CHECK` bazy (`employees_workSchedule_valid`, `organizations_defaultWorkSchedule_valid`). Wymiar etatu (`FTE = suma minut / 2400`) nie jest zapisywany w bazie — wyliczają go pomocniki `workScheduleWeeklyMinutes` i `workScheduleFte` z `@core/contracts`. Efektywny harmonogram pracownika wyznacza pomocnik `effectiveWorkSchedule(employeeSchedule, organizationDefault)` (indywidualny harmonogram pracownika, gdy jest ustawiony, inaczej domyślny harmonogram firmy, inaczej `null`) i jest zwracany w `GET /core/v1/me` oraz w katalogu produktu (`effectiveWorkSchedule` obok surowego `workSchedule`).
    - `Organization.timeZone` to wymagany tekst IANA (`NOT NULL DEFAULT 'Europe/Warsaw'`, walidowany w `@core/contracts` schematem `TimeZone` opartym o `Intl.supportedValuesOf('timeZone')` i `Intl.DateTimeFormat`, odrzucającym stałe przesunięcia typu `+02:00` i skróty typu `EST`). Zmiany trafiają do istniejących wpisów audytu `employee.updated` i `organization.updated`.
- `GET /core/v1/units`, `POST /core/v1/units`, `PATCH /core/v1/units/{unitId}` — stronicowane drzewo jednostek (filtrowanie `?status=`, zmiana nazwy, przenoszenie z kontrolą cykli, archiwizacja bez aktywnych dzieci),
- `GET /core/v1/units/{unitId}/members`, `PUT /core/v1/units/{unitId}/members/{employeeId}`, `DELETE /core/v1/units/{unitId}/members/{employeeId}` — stronicowani członkowie jednostek.

Endpointy listowe (`/employees`, `/data-requests`, `/invitations`, `/units`, `/units/{unitId}/members`, `/permissions`, `/roles`, `/role-assignments`, `/entitlements`, `/app-access`, `/support-access`, `/audit-log`) przyjmują parametry `?limit=` (1–100, domyślnie 50) i `?cursor=` oraz zwracają `meta.nextCursor` (`null` na ostatniej stronie). Odczyty (poza zaproszeniami, dziennikiem zdarzeń oraz filtrowaniem widoczności przypisań i dostępu do aplikacji) działają dla każdego aktywnego konta firmy; operacje zapisu wymagają odpowiednich uprawnień `core.*` w wymaganym zakresie albo roli Ownera.

Operacje tworzące (`POST`) przyjmują opcjonalny nagłówek `Idempotency-Key` (1–255 drukowalnych znaków ASCII, ważny 24 godziny, izolowany per firma i wywołujący w tabeli `idempotency_keys` z RLS): powtórzone żądanie z tym samym kluczem i treścią zwraca zapisaną odpowiedź z nagłówkiem `Idempotency-Replayed: true` bez powtarzania zapisu ani efektów ubocznych (np. wysyłki e-maila), a użycie tego samego klucza z inną treścią zwraca `409 CONFLICT`; nieprawidłowy nagłówek zwraca `400 VALIDATION_FAILED`, a odpowiedzi błędów nie są zapisywane. Wygasłe klucze usuwa okresowo funkcja bazy `idempotency_keys_cleanup_expired` (`CORE_IDEMPOTENCY_CLEANUP_INTERVAL_MS`, domyślnie co godzinę, `0` wyłącza).

## Zaproszenia pracowników (konto `INVITED` i aktywacja)

Konta pracowników powstają wyłącznie z zaproszenia (ADR-0021). Adres e-mail musi należeć do zweryfikowanej domeny firmy (`OrganizationDomain.status = VERIFIED`); darmowe skrzynki pocztowe (ADR-0019) i zajęte adresy są odrzucane (`422` / `409` bez zdradzania innych firm).

- **Tworzenie zaproszenia (`POST /core/v1/invitations`)**: wymaga roli Ownera albo uprawnienia `core.employees.manage` w zakresie całej firmy (`ORGANIZATION`). Przyjmuje `{ email, firstName?, lastName?, employeeId? }` (bez `employeeId` tworzy pracownika z `workEmail = email`; z `employeeId` wymaga pracownika firmy bez konta). Opcjonalnie w tej samej transakcji (ADR-0118) przyjmuje `unitIds` (członkostwo `MEMBER`, wymaga `core.structure.manage` dla jednostki), `workSchedule` (wymiar pracy pracownika), `apps` (dostęp do aplikacji, wymaga `core.app_access.manage` w zakresie jednostek pracownika) i `roleAssignments` (`roleId`, zakres `ORGANIZATION` albo `UNIT`; wymaga `core.roles.assign` i reguły delegowania). Sekcje używają tych samych funkcji, zdarzeń i wpisów dziennika co osobne operacje; błąd którejś wycofuje całe zaproszenie, a `details[].field` wskazuje sekcję (np. `403 PERMISSION_DENIED` z polem `apps`). E-mail z zaproszeniem wymienia aplikacje włączone kontu w chwili wysyłki. Tworzy konto logowania bez hasła (`emailVerified = false`), konto firmy w statusie `INVITED`, zaproszenie `PENDING` ważne 7 dni (w bazie wyłącznie skrót SHA-256 losowego tokenu, co najwyżej jedno zaproszenie `PENDING` na konto) oraz wpis w transakcyjnej kolejce poczty `mail_outbox` (`PENDING`). Wiadomość e-mail nie jest wysyłana w trakcie transakcji bazy — wysyła ją dopiero worker po `COMMIT` (generując jednorazowy token z linkiem `${CORE_AUTH_URL}/invite?token=<token>` w chwili wysyłki), dzięki czemu awaria SMTP nie wycofuje zaproszenia i żaden link nie opuszcza serwera przed zatwierdzeniem transakcji. Token nigdy nie jest zwracany w odpowiedzi API ani zapisywany w bazie czy dzienniku zdarzeń.
- **Transakcyjna kolejka poczty (`mail_outbox`, `CORE_MAIL_OUTBOX_INTERVAL_MS`)**:
  - Tabela `mail_outbox` (chroniona przez RLS, z częściowym indeksem `mail_outbox_pending_claim_idx` wyłącznie dla wierszy `PENDING`) obsługuje rodzaje `INVITATION` (złożony FK do `invitations`) oraz `NOTIFICATION` (złożony FK do `notifications`, z ograniczeniem `CHECK` pilnującym dokładnie jednej referencji zgodnej z `kind`) i przechowuje wyłącznie referencję do zasobu (nigdy treści wiadomości ani jawnego tokenu). Worker Core API uruchamia się domyślnie co `1000` ms (`CORE_MAIL_OUTBOX_INTERVAL_MS`, `0` wyłącza) i jest budzony natychmiast po zatwierdzeniu utworzenia lub ponowienia zaproszenia albo zakolejkowania powiadomienia.
  - Zadania pobiera atomowo funkcja bazy `mail_outbox_claim` (`SECURITY DEFINER`, `core_lookup`, `FOR UPDATE SKIP LOCKED`, zawsze według zegara bazy `now()`, dzierżawa 90 s odnawiana na starcie każdego zadania). Pojedyncze `sendMail()` ma twardy limit czasu całkowitego 30 s (`MAIL_SEND_DEADLINE_MS`) oraz krótsze limity gniazda (`SMTP_TIMEOUTS`), a każda zmiana wiersza jest ogrodzona warunkiem `status = 'PENDING' AND attempts = job.attempts`, więc spóźniony worker po wygaśnięciu dzierżawy nie nadpisze nowszej próby. Przy chwilowym błędzie SMTP worker ponawia wysyłkę z wykładniczym opóźnieniem `30 s × 2^(attempts − 1)` (maksymalnie 1 godzina) do 8 prób, po czym oznacza zadanie jako `FAILED` (wewnętrzny komunikat błędu `lastError` ma zanonimizowane dane logowania z URL i wartości `token=`, jest przycinany do 500 znaków i nigdy nie trafia do API). Dostarczanie ma semantykę _at-least-once_: po wygaśnięciu dzierżawy kolejna próba generuje nowy token (unieważniając poprzedni link).
  - Odpowiedzi zaproszeń (`GET /core/v1/invitations`, utworzenie i ponowienie) zawierają pole `delivery`: `{ status, attempts, lastAttemptAt, sentAt }` z najnowszego zadania tego zaproszenia (`status: null` dla starszych zaproszeń bez wpisu w kolejce).
  - Raz na godzinę worker porcjowo sprząta zadania starsze niż 30 dni (według `now()` bazy) funkcją `mail_outbox_cleanup` (`SECURITY DEFINER`, `core_lookup`): usuwa stare `SENT`, `CANCELLED` oraz zastąpione nowszym zadaniem `FAILED` (dzięki czemu `delivery` nigdy nie cofa się z `SENT` do `FAILED`), zachowując jedyne/najnowsze `FAILED` do diagnostyki.
- **Lista, ponowne wysłanie i cofnięcie**:
  - `GET /core/v1/invitations` (`?status=`, `?limit=`, `?cursor=`) — lista zaproszeń firmy wraz z `delivery` (wymaga `core.employees.manage` w zakresie `ORGANIZATION` lub Ownera); wygasłe wiersze `PENDING` są raportowane jako `EXPIRED`,
  - `POST /core/v1/invitations/{invitationId}/resend` — ponowne wysłanie zaproszenia w statusie `PENDING`, `EXPIRED` lub `REVOKED` (dopóki konto ma status `INVITED`); natychmiast unieważnia poprzedni link (nowy losowy skrót w bazie), ustawia nowy 7-dniowy termin ważności i status `PENDING`, anuluje poprzednie oczekujące zadania w `mail_outbox` (`CANCELLED`) i kolejkuje nową wysyłkę,
  - `DELETE /core/v1/invitations/{invitationId}` — cofa oczekujące zaproszenie (`PENDING` → `REVOKED`, `204`) i anuluje jego oczekujące zadania w `mail_outbox` (`CANCELLED`); konto pozostaje w statusie `INVITED`, a zaproszenie można później wysłać ponownie przez `/resend`.
- **Aktywacja konta (`apps/auth`)**: strona `/invite?token=<token>` wyszukuje firmę i zaproszenie przez wąską funkcję bazy `invitation_by_token_hash` (SECURITY DEFINER, zwraca wyłącznie `organization_id` i `invitation_id`), pokazuje nazwę firmy, adres e-mail i formularz ustawienia hasła (12–128 znaków, nie z [wycieku](#hasła-z-wycieków-adr-0024), ADR-0024). Nieznane, wygasłe (oznaczane jako `EXPIRED`), cofnięte lub zużyte linki pokazują jednolity komunikat bez zdradzania szczegółów. `POST /api/invitations/accept` w jednej transakcji zapisuje hasło (hashowane mechanizmem Better Auth), ustawia `emailVerified = true`, zmienia konto na `ACTIVE`, zaproszenie na `ACCEPTED` (`acceptedAt`), zapisuje wpis audytu `invitation.accepted` i przekierowuje na `/sign-in` bez automatycznego logowania. Po zalogowaniu osoba widzi „Twoje aplikacje” albo wraca do aplikacji, z której przyszła (ADR-0118). Konto `INVITED` nie może się zalogować przed aktywacją.
- **CLI dla pilotażu i testów lokalnych** (aktor `SYSTEM`, `metadata.source = "cli"`, `invitedByAccountId = null`):

```bash
pnpm invitation:create -- --organization acme.com --email jan@acme.com --first-name Jan --last-name Kowalski
```

Polecenie tworzy zaproszenie (zapisując zadanie w `mail_outbox`) i od razu dostarcza je w tym samym procesie na skonfigurowany serwer SMTP (`CORE_SMTP_URL`, lokalnie Mailpit pod `http://localhost:8125`). Wyłącznie gdy `CORE_SMTP_URL` ma wartość `memory` albo wskazuje na `localhost` i wysyłka się powiodła, polecenie dodatkowo wypisuje link aktywacyjny na standardowe wyjście.

## Moduł powiadomień (ADR-0048, etap 1)

Wszystkie automatyczne wiadomości e-mail produktów Monorise przechodzą przez jeden wspólny moduł powiadomień Core. Produkty zlecają jedynie powiadomienie, a Core sprawdza uprawnienia i ustawienia odbiorcy, renderuje jeden spójny układ (tekst i HTML z kodowaniem wszystkich danych produktu) i wysyła wiadomość osobnym kanałem poczty (`CORE_NOTIFICATIONS_SMTP_URL`, `CORE_NOTIFICATIONS_FROM`), dzięki czemu problemy z przypomnieniami nigdy nie wpływają na e-maile logowania.

- **Stały katalog kategorii (`@core/contracts`, `NOTIFICATION_CATEGORIES`)**:
  - `security`, `account` — kanał `login`, obowiązkowe (`optional = false`, nie można ich wyłączyć, produkty nie mogą ich zlecać),
  - `billing` („Limity i rozliczenia”) — wysyła ją sam Core (nadawca „Monorise”) do Ownera i osób z uprawnieniem w zakresie całej firmy: ostrzeżenia o miejscu na pliki (ADR-0121) przy `core.organization.manage`, a nowe faktury (ADR-0127) przy `core.billing.read`. Tylko te osoby widzą ją w ustawieniach. Owner nie może jej wyłączyć, a jego e-mail nie ma linku wypisania,
  - `timotime.reminders` (produkt `timotime`) oraz `kivotasks.assignments` (produkt `kivotasks`) — kanał `notifications`, opcjonalne (`optional = true`, domyślnie włączone; brak wiersza w `notification_preferences` oznacza `enabled = true`).
- **Tabele z RLS (`ENABLE` + `FORCE`)**:
  - `notifications` — historia powiadomień (`QUEUED | SENT | SKIPPED | FAILED`, opcjonalny `skipReason`: `PREFERENCE_OFF | NO_ACCESS`, złożony klucz unikalny `(organizationId, id)` dla klucza obcego z `mail_outbox`, bez `DELETE` dla `core_app`),
  - `notification_preferences` — ustawienia kont w firmie dla `(organizationId, accountId, category, channel)` (`EMAIL` i `PUSH`) ze złożonym kluczem obcym do `accounts(organizationId, id)`.
- **Endpointy Core API (`/core/v1`)**:
  - `POST /core/v1/organizations/{organizationId}/notifications` — maszynowy endpoint produktu (`client_credentials`, zakres `core:notifications.send`, obsługa `Idempotency-Key`). Weryfikuje własność kategorii przez produkt klienta (`403`), aktywny status firmy (firmy `SUSPENDED` i `DELETED` dostają `403`) oraz aktywny `Entitlement` firmy (`403`), a także origin `actionUrl` zgodny z `uri` klienta OAuth (`422`; odrzuca białe znaki, znaki sterujące i ukośniki odwrotne, wymaga `https:` poza lokalnym `http:`, zapisuje i renderuje zkanonizowany `URL.href`). Gdy odbiorca nie jest aktywnym pracownikiem firmy z aktywnym kontem i dostępem do produktu (Owner albo aktywny `AppAccess`), zwraca `202` ze statusem `SKIPPED` i powodem `NO_ACCESS` (bez zdradzania szczegółów); wyłączona kategoria daje `202` `SKIPPED` / `PREFERENCE_OFF`; w przeciwnym razie zapisuje `notifications` (`QUEUED`) i zadanie `mail_outbox` (`NOTIFICATION`) w jednej transakcji i odpowiada `202 { id, status, skipReason }`.
  - `GET /core/v1/me/notification-preferences` — kategorie kanału `login` (zawsze włączone, nieopcjonalne) oraz kategorie produktów, do których bieżąca firma ma aktywny `Entitlement`, z bieżącym stanem `enabled` (e-mail) i `pushEnabled` (telefon, `null` bez powiadomień push).
  - `PUT /core/v1/me/notification-preferences/{category}` (`{ enabled?, pushEnabled? }`, co najmniej jedno) — przełącza opcjonalną kategorię osobno dla e-maila i telefonu i dopisuje wpis audytu `notification.preference_changed` wyłącznie przy faktycznej zmianie wartości; dla kategorii obowiązkowych (`security`, `account`) i nieznanych zwraca `422 VALIDATION_FAILED`.
  - `GET /core/v1/notifications/unsubscribe/{token}` — publiczna strona HTML potwierdzenia wypisania otwierana z linku w stopce wiadomości (bez zmiany stanu na `GET`, żeby skanery linków nie wyłączały powiadomień); pokazuje nazwę kategorii i firmy oraz przycisk „Wyłącz powiadomienia” w formularzu wysyłającym `POST` na ten sam adres z `List-Unsubscribe=One-Click`. Nieprawidłowy, zmanipulowany albo nieaktywny link zwraca neutralną stronę HTML ze statusem `404` („Ten link jest nieaktualny.”). Wszystkie odpowiedzi HTML ustawiają restrykcyjne nagłówki (`Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; form-action 'self'`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Cache-Control: no-store`).
  - `POST /core/v1/notifications/unsubscribe/{token}` — publiczne jednoklikowe wypisanie (RFC 8058; przyjmuje `application/x-www-form-urlencoded` i `multipart/form-data` do 16 KiB oraz puste żądania; nieobsługiwany `Content-Type` daje `422`). Token to `base64url(payload)` + HMAC-SHA256 z `CORE_NOTIFICATIONS_UNSUBSCRIBE_SECRET` porównywany w stałym czasie (`timingSafeEqual`); błędny, zmanipulowany albo należący do nieaktywnego konta token zwraca `404`. Wyłącza kategorię na kanale `EMAIL` (bezpiecznie przy równoczesnych kliknięciach), zapisuje wpis audytu `notification.preference_changed` tylko przy zmianie i odpowiada HTML dla przeglądarki (`Accept: text/html`) albo JSON dla klientów jednoklikowych. Tokeny wypisania są cenzurowane w logach HTTP i komunikatach `mail_outbox.lastError`.
- **Dostarczanie przez worker `mail_outbox`**: w chwili wysyłki worker ponownie sprawdza status firmy (`SUSPENDED`/`DELETED` → `SKIPPED`/`NO_ACCESS`), dostęp i preferencję odbiorcy (wyłączona kategoria zamyka zadanie jako `CANCELLED` i oznacza powiadomienie `SKIPPED` / `PREFERENCE_OFF` bez wysyłki), dołącza nagłówki `List-Unsubscribe` i `List-Unsubscribe-Post: List-Unsubscribe=One-Click`, ponawia z tym samym backoffem, dzierżawą i limitem 8 prób co zaproszenia, oznaczając powiadomienie jako `SENT` (z `sentAt`) po sukcesie albo `FAILED` po ostatniej nieudanej próbie.

## Telefony do powiadomień push (ADR-0124)

Core pamięta telefony, na które osoba chce dostawać powiadomienia. Przykład: Jan oddaje telefon Ewie, Ewa loguje się w KivoTasks i telefon należy od teraz do niej, więc powiadomienia Jana już na niego nie przyjdą.

- **Zapis** (`POST /core/v1/me/push-devices`, `{ token, platform }`): aplikacja woła go przy każdym otwarciu. Osoba, firma i aplikacja (`azp`) pochodzą z tokenu, a zapisać telefon może tylko klient OAuth aplikacji na telefon (`isPhoneOAuthClient`). Odpowiedź ma numer telefonu w Core, ale nigdy identyfikator z Expo.
- **Trwające logowanie**: token dostępu działa jeszcze do 5 minut po resecie hasła, więc zapis wymaga ważnego tokenu odświeżania tej osoby i aplikacji z logowania starszego niż token. Blokada tego wiersza (`FOR KEY SHARE`) sprawia, że `revokeUserAuthTokens` poczeka na trwający zapis i usunie także ten telefon.
- **Jeden telefon, jedna osoba**: identyfikator z Expo jest unikalny w całej bazie. Zapis u poprzedniej osoby, także z innej firmy, usuwa funkcja `push_device_release` (`SECURITY DEFINER`, `core_lookup`), która zwraca tylko liczbę usuniętych wierszy.
- **Kiedy telefon znika**: przy wylogowaniu (`DELETE /core/v1/me/push-devices/{deviceId}`), wyłączeniu konta, resecie hasła albo MFA, usunięciu danych osoby lub firmy oraz po 30 dniach bez otwarcia aplikacji (`push_devices_cleanup`, odstęp jak przy kluczach `Idempotency-Key`). Core pamięta najwyżej 10 telefonów osoby w jednej aplikacji i przy kolejnym usuwa najdawniej używany.
- **Tabela z RLS (`ENABLE` + `FORCE`):** `push_devices`. `core_app` może telefon dodać, odświeżyć i usunąć, ale nie przepisać na inną osobę. Identyfikator z Expo nie trafia do logów, dziennika ani eksportu firmy.

### Kanał push i kolejka

Produkt zleca jedno powiadomienie i może dołączyć krótką treść na telefon: `push: { body, path }`. Core sam rozdziela je na e-mail i telefony. Przykład: Jan wyłączył e-maile o nowych zadaniach, więc dostaje tylko „Nowe zadanie dla Ciebie: MAG-12” na telefon, a dotknięcie otwiera `/issues/MAG-12`.

- **Treść** widać na zablokowanym ekranie, więc nie ma w niej nazwisk, tytułów ani komentarzy. Pilnuje tego produkt.
- **Kategorie** z push mają w katalogu `push: true` (na start pięć kategorii KivoTasks). Zlecenie z `push` w innej kategorii dostaje `422`.
- **Aplikacja produktu** to `products.phoneClientId`, wpisywane przez `pnpm oauth:seed` (`kivotasks-mobile`). Push idzie na każdy telefon odbiorcy z tą aplikacją.
- **Ustawienia** e-maila i telefonu są osobne: wyłączony e-mail nie wyłącza telefonu i odwrotnie. Stan w `notifications` i w odpowiedzi opisuje tylko e-mail.
- **`push_outbox`** (RLS `ENABLE` + `FORCE`) ma jeden wiersz na powiadomienie i telefon, osobno od kolejki poczty. Usunięcie telefonu usuwa jego wiersze, a zlecenie blokuje telefony odbiorcy (`FOR KEY SHARE`), więc wylogowanie w tej samej chwili niczego nie zostawi w kolejce.
- **Bez klucza Expo** (np. lokalnie) kolejka push zostaje pusta, a e-maile działają normalnie.

### Wysyłka przez Expo

Osobny proces w tle (`push-outbox.ts`) wysyła powiadomienia przez Expo Push Service. Z Expo rozmawia tylko moduł `expo-push.ts`, a klucz `CORE_EXPO_ACCESS_TOKEN` ma tylko Core. W Expo włączamy „enhanced push security”, więc bez klucza nikt nie wyśle powiadomienia, nawet gdy zna identyfikator telefonu.

- **Sprawdzenie tuż przed wysłaniem**: dostęp do aplikacji, ustawienie „Telefon” i to, czy osoba jest nadal zalogowana na telefonie. Przykład: Jan wylogował się minutę po przypisaniu zadania, więc push już nie wychodzi, a zadanie w kolejce dostaje stan `CANCELLED` z powodem (`SIGNED_OUT`, `NO_ACCESS`, `PREFERENCE_OFF`).
- **Paczki** mają do 100 powiadomień, osobno dla każdej aplikacji. Gdy Expo odrzuci całą paczkę, Core dzieli ją na pół, żeby jedno błędne powiadomienie nie zatrzymało pozostałych.
- **Ponawianie**: gdy Expo nie odpowiada, ogranicza ruch albo nie przyjmuje klucza, kolejne próby są po 10, 20, 40 sekundach i dalej najwyżej co 10 minut. Po godzinie od zlecenia Core rezygnuje (`FAILED`), a wpis czeka w skrzynce aplikacji. Ponowienie zastępuje na telefonie poprzednie powiadomienie, zamiast pokazać je drugi raz.
- **Kanał Androida** ma nazwę `default` i tworzy go aplikacja przy zapisie telefonu. Przykład: Jan wycisza w ustawieniach Androida kanał „Powiadomienia” KivoTasks i telefon przestaje dzwonić.
- **Potwierdzenia**: po kwadransie Core pyta Expo, czy Apple i Google przyjęły powiadomienie. Brak odpowiedzi to kolejne pytania co pół godziny, najdłużej przez 23 godziny, bo Expo trzyma odpowiedzi przez dobę.
- **Telefon nieznany w Expo** (`DeviceNotRegistered`, np. aplikacja odinstalowana) znika razem ze swoją kolejką, chyba że aplikacja zdążyła zapisać się na nowo.
- **Błędy** trafiają do logów i `push_outbox."lastError"` tylko jako kody, bo komunikaty Expo zawierają identyfikatory telefonów. `InvalidCredentials` i `MismatchSenderId` oznaczają złe klucze Apple albo Google w Expo, a `UNAUTHORIZED` zły klucz Core.
- **Funkcje bazy** (`SECURITY DEFINER`, `core_lookup`): `push_outbox_claim` i `push_outbox_claim_receipts` rezerwują porcje zadań wszystkich firm i zwracają tylko odwołania, a `push_outbox_cleanup` usuwa wpisy starsze niż 30 dni.

## Usunięcie danych osoby (ADR-0120)

Firma może usunąć dane osoby, która już nie pracuje, we wszystkich aplikacjach naraz. Przykład: Anna usuwa dane Jana, w Core zostaje „Usunięta osoba #1”, a KivoTasks i TimoTime robią u siebie to samo i to potwierdzają.

- **Zlecenie** (`POST /core/v1/employees/{employeeId}/anonymize`, Owner albo `core.employees.manage` w całej firmie): wymaga wpisania imienia i nazwiska. Odmawia dla Ownera i aktywnego konta, a w firmie z HiraHR także przed końcem umowy (status `FORMER` ustawia tylko HiraHR).
- **Core** w jednej transakcji czyści imię i nazwisko, e-mail, stanowisko, wymiar pracy, zaproszenia i treść powiadomień oraz usuwa hasło, MFA, sesje, telefony, role, dostęp do aplikacji i przynależność do jednostek. Wiersze pracownika i konta zostają bez danych osobowych, bo po ich identyfikatorach dziennik i produkty rozpoznają autora. Zapisane odpowiedzi `Idempotency-Key` wygasają same w ciągu 24 godzin.
- **Produkty** dostają `organization.employee.anonymized` z numerem zlecenia (`requestId`) i dawnym kontem osoby (`accountId`), jeśli firma z nich korzysta albo korzystała w ostatnich 90 dniach. Potwierdzają przez `PUT /core/v1/organizations/{organizationId}/data-requests/{requestId}/products/{productKey}` (zakres `core:data_requests.write`) i podają, co zatrzymały z mocy prawa i do kiedy.
- **Stan** (`GET /core/v1/data-requests`, `?employeeId=`): zlecenia firmy z podziałem na produkty.
- **Blokada**: każda zmiana danych pracownika bierze `lockEmployee` przed odczytem, inaczej równoległa zmiana mogłaby zapisać usunięte nazwisko z powrotem.
- **Tabele z RLS (`ENABLE` + `FORCE`):** `data_requests` i `data_request_parts`, bez `DELETE` dla `core_app`.

## Eksport danych firmy (ADR-0120)

Owner firmy może zlecić eksport wszystkich danych firmy (najwyżej raz na 24 godziny). Core zakłada część dla siebie oraz po jednej części dla każdego produktu firmy (dostęp aktywny albo zakończony w ostatnich 90 dniach, a po końcu umowy każdy, z którego korzystała), emituje `organization.data_export.requested`, wystawia jednorazowe adresy wysyłki i krótkotrwałe linki pobrania oraz usuwa pliki po 7 dniach.

- **Endpointy Ownera** (tylko Owner, dla pozostałych `403 PERMISSION_DENIED`):
  - `POST /core/v1/data-exports`: tworzy zlecenie eksportu (`Idempotency-Key`, pusta treść, `409` przed upływem 24 godzin z datą w strefie `Europe/Warsaw`),
  - `GET /core/v1/data-exports`: stronicowana lista eksportów firmy od najnowszych (tylko pliki bieżącej próby ukończonych części),
  - `POST /core/v1/data-exports/{exportId}/files/{fileId}/download`: krótkotrwały link pobrania (5 minut, załącznik, bez `Idempotency-Key`), z wpisem `organization.data_export.downloaded`.
- **Endpointy maszynowe produktów** (`client_credentials`, zakres `core:data_requests.write`):
  - `POST /core/v1/products/{productKey}/data-exports/claim`: rezerwuje na 30 minut najstarszą otwartą część produktu (zwiększa `attempt`),
  - `POST /core/v1/organizations/{organizationId}/data-exports/{exportId}/products/{productKey}/files`: numeruje plik (1..200 na próbę, do 5 GiB), przedłuża dzierżawę o 30 minut i zwraca jednorazowy adres wysyłki ważny 1 godzinę z `uploadHeaders` (podpis obejmuje `content-length` i `content-type: application/zip`),
  - `PUT /core/v1/organizations/{organizationId}/data-exports/{exportId}/products/{productKey}`: weryfikuje w magazynie obecność i dokładny rozmiar wszystkich plików próby (poza transakcją) i oznacza część jako gotową (`organization.data_export.product_completed`).
- **Terminy i e-maile** (`CORE_DATA_EXPORTS_INTERVAL_MS`, domyślnie `30000`, `0` wyłącza): po ukończeniu ostatniej części status zmienia się na `READY` (7 dni na pobranie); po 24 godzinach bez wszystkich części status zmienia się na `PARTIAL` (7 dni na pobranie i wpis `error` w logach z brakującymi produktami). Powiadomienia e-mail (kategoria `account`, bez linku wypisania) trafiają do Ownera z linkiem do `/settings/data-export` w Portalu. Po `expiresAt` worker usuwa obiekty wszystkich prób z magazynu, a dopiero potem wiersze `data_export_files` i ustawia `EXPIRED`.
- **Część Core „Firma i pracownicy”** (`core-data-export.ts`, `core-data-export-loop.ts`): ta sama pętla co w produktach (`createDataExports` z `@monorise-team/sdk/exports`), bez HTTP do samego siebie. Rusza zaraz po zleceniu i co `CORE_DATA_EXPORTS_INTERVAL_MS`. Każda tabela jest w CSV i JSON: firma, domeny, dni wolne, jednostki i ich członkowie, pracownicy, konta, zaproszenia, role z uprawnieniami i przypisaniami, aplikacje i dostęp do nich, miejsce na pliki, faktury za Monorise, usunięcia danych, eksporty, ustawienia powiadomień i dziennik. Dane czytane są stronami po 500 wierszy w transakcjach tylko do odczytu. Haseł, sekretów MFA, tokenów, skrótów i kolejek technicznych w niej nie ma (`NOT_EXPORTED_MODELS` podaje powody), a szczegóły dziennika przechodzą to samo czyszczenie co w API.
- **Tabele z RLS (`ENABLE` + `FORCE`):** `data_exports`, `data_export_parts` (bez `DELETE` dla `core_app`) oraz `data_export_files`. Funkcje `core_lookup`: `data_export_claim` i `data_exports_attention`.
- **Magazyn lokalny i produkcja:** lokalnie `pnpm storage:up` uruchamia MinIO (`127.0.0.1:9042`, konsola `127.0.0.1:9043`) i tworzy zasobnik `monorise-core-exports`. Na produkcji wymagany jest prywatny zasobnik S3 z szyfrowaniem spoczynkowym, dostęp wyłącznie po HTTPS oraz reguła cyklu życia (lifecycle rule) usuwająca prefiks `exports/` po 14 dniach jako zabezpieczenie awaryjne. Faktury w `invoices/` muszą zostać poza tą regułą (ADR-0127).

## Koniec umowy i usunięcie firmy (ADR-0041, ADR-0120)

Przykład: Acme kończy umowę 1 marca. Aplikacje wyłączają się od razu, a Anna (Owner) do 31 marca loguje się do Portalu i pobiera dane. Potem Core zleca usunięcie, aplikacje je potwierdzają, a na końcu Core usuwa firmę u siebie. Zostają tylko faktury za Monorise, bo wymagają tego przepisy (patrz „Rozliczenia firmy z Monorise”).

MonoriseAdmin nie ma jeszcze tego ekranu, więc umowę kończy zespół Monorise poleceniem. `--confirm-name` to nazwa firmy, bo aplikacje wyłączają się w tej samej chwili:

```bash
pnpm organization:offboard           -- --organization acme.com --confirm-name "Acme"
pnpm organization:extend             -- --organization acme.com --days 30
pnpm organization:cancel-offboarding -- --organization acme.com
```

- **Po końcu umowy (`OFFBOARDING`, 30 dni):** otwarte dostępy kończą się, nowych nie da się przyznać, a firma ma `deletionScheduledAt` (`GET /core/v1/organization`). Logowanie do Core i Portalu działa. Eksport obejmuje wszystkie produkty, z których firma kiedykolwiek korzystała, a produkt z zarezerwowaną częścią eksportu może do końca tej próby czytać katalog firmy.
- **E-maile do Ownera** (kategoria `account`): koniec umowy, przesunięcie terminu, wycofanie i przypomnienie 7 dni przed usunięciem.
- **Wycofanie** działa do chwili zlecenia usunięcia. Aplikacje przyznaje się potem osobno (`entitlement:grant`), polecenie wypisuje ich listę.
- **Zlecenie usunięcia (`DELETED`):** po terminie worker unieważnia sesje i tokeny firmy, kończy ważność eksportów, zakłada zlecenie `ORGANIZATION_DELETION` z częścią dla każdego produktu, z którego firma kiedykolwiek korzystała, i emituje `organization.data_deletion.requested` (kanał zdarzeń doręcza je bez limitu 90 dni).
- **Endpointy maszynowe** (zakres `core:data_requests.write`): `POST /core/v1/products/{productKey}/data-deletions/claim` rezerwuje zlecenie na 30 minut, a `PUT /core/v1/organizations/{organizationId}/data-requests/{requestId}/products/{productKey}` z `retention: null` je potwierdza. Danych zatrzymanych z mocy prawa tu nie ma: obowiązek ma firma, a ona dostała eksport.
- **Alert:** bez wszystkich potwierdzeń po 7 dniach Core zapisuje raz na dobę wpis `error` z brakującymi produktami, a produkty próbują dalej.
- **Usunięcie w Core:** dopiero po wszystkich potwierdzeniach. Najpierw pliki eksportu, potem w jednej transakcji konta logowania i firma z całą resztą, także z dziennikiem. Zostaje wiersz `organization_deletions`: identyfikator i nazwa firmy, daty i produkty. `core_app` może go tylko dodać, czyta go właściciel tabel.
- **Praca w tle:** `CORE_DATA_EXPORTS_INTERVAL_MS`, jak przy eksporcie. Funkcje `core_lookup`: `data_deletion_claim` i `organization_deletions_attention`.

## Dostęp serwisowy zespołu Monorise (ADR-0040, ADR-0119)

Zespół Monorise nie widzi treści w aplikacjach firmy. Gdy firma potrzebuje pomocy, Owner daje mu czasowy wgląd w wybrane aplikacje. Przykład: Annie z Acme zniknęły godziny, więc daje dostęp do TimoTime na 48 godzin z powodem „Zgłoszenie 123”.

Produkty przyjmują token wsparcia (tylko podgląd), a operatorzy pracują przez wejście administracyjne Core API. Panel operatorów to [MonoriseAdmin](https://github.com/Monorise-Team/MonoriseAdmin#readme).

### Zgody

- **API (tylko Owner, także osoba z `core.organization.manage` dostaje `403`):**
  - `POST /core/v1/support-access` (`Idempotency-Key`): `products`, `durationHours` od 1 do 168 (domyślnie 48) i opcjonalny `reason` do 500 znaków. Aplikacja bez aktywnego dostępu firmy daje `422`.
  - `GET /core/v1/support-access`: stronicowana lista od najnowszych, także odwołanych i wygasłych.
  - `DELETE /core/v1/support-access/{grantId}`: odwołuje działającą zgodę, a zakończona daje `409`.
- **Kiedy zgoda działa:** tylko przy stanie `ACTIVE` i przed `expiresAt` według zegara bazy. API pokazuje `EXPIRED` od razu po terminie. Praca w tle (`CORE_DATA_EXPORTS_INTERVAL_MS`) dopisuje później stan i wpis w dzienniku, więc jej opóźnienie nie przedłuża dostępu.
- **Dziennik:** `support_access.granted`, `support_access.revoked` i `support_access.expired` z polem `supportAccessGrantId`. Wpisy jednej zgody zwraca `GET /core/v1/audit-log?supportAccessGrantId=…`.
- **E-mail do Ownera** (kategoria `security`) przy udzieleniu. Powód jest tylko przy zgodzie i w eksporcie danych firmy: nie ma go w dzienniku ani w e-mailu.
- **Tabele z RLS (`ENABLE` + `FORCE`):** `support_access_grants` i `support_access_grant_products`. `core_app` może zgodę dodać i zmienić jej stan, ale nie termin, powód ani aplikacje, i nie może jej usunąć. Zakończonej zgody nie wznowi także właściciel tabel (wyzwalacz). Funkcja `core_lookup`: `support_access_expired` (tylko identyfikatory zgód po terminie).

### Wejście operatora

Operator klika w MonoriseAdmin „Otwórz TimoTime w trybie wsparcia” i po chwili jest w TimoTime firmy Acme. Nie ma w niej konta ani hasła.

1. MonoriseAdmin wywołuje z tokenem operatora `POST /core/admin/v1/organizations/{organizationId}/support-access/{grantId}/entries` z aplikacją. Dostaje jednorazowy bilet ważny 60 sekund. W tej samej transakcji powstaje wpis `support_access.entered` w dzienniku, a przy pierwszym wejściu przy danej zgodzie e-mail do Ownera. Endpoint nie przyjmuje `Idempotency-Key`, bo Core zapisałby wtedy odpowiedź z biletem.
2. Przeglądarka operatora wysyła bilet formularzem `POST` (pole `ticket`) pod `/support/enter` serwera logowania. Formularz musi przyjść z adresu `CORE_ADMIN_WEB_URL` (nagłówek `Origin`), a biletu nie ma w adresie strony.
3. Core zamienia bilet na osobę wsparcia w `auth.users` („Zespół Monorise”, bez hasła, adres w domenie `.invalid`) i jej sesję na 5 minut, najdłużej do końca zgody. Potem przeglądarka przechodzi przez zwykłe logowanie aplikacji. Nieważny bilet prowadzi na `/support/expired`.
4. Token dostaje tylko aplikacja, dla której wydano bilet. Zamiast `employee_id` ma `support_grant_id`, `support_exp` (koniec dostępu), `act.sub` (operator) i `mfa: true` (`SupportTokenClaims` w `@core/contracts`), więc Core API i produkt bez trybu wsparcia go nie przyjmą.

- **Jedno wejście trwa najwyżej 12 godzin**, nawet przy zgodzie na 7 dni. Osoba, której wyłączono konto operatora, nie zostaje więc w aplikacji do końca zgody.
- **Koniec dostępu:** zgodę, stan firmy i dostęp do aplikacji Core sprawdza przy każdym wydaniu i odświeżeniu tokenu. Odmowa to `invalid_grant` / `support_access_ended`, więc po odwołaniu dostęp gaśnie najpóźniej po 5 minutach (tyle żyje token). Odwołanie, wygaśnięcie i usunięcie firmy kasują też osoby wsparcia razem z sesjami i tokenami odświeżania.
- **Każde wejście ma wpis:** kod logowania da się wymienić na token tylko przez 5 minut od użycia biletu, także z przedłużoną sesją. Osoba wsparcia nie zaloguje się inaczej i nie doda sobie klucza dostępu.
- **Tabela `support_access_entries`** (RLS `ENABLE` + `FORCE`): kto z Monorise, kiedy i do której aplikacji; z biletu tylko skrót SHA-256. Baza sama pilnuje, że aplikacja jest na liście zgody, bilet żyje najwyżej 60 sekund i działa raz. Wejścia są w eksporcie danych firmy (bez skrótu biletu).
- **Funkcje `core_lookup`:** `support_access_entry_by_ticket` (firma i wejście dla ważnego, nieużytego biletu) i `support_access_entry_claims` (dane do tokenu, tylko przy działającej zgodzie i do 12 godzin od wejścia).

### Dostęp awaryjny bez zgody Ownera

Tylko atak, awaria z utratą danych albo nakaz sądu. Przykład: w nocy psuje się baza TimoTime i giną dane Acme, a Anna śpi. Ola z zespołu Monorise prosi o dostęp na 4 godziny i podaje powód, Piotr sprawdza prośbę i ją zatwierdza. Anna od razu dostaje e-mail.

- **Dwie osoby:** prośba (`emergency_access_requests`) sama nic nie daje i czeka na drugiego operatora najwyżej 24 godziny. Własnej prośby nie da się zatwierdzić, odrzucić może ją każdy operator. Z jednym operatorem dostępu awaryjnego nie ma.
- **Najwyżej 24 godziny**, z powodem (10–500 znaków) i tylko do aplikacji z prośby. Potem działa jak zgoda: ten sam podgląd, wejścia i dziennik, `kind: "EMERGENCY"` i pole `emergency` z nazwiskami obu osób.
- **Owner nie może go odwołać** (`409`), bo wtedy osoba, która atakuje z konta Ownera, wyłączyłaby pomoc. Kończy się sam albo wcześniej, gdy operator skończy pracę.
- **Powód widzi firma:** w e-mailu do Ownera (kategoria `security`), przy zgodzie, w eksporcie i w dzienniku (`support_access.emergency_requested`, `support_access.emergency_granted`, `support_access.emergency_rejected`).
- **Baza pilnuje tego sama**, także przed właścicielem tabel: dostęp awaryjny wymaga prośby zatwierdzonej przez inną osobę, a czas, powód i aplikacje muszą być dokładnie z niej. Rozstrzygniętej prośby nie da się zmienić.

### Uprawnienia i dziennik w aplikacji

Dla aplikacji osoba wsparcia to `sub` z tokenu, czyli identyfikator wejścia. Aplikacja używa go tam, gdzie zwykle podaje konto, a resztę ustala Core.

- **Migawka** (`GET /core/v1/products/{productKey}/permission-snapshot?accountId=<sub>`): tylko uprawnienia tej aplikacji oznaczone w manifeście `support: true`, w zakresie całej firmy, z `validUntil` równym końcowi dostępu. Przykład: operator w TimoTime dostaje odczyt wpisów, ale nie ich akceptację. Gdy zgoda już nie działa albo pyta inna aplikacja, migawka jest pusta.
- **Dziennik** (`POST /core/v1/organizations/{organizationId}/audit-log` z `actorAccountId: <sub>`): Core zapisuje wpis operatora (`actorType = OPERATOR`) z jego nazwiskiem i numerem zgody, więc aplikacja nie podaje numeru sama. Przyjmuje go też tuż po końcu zgody, żeby wpis o ostatnim odczycie nie zginął.

## Wejście administracyjne (`/core/admin/v1`, ADR-0025, ADR-0040)

Osobne trasy Core API dla MonoriseAdmin, z własnym opisem [openapi/core-admin-api.json](openapi/core-admin-api.json). Przyjmują tylko token z logowania operatorów (inne klucze, wystawca i odbiorca niż u klientów), a zwykłe Core API takiego tokenu nie przyjmie. Firma jest jawnie w adresie, operator zawsze z tokenu.

| Trasa                                                           | Co robi                                                                               |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `GET /organizations?search=`, `GET /organizations/{id}`         | firmy: stan, domeny, liczba kont, aplikacje i Owner (e-mail, ostatnie logowanie, MFA) |
| `GET /support-access`, `GET /organizations/{id}/support-access` | działające zgody we wszystkich firmach i historia jednej firmy                        |
| `POST …/support-access/{grantId}/entries`                       | bilet do jednej aplikacji, patrz „Wejście operatora”                                  |
| `DELETE …/support-access/{grantId}`                             | koniec dostępu przed terminem, także awaryjnego                                       |
| `GET /emergency-access?pending=`, `POST …/emergency-access`     | lista próśb i nowa prośba                                                             |
| `POST …/emergency-access/{requestId}/approve` albo `/reject`    | decyzja, patrz „Dostęp awaryjny”                                                      |
| `POST /organizations/{id}/owner/mfa-reset`                      | reset MFA Ownera po sprawdzeniu tożsamości                                            |
| `GET` i `PUT /organizations/{id}/billing-profile`               | dane do faktury firmy (ADR-0127)                                                      |
| `GET` i `POST /organizations/{id}/invoices`, `POST …/preview`   | faktury firmy, dodanie faktury i samo sprawdzenie plików                              |
| `PUT …/invoices/{invoiceId}/payment`                            | data wpłaty albo jej cofnięcie                                                        |
| `POST …/invoices/{invoiceId}/files/{file}/download`             | adres pobrania PDF, XML albo UPO                                                      |
| `GET /retained-invoices`                                        | faktury firm, których danych już nie ma                                               |

- **Bez treści z aplikacji:** operator nie widzi listy pracowników, godzin, zadań ani dokumentów (ADR-0040).
- **Każda zmiana ma wpis** w dzienniku tej firmy w tej samej transakcji, z imieniem i nazwiskiem operatora (`audit_log.actorOperatorName`). Każde żądanie, także odczyt, zostawia w logach serwera identyfikator operatora i nazwę operacji, bez wyszukiwanych słów.
- **Reset MFA Ownera:** Anna, Owner Acme, traci telefon i kody. Operator sprawdza jej tożsamość i podaje konto oraz sposób sprawdzenia (`identityCheck`, widzi go firma, więc bez numerów dokumentów). Core usuwa drugi składnik, kończy sesje, zapisuje `account.mfa.owner_reset` i wysyła Annie e-mail. Gdy Ownerem jest już ktoś inny albo firma jest wstrzymana, nic się nie zmienia (`409`).
- **`Idempotency-Key`** działa przy każdym `POST` oprócz biletu; klucz należy do operatora (`operator:<id>`).
- **Funkcje `core_lookup`:** `admin_organizations` (lista firm), `admin_support_access_active` i `admin_emergency_access_requests` (tylko identyfikatory). Szczegóły Core czyta potem jak zwykle przez `withOrganization`.

## Logowanie operatorów Monorise (ADR-0025)

Zespół Monorise loguje się do MonoriseAdmin osobno od klientów: `apps/operator-auth` (lokalnie <http://operators.localhost:3110>) ma własną bazę `monorise_operators` (`packages/operator-db`), własne klucze podpisujące tokeny, ciasteczka i adres. Wyciek bazy klientów nie daje więc wejścia do panelu i odwrotnie: role Core nie mogą się nawet połączyć z bazą operatorów.

Konta zakłada osoba z dostępem do bazy, w terminalu:

```bash
pnpm operator client                                                     # raz: rejestracja MonoriseAdmin (sekret w apps/operator-auth/.data/)
pnpm operator invite --email anna@monorise.test --name "Anna Kowalska"   # jednorazowy link na 24 godziny
pnpm operator invite --email anna@monorise.test                          # nowy link, gdy osoba zgubiła wszystkie klucze
pnpm operator list
pnpm operator disable --email anna@monorise.test                         # także enable
```

- **Tylko klucz dostępu** (odcisk palca, twarz, PIN urządzenia albo klucz sprzętowy), zawsze z potwierdzeniem osoby. Nie ma hasła, logowania linkiem ani odzyskiwania e-mailem. Tabela na hasła, której wymaga biblioteka, ma w bazie zakaz jakiegokolwiek wiersza.
- **Pierwszy klucz z linku** (`/add-key`): token jest po znaku `#`, więc nie trafia do dzienników serwera, a w bazie jest tylko jego skrót. Link zużywa się w chwili dodania klucza. Nowy link dla istniejącego konta po użyciu usuwa wcześniejsze klucze i kończy sesje.
- **Kolejne klucze** dodaje i usuwa zalogowana osoba (najwyżej 10, ostatniego nie usunie). Gdy od logowania minęło 10 minut, najpierw jeszcze raz używa klucza.
- **Aplikacja nie zakłada kont.** Rola `operators_app` nie doda operatora, nie zmieni jego stanu, nie wystawi linku i nie zmieni klientów OAuth. Robią to tylko polecenia rolą `operators_owner`.
- **Sesja trwa najwyżej 12 godzin** i używanie panelu jej nie wydłuża. Token dla MonoriseAdmin ma 5 minut, `sub` (identyfikator operatora) i `operator_name`, własnego wystawcę i odbiorcę `OPERATOR_TOKEN_AUDIENCE`. Odświeżenie działa tylko w trwającej sesji czynnego operatora, więc wylogowanie i `pnpm operator disable` kończą dostęp najpóźniej po 5 minutach.
- **Zamknięte trasy:** z biblioteki logowania działają tylko trasy z `ALLOWED_PATHS` (`src/server/operator-rules.ts`), reszta odpowiada `404`.
- **Dziennik** (`operator_events`): założenie konta, linki, klucze, logowania i odmowy, włączenie i wyłączenie. Wpisów nie zmieni nikt, a usunąć może je tylko właściciel tabel. Ostatnie wpisy widać na stronie kluczy.

Baza lokalna założona przed tą zmianą potrzebuje jednorazowo ról i bazy operatorów:

```bash
docker exec -i monorise-core-database psql -U postgres -v ON_ERROR_STOP=1 < docker/operators-init.sql
```

## Limit miejsca na pliki firmy (ADR-0121)

Firma ma jeden limit miejsca na pliki (`storage.bytes`) wspólny dla wszystkich produktów. Przykład: KivoTasks zgłasza 4 GB, HiraHR 3 GB, FynraFinance 1,2 GB, więc Acme wykorzystuje 8,2 z 10 GB.

- **Raport produktu** (`PUT /core/v1/products/{productKey}/usage/{organizationId}`, zakres `core:usage.report`, tylko KivoTasks, HiraHR i FynraFinance): produkt podaje całą swoją sumę bajtów, Core odpowiada stanem firmy (`used`, `limit`, `state`: `OK`, `WARNING` od 80%, `EXCEEDED` od 100%). Raport można powtórzyć. Core przyjmuje go też po zakończeniu dostępu do produktu, bo pliki nadal zajmują miejsce.
- **Podgląd** (`GET /core/v1/organization/usage`): suma, limit i podział na produkty dla Ownera i osób z `core.organization.manage` w zakresie całej firmy.
- **Ostrzeżenia:** e-mail (kategoria `billing`) przy 80% i 100%, każdy próg najwyżej raz na 30 dni. Przeskok od razu ponad 100% wysyła jeden e-mail. Poniżej 75% licznik się zeruje. Firmy `SUSPENDED` i `DELETED` nie dostają e-maili.
- **Tabele z RLS (`ENABLE` + `FORCE`):** `usage_records` (ostatni raport produktu, bez `DELETE` dla `core_app`), `organization_limits` (limit ustawiony jednej firmie) i `limit_alerts` (kiedy wysłano ostrzeżenie). Raporty jednej firmy idą po kolei pod blokadą doradczą.
- **Zmiana limitu jednej firmy** (zespół Monorise, wpis `organization.limit.set` albo `organization.limit.reset` w dzienniku firmy):

```bash
pnpm limit:set   -- --organization acme.com --storage 50GB
pnpm limit:reset -- --organization acme.com
```

## Rozliczenia firmy z Monorise (ADR-0127)

Dane do faktury (`billing_profiles`, jeden wiersz na firmę) uzupełnia Anna w Portalu albo zespół Monorise przy umowie: nazwa, NIP albo numer VAT UE, adres i e-mail do faktur.

- **Numer podatkowy** zapisujemy w jednej postaci: NIP jako 10 cyfr z poprawną cyfrą kontrolną, a numer VAT UE z prefiksem kraju. `PL 123-456-32-18` i `1234563218` to ten sam numer. Pilnuje tego też baza.
- **Trasy:** `GET` i `PUT /core/v1/organization/billing-profile` dla Portalu oraz te same pod `/core/admin/v1/organizations/{id}/billing-profile` dla operatorów. Zapis zawsze obejmuje całe dane, a przed uzupełnieniem `GET` zwraca `null`.
- **Uprawnienia** tylko w zakresie całej firmy: `core.billing.read` (bez MFA) i `core.billing.manage` (MFA). Gotowa rola „Rozliczenia” ma tylko te dwa, więc księgowa Ewa nie zmienia pracowników ani ról.
- **Dziennik:** wpis `billing.profile.updated` podaje nazwy zmienionych pól, bez samych danych, bo NIP jednoosobowej działalności to dane osoby.
- **Eksport i usunięcie:** dane są w eksporcie firmy („dane-do-faktury”) i znikają razem z firmą.

### Faktury

Przykład: Monorise wystawia Acme fakturę FV 12/2026 w programie do faktur, a ten wysyła ją do KSeF. Osoba z zespołu Monorise wgrywa w MonoriseAdmin trzy pliki: XML FA(3), UPO i PDF. Core odczytuje z nich dane, pokazuje podsumowanie, a po potwierdzeniu zapisuje fakturę (`invoices`). Anna widzi ją w Portalu, a FynraFinance robi z niej wydatek.

- **Kontrole (`ksef.ts`, `invoices.ts`):** sprzedawca to Monorise (`CORE_BILLING_SELLER_TAX_ID`), nabywca ma ten sam numer co dane do faktury firmy, UPO wystawiło Ministerstwo Finansów i ma skrót SHA-256 tego samego pliku XML, numer KSeF ma dobrą sumę kontrolną i jest jedyny w całym Core, a kwoty według stawek dają należność ogółem. Core nie przyjmuje faktur, w których do zapłaty jest inna kwota niż należność ogółem (np. zaliczka albo rozliczenie), ani procedur VAT, których nie obsługuje. Pliki XML z definicją DTD odrzuca przed odczytem.
- **Czego Core nie sprawdza:** podpisu pod UPO i zgodności PDF z XML. Pliki dodaje tylko operator, a każda faktura ma link sprawdzający w KSeF (`verificationUrl`).
- **Po dodaniu** zmienia się tylko data wpłaty. Błąd poprawia faktura korygująca. Pilnuje tego też baza: `core_app` może zmienić jedną kolumnę, a usunięcie przed terminem zatrzymuje wyzwalacz.
- **Korekty:** kwoty w korekcie są różnicą. Korekta zmniejszająca obniża `amountDueMinor` poprawianej faktury, także przez korektę korekty, a korekta z dopłatą ma własną kwotę i termin. Korekta kilku faktur naraz nie mówi, ile przypada na każdą, więc nie zmienia ich kwot.
- **Stan płatności (`paymentStatus`):** `DUE` (do zapłaty), `OVERDUE` (po terminie, według polskiej daty), `PAID` i `NOTHING_DUE` (nie ma czego płacić).
- **Trasy Portalu** z `core.billing.read` w zakresie całej firmy: `GET /core/v1/organization/invoices`, `GET …/{invoiceId}` i `POST …/{invoiceId}/files/{file}/download` (adres ważny 5 minut).
- **FynraFinance:** zdarzenie `billing.invoice.created` niesie tylko rodzaj (`kind`), bo dostają je wszystkie aplikacje firmy. Szczegóły i PDF daje `GET /core/v1/products/{productKey}/invoices/{organizationId}/{invoiceId}` z zakresem `core:invoices.read`, który ma tylko klient `fynrafinance-web`.
- **E-mail:** „Nowa faktura” z numerem, kwotą, terminem i linkiem do Portalu dostają Owner i osoby z `core.billing.read`. Bez załącznika.
- **Pliki** są w zasobniku eksportów pod `invoices/{firma}/{faktura}/` i nie liczą się do miejsca firmy.
- **Koniec umowy:** Owner widzi faktury do dnia usunięcia danych firmy, potem widzi je tylko zespół Monorise. Core usuwa je z plikami po 31 grudnia szóstego roku po roku wystawienia, w tym samym rytmie co stare klucze idempotencji (`CORE_IDEMPOTENCY_CLEANUP_INTERVAL_MS`). Funkcje `core_lookup`: `admin_retained_invoices` i `expired_invoices` (tylko identyfikatory).
- **Praca lokalna:** `pnpm setup:env` ustawia zmyślony NIP Monorise `1111111111`. Przykładowe pliki tworzy `apps/api/test/ksef-files.ts`.

## Dostęp do aplikacji, migawka uprawnień dla produktów i zdarzenia (etap 3 dziedziny Core)

Dostęp pracownika do produktu działa dwustopniowo (ADR-0035, ADR-0051, ADR-0052):

- **Dostęp firmy do produktu (`Entitlement`)**: tabela `entitlements` (ścisła izolacja odczytu RLS: firma czyta wyłącznie własne wpisy przez `GET /core/v1/entitlements`, a bez kontekstu firmy `core_app` nie widzi żadnych wierszy; zapis wymaga kontekstu firmy i transakcyjnej flagi operatora Core). Aktywny dostęp oznacza `status = ACTIVE` oraz `startsAt <= teraz` i brak albo przyszłe `endsAt`. MonoriseAdmin nie ma jeszcze tego ekranu, więc dostępy przyznaje i kończy CLI Core (audyt z aktorem `SYSTEM` i `metadata.source = "cli"`):

```bash
pnpm entitlement:grant -- --organization acme.com --product timotime --ends-at 2027-12-31T23:59:59Z
pnpm entitlement:end   -- --organization acme.com --product timotime
```

- **Włączanie aplikacji pracownikowi (`AppAccess`)**: Owner firmy ma domyślny dostęp do każdego produktu, do którego firma ma aktywny `Entitlement` (bez wpisu `AppAccess`). Pozostałym kontom (także `INVITED`, którym produkt da dostęp dopiero po aktywacji, bo ich migawka jest pusta; nigdy `DEACTIVATED`, ADR-0118) aplikacje włącza Owner albo konto z uprawnieniem `core.app_access.manage` (dodanym do `CORE_PERMISSIONS` i szablonu `core.company_admin`) w zakresie jednostek pracownika (pracownik bez jednostek wymaga zakresu `ORGANIZATION`). Cofnięcie (`DELETE /core/v1/app-access/{appAccessId}`) oznacza wiersz jako `REVOKED` (historia), a ponowne włączenie tworzy nowy wiersz `ACTIVE`.
  - `GET /core/v1/entitlements` — stronicowana lista dostępów firmy do produktów (dla każdego aktywnego konta),
  - `GET /core/v1/app-access` (`?accountId=`, `?product=`, `?includeRevoked=`) — Owner i konta z `core.app_access.manage` widzą wszystkie wpisy firmy, pozostali tylko własne,
  - `POST /core/v1/app-access` (`{ accountId, product }`) — włącza aplikację aktywnemu kontu (`409` przy braku aktywnego `Entitlement`, nieaktywnym koncie lub duplikacie),
  - `DELETE /core/v1/app-access/{appAccessId}` — wyłącza aplikację (`204`, ustawia `REVOKED`).
- **Migawka uprawnień dla serwerów produktów (`GET /core/v1/products/{productKey}/permission-snapshot?organizationId=<uuid>&accountId=<uuid>`)**: endpoint maszynowy dla poufnego klienta produktu (`grant_type=client_credentials`, zakres `core:permissions.read`, zgodność `client_id` z `products.registrationClientId`). Zwraca obiekt zgodny z `permissionSnapshotSchema` z `@monorise-team/permissions`: `products` zawiera `[productKey]` wyłącznie gdy firma ma aktywny `Entitlement` i konto jest Ownerem albo ma aktywny `AppAccess` (dla kont `INVITED`/`DEACTIVATED` zwraca puste `products` i `grants`), `grants` zawiera wyłącznie nie-wycofane uprawnienia tego produktu z niezarchiwizowanych ról (nigdy `core.*`), a `units` pełne drzewo jednostek firmy (łącznie z `ARCHIVED`). Serwer produktu używa tego endpointu z `createPermissionCache`:

```ts
import { can, createPermissionCache } from "@monorise-team/permissions";

const permissions = createPermissionCache({
  load: async ({ organizationId, accountId }) => {
    const token = await getCoreMachineToken("core:permissions.read");
    const url = `${CORE_API_URL}/core/v1/products/timotime/permission-snapshot?organizationId=${organizationId}&accountId=${accountId}`;
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    return (await res.json()).data;
  },
});

const snapshot = await permissions.get({ organizationId, accountId, authzRevision });
const allowed = can(snapshot, "timotime.entries.approve", { unitIds: [employeeUnitId] });
```

- **Katalog firmy, pracowników i jednostek dla serwerów produktów**: endpointy maszynowe wymagające tokenu `client_credentials` z zakresem `core:directory.read`, zgodności klienta produktu (`registrationClientId`) oraz aktywnego dostępu firmy (`Entitlement`, inaczej `403`, a dla nieznanej firmy `404`), działające przez RLS (listy ze standardowym stronicowaniem kursorowym):
  - `GET /core/v1/products/{productKey}/directory/organization?organizationId=<uuid>` — zwraca podstawowe dane firmy `{ id, name, status, timeZone, defaultWorkSchedule }` (bez danych domenowych),
  - `GET /core/v1/products/{productKey}/directory/calendar?organizationId=<uuid>&year=<YYYY>` — zwraca roczny kalendarz dni wolnych firmy `{ year, days }` (święta ustawowe oraz dni wolne firmy z `id`, bez `weekendHolidays`, ADR-0107),
  - `GET /core/v1/products/{productKey}/directory/units?organizationId=<uuid>&status=ACTIVE|ARCHIVED` (`status` opcjonalny) — zwraca jednostki `{ id, parentId, name, type, status }`, np. dla nazw działów w trybie wsparcia (ADR-0119),
  - `GET /core/v1/products/{productKey}/directory/unit-members?organizationId=<uuid>&unitId=<uuid>` (powtarzalny parametr `unitId`, maks. 100; brak = wszystkie jednostki) — zwraca `{ unitId, employeeId, accountId, role, workSchedule, effectiveWorkSchedule }`,
  - `GET /core/v1/products/{productKey}/directory/employees?organizationId=<uuid>&employeeId=<uuid>` (powtarzalny parametr `employeeId`, maks. 100; brak = wszyscy pracownicy) — zwraca minimalne dane `{ id, accountId, firstName, lastName, status, workSchedule, effectiveWorkSchedule }` (bez służbowego e-maila i stanowiska).

- **Zdarzenia outbox (`outbox_events`, ADR-0045)**: każde podbicie `accounts.authzRevision` (nadanie/odebranie roli, zmiana uprawnień roli firmowej, archiwizacja roli, przekazanie Ownera, wyłączenie/przywrócenie konta pracownika, włączenie/wyłączenie `AppAccess` oraz zmiana `Entitlement`) w tej samej transakcji zapisuje zdarzenie `organization.permissions.changed` (budowane przez `@monorise-team/events`) w tabeli `outbox_events` (`resourceType = "account"`, `resourceId = accountId`, `resourceVersion = authzRevision`, `publishedAt = null`). Dla aplikacji (`core_app`) zdarzenia są tylko do dopisywania.
- **Kanał zdarzeń dla produktów (do czasu EventBridge i SQS z ADR-0045)**: Core API co sekundę wysyła oczekujące zdarzenia funkcją bazy `outbox_publish_pending`, która nadaje im kolejne numery `sequence` w kolejności wysyłki (jeden wysyłający naraz dzięki blokadzie doradczej, także przy kilku instancjach; `CORE_OUTBOX_PUBLISH_INTERVAL_MS`, domyślnie `1000`, `0` wyłącza). Serwer produktu pobiera je tokenem `client_credentials` z zakresem `core:events.read`: `GET /core/v1/products/{productKey}/events?cursor=<numer>&limit=` zwraca koperty `@monorise-team/events` z polem `sequence` w rosnącej kolejności, wyłącznie dla firm z aktywnym dostępem do produktu. Produkt zapamiętuje numer ostatnio przetworzonego zdarzenia i pyta o kolejne (`createEventFeedPoller` w `@monorise-team/events`); `meta.nextCursor` jest równy numerowi ostatniego zdarzenia przy pełnej stronie, a `null`, gdy produkt jest na bieżąco. Klienci produktów dostają zakres po `pnpm oauth:seed`.
- **Zdarzenia skierowane (ADR-0128)**: produkt może wysłać zdarzenie tylko do wskazanych produktów (pole `recipients`, kolumna `outbox_events.recipients`, `NULL` = wszystkie produkty firmy). `product_event_feed` daje je tylko odbiorcom, a koperta w kanale nie zawiera ich listy. Odbiorcy należą do typu zdarzenia w `@monorise-team/events` i Core przyjmuje tylko dokładnie tę listę oraz dane zgodne ze schematem biblioteki (`422`). Przykład: koszty pracy z HiraHR (`hirahr.labor_cost.month_published`) dostaje tylko FynraFinance, a kwota grupy mniejszej niż trzy osoby nie przejdzie. Nowe zdarzenie skierowane wymaga najpierw aktualizacji biblioteki w Core, potem w produkcie.

## Role, gotowe szablony, przypisania i przekazanie Ownera (etap 2b dziedziny Core)

System ról i uprawnień w Core korzysta bezpośrednio ze wspólnej biblioteki `@monorise-team/permissions` (ADR-0033, ADR-0034, ADR-0035):

- **Gotowe role (szablony)**: współdzielone między firmami (`organizationId = null`, unikalny klucz `<produkt>.<nazwa>`). Przy starcie Core API automatycznie rejestruje szablony platformy `core.company_admin` („Administrator firmy”, wszystkie uprawnienia `core.*`) i `core.billing` („Rozliczenia”, tylko faktury i dane do faktury, ADR-0127), z wpisem audytu `role_templates.registered` przy zmianach. Produkty wysyłają swoje szablony tym samym tokenem maszynowym co manifest uprawnień (`PUT /core/v1/products/{productKey}/role-templates`, zakres `core:permissions.register`, wpis audytu `product.role_templates.registered`). Zmiany szablonów od produktów **nie podbijają** `authzRevision` kont w firmach — wchodzą w życie najpóźniej w ciągu 5 minut wraz z odświeżeniem pamięci podręcznej.
- **Role firmowe i kopiowanie**: uprawnienie `core.roles.manage` (zakres `ORGANIZATION`) pozwala tworzyć role firmowe od zera, kopiować szablony lub własne role (`copiedFromRoleId`), edytować aktywne role firmy i je archiwizować (archiwizacja wymaga braku przypisań, inaczej `409 CONFLICT`). Gotowych szablonów firmy nie mogą edytować ani archiwizować (`403`).
- **Przypisania z zakresem i delegowanie**: przypisanie wiąże konto z rolą w zakresie `ORGANIZATION`, `UNIT` (obejmuje jednostkę i całe jej poddrzewo) albo `RESOURCE`, opcjonalnie na czas określony (`validFrom`, `validUntil`). Nadanie i odebranie roli wymaga roli Ownera albo jednocześnie uprawnienia `core.roles.assign` obejmującego docelowy zakres (`RESOURCE` i `ORGANIZATION` wymagają zakresu całej firmy) oraz posiadania każdego uprawnienia tej roli w tym zakresie (`canDelegate`). Konta z `core.roles.assign` lub `core.roles.manage` (w dowolnym zakresie) oraz Owner widzą wszystkie przypisania firmy; pozostałe konta widzą wyłącznie własne.
- **Egzekwowanie w Core API i `authzRevision`**: zarządzanie pracownikami wymaga `core.employees.manage` (`ORGANIZATION`), a struktura firmy — `core.structure.manage` na odpowiedniej jednostce (albo `ORGANIZATION` dla jednostek głównych). Każde nadanie/odebranie przypisania, zmiana uprawnień roli firmy i przekazanie Ownera zwiększa `accounts.authzRevision` zainteresowanych kont i zapisuje wpis w `audit_log`.
- **Przekazanie Ownera**: `PUT /core/v1/organization/owner` dostępne wyłącznie dla bieżącego Ownera; przekazuje rolę aktywnemu kontu tej samej firmy (`organization.owner.transferred` z `{ from, to }`). Poprzedni Owner zachowuje tylko uprawnienia wynikające z przypisanych ról.

Endpointy etapu 2b (`/core/v1`):

- `GET /core/v1/roles`, `GET /core/v1/roles/{roleId}`, `POST /core/v1/roles`, `PATCH /core/v1/roles/{roleId}`, `DELETE /core/v1/roles/{roleId}` — przegląd, tworzenie, kopiowanie, edycja i archiwizacja ról,
- `GET /core/v1/role-assignments`, `POST /core/v1/role-assignments`, `DELETE /core/v1/role-assignments/{assignmentId}` — lista, nadawanie i odbieranie przypisań ról,
- `PUT /core/v1/organization/owner` — przekazanie roli Ownera,
- `PUT /core/v1/organization/mfa-requirement` — wymóg MFA od wszystkich (tylko Owner, ADR-0117),
- `PUT /core/v1/products/{productKey}/role-templates` — maszynowa rejestracja gotowych ról produktu.

## Rejestr uprawnień produktów i dziennik zdarzeń (etap 2a dziedziny Core)

Produkty deklarują swoje uprawnienia w kodzie za pomocą `definePermissions` z `@monorise-team/permissions` (ADR-0036), a Core utrzymuje ich rejestr w tabelach `products` i `permissions` (bez RLS, bez prawa `DELETE` dla `core_app`; wyzwalacz i ograniczenia `CHECK` pilnują zgodności prefiksu klucza z produktem):

- **Uprawnienia platformy (`core.*`)**: zdefiniowane w `@core/contracts` (`CORE_PERMISSIONS`) i rejestrowane automatycznie przy starcie Core API (`productId = null`, aktor `SYSTEM`).
- **Rejestracja manifestu produktu**: podczas wdrożenia serwer produktu pobiera z `POST /api/auth/oauth2/token` token maszynowy (`grant_type=client_credentials`, `scope=core:permissions.register`, `resource=<CORE_API_URL>`, bez `org_id`) i wysyła tablicę manifestu (1–500 wpisów) na `PUT /core/v1/products/{productKey}/permissions`. Core sprawdza, czy `client_id` tokenu zgadza się z `products.registrationClientId`, idempotentnie dodaje nowe klucze, aktualizuje opisy, oznaczenie `mfa` (ADR-0117) i `support` (ADR-0119: uprawnienie do odczytu dostaje też operator w trybie wsparcia; nigdy razem z `mfa` i nigdy `core.*`, pilnuje tego też baza), wycofuje brakujące klucze przez `deprecatedAt` (nigdy ich nie usuwa) i przywraca ponownie obecne, zwracając podsumowanie `{ added, updated, deprecated, restored, unchanged }`. Tokeny maszynowe i tokeny użytkowników są ściśle rozdzielone.
- **Przeglądanie uprawnień**: `GET /core/v1/permissions` (dowolne aktywne konto firmy) z filtrami `?product=<klucz|core>`, `?includeDeprecated=true|false` (domyślnie `false`) oraz stronicowaniem kursorowym.

**Centralny dziennik zdarzeń (`audit_log`, ADR-0039)** działa w trybie tylko dopisywania:

- `core_app` ma na tabeli `audit_log` wyłącznie `SELECT` i `INSERT`, a wyzwalacz `BEFORE UPDATE` blokuje modyfikację wpisów nawet dla roli właściciela tabel (`core_owner`). Usunięcie firmy kaskadowo usuwa jej wpisy (ADR-0041).
- RLS odcina firmy od cudzych wpisów i od wpisów platformy (`organizationId = null`); zapisy firmowe wymagają `withOrganization`, a platformowe (rejestracja uprawnień) działają bez kontekstu firmy.
- Zapisy w Core API (`employee.created`, `employee.updated`, `account.deactivated`, `account.reactivated`, `unit.created`, `unit.updated`, `unit.member.set`, `unit.member.removed`) zapisują wpis w tej samej transakcji bez danych osobowych w `metadata`, a rejestracja uprawnień zapisuje wpis `product.permissions.registered` tylko wtedy, gdy manifest coś zmienił.
- **Odczyt dziennika firmy (`GET /core/v1/audit-log`)**: wymaga roli Ownera albo uprawnienia `core.audit.read` w zakresie całej firmy (`ORGANIZATION`, domyślnie w `core.company_admin`). Zwraca wpisy od najnowszych (`createdAt DESC, id DESC`, złożony kursor) z oknem retencji 730 dni, filtrami (`actorAccountId`, `actorType`, `action`, `resourceType`, `resourceId`, `supportAccessGrantId`, `from`, `to`), rozwiązaną nazwą aktora (`actorDisplayName`), polską etykietą akcji (`actionLabel`) oraz oczyszczonym polem `metadata` (bez tokenów, sekretów, haseł i skrótów; `actorOperatorId` nigdy nie jest zwracany).

## Opis API (OpenAPI)

Opis Core API w standardzie OpenAPI 3.1 znajduje się w [openapi/core-api.json](openapi/core-api.json) i jest serwowany na żywo pod `GET /core/v1/openapi.json` (bez tokenu, jako czysty dokument JSON — wyjątek od koperty `{ data, meta, error }`). Plik powstaje automatycznie z katalogu ścieżek (`apps/api/src/routes.ts`) oraz schematów Zod (`@core/contracts`) i stanowi jedyne źródło prawdy do generowania typowanego klienta `@monorise-team/sdk`. Trasy operatorów mają osobny plik [openapi/core-admin-api.json](openapi/core-admin-api.json) (z `apps/api/src/admin/routes.ts`), którego serwer nie udostępnia.

Po każdej zmianie ścieżek lub schematów Core API odśwież i sprawdź pliki:

```bash
pnpm openapi            # generuje oba pliki w openapi/ z kodu
pnpm openapi:check      # sprawdza, czy pliki w repo są aktualne
pnpm exec redocly lint  # walidacja składni i reguł OpenAPI
```

Kontrole `pnpm openapi:check` oraz `redocly lint` są częścią `pnpm check` (i CI).

## Licencja

Repozytorium jest publiczne, ale nie jest open source: wszelkie prawa zastrzeżone (zob. [LICENSE](LICENSE)).

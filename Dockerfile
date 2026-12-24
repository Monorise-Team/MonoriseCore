# Obrazy serwerów Core na AWS (ADR-0062, ADR-0066). Każdy serwer to osobny obraz z jednego pliku:
#   docker build --target api --secret id=github_packages_token,env=GITHUB_PACKAGES_TOKEN -t monorise-core-api .
# Cele: auth (logowanie), api (Core API), operator-auth (logowanie operatorów), tools (migracje i polecenia pnpm).
# Klucz do prywatnych paczek @monorise-team/* jest tylko sekretem budowania i nie zostaje w żadnej warstwie.

# Certyfikaty, którymi Amazon podpisuje bazy RDS we Frankfurcie. Wskazuje je adres bazy (`sslrootcert`), więc
# ufamy im tylko przy połączeniu z bazą
FROM scratch AS database-certificates
ADD --chmod=644 https://truststore.pki.rds.amazonaws.com/eu-central-1/eu-central-1-bundle.pem /rds.pem

FROM node:24-alpine AS base
ENV CI=1 HUSKY=0 NEXT_TELEMETRY_DISABLED=1 COREPACK_ENABLE_DOWNLOAD_PROMPT=0
WORKDIR /repo
RUN corepack enable

# Same opisy paczek: warstwa z zależnościami zmienia się tylko razem z nimi
FROM base AS manifests
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY apps/api/package.json apps/api/
COPY apps/auth/package.json apps/auth/
COPY apps/operator-auth/package.json apps/operator-auth/
COPY packages/contracts/package.json packages/contracts/
COPY packages/db/package.json packages/db/
COPY packages/operator-db/package.json packages/operator-db/

FROM manifests AS build
RUN --mount=type=secret,id=github_packages_token,env=GITHUB_PACKAGES_TOKEN \
    pnpm install --frozen-lockfile
COPY . .
RUN pnpm exec turbo run build

# Core API to zwykły Node.js, więc potrzebuje swoich bibliotek. Bez opcjonalnych: to narzędzie Prismy i TypeScript
FROM manifests AS api-dependencies
RUN --mount=type=secret,id=github_packages_token,env=GITHUB_PACKAGES_TOKEN \
    pnpm install --prod --no-optional --frozen-lockfile --ignore-scripts --filter "@core/api..."

# Migracje, rejestracja klientów OAuth i polecenia pnpm. Uruchamiane jednorazowo, nigdy jako serwer
FROM build AS tools
COPY --from=database-certificates /rds.pem /etc/ssl/rds.pem
CMD ["pnpm", "run"]

# Wspólny spód serwerów: bez menedżerów paczek, kod należy do roota, a proces działa jako zwykły użytkownik
FROM node:24-alpine AS server
RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
    /opt/yarn* /usr/local/bin/yarn /usr/local/bin/yarnpkg
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1
COPY --from=database-certificates /rds.pem /etc/ssl/rds.pem
WORKDIR /app
USER node

FROM server AS api
COPY --from=api-dependencies /repo ./
COPY --from=build /repo/packages/contracts/dist packages/contracts/dist
COPY --from=build /repo/packages/db/dist packages/db/dist
COPY --from=build /repo/apps/api/dist apps/api/dist
ENV HOST=0.0.0.0 PORT=3200
EXPOSE 3200
CMD ["node", "apps/api/dist/index.js"]

FROM server AS auth
COPY --from=build /repo/apps/auth/.next/standalone ./
COPY --from=build /repo/apps/auth/.next/static apps/auth/.next/static
ENV HOSTNAME=0.0.0.0 PORT=3100
EXPOSE 3100
CMD ["node", "apps/auth/server.js"]

FROM server AS operator-auth
COPY --from=build /repo/apps/operator-auth/.next/standalone ./
COPY --from=build /repo/apps/operator-auth/.next/static apps/operator-auth/.next/static
ENV HOSTNAME=0.0.0.0 PORT=3110
EXPOSE 3110
CMD ["node", "apps/operator-auth/server.js"]

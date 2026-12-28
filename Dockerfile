# Digest des Multi-Arch-Index von node:24.24.0-slim (bookworm), Stand 12.12.2026
# (Security-Release mit undici 7.30.4, GHSA-h5rf-4xrf-76mc, #3244).
# Ein Tag allein ist eine Behauptung, der Digest ist das Image, das gebaut wurde;
# Dependabot (docker) hebt ihn mit dem Tag. Beide FROM-Zeilen tragen denselben.
FROM node:24-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8 AS build

# Toolchain als Notnagel für native Module. Seit v13 ist
# better-sqlite3-multiple-ciphers auf Node-API gebaut und liefert die Binaries
# im Paket mit (linux-{x64,arm64}, glibc und musl) - es gibt keinen
# ABI-spezifischen Prebuild-Download mehr, den ein Quell-Build auffangen müsste.
# Erst wenn eine Plattform ohne mitgeliefertes Binary baut, greift node-gyp.
# Die Cipher-Schicht steckt im Modul selbst - ein System-SQLCipher wird nicht
# benötigt.
RUN apt-get update && apt-get install -y \
    python3 \
    make \
    g++ \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Abhängigkeiten zuerst (Docker-Layer-Caching), MIT den devDependencies: der
# Build (Vite, Phase 1a Abschnitt D) braucht sie. Puppeteer laedt hier keinen
# Chrome - er ist nur fuer die Browser-Tests da, nie im Image.
COPY package*.json .npmrc ./
ENV PUPPETEER_SKIP_DOWNLOAD=true
RUN npm ci

# Die App bauen: public/ ist die Quelle, dist/ das, was der Server ausliefert.
# Die Revision (Git-Commit des Build-Jobs) setzt der Build in dist/sw.js ein.
COPY vite.config.ts ./
COPY scripts/build/ ./scripts/build/
COPY scripts/build-third-party-notices.mjs ./scripts/
COPY public/ ./public/
ARG APP_BUILD_REVISION
RUN APP_BUILD_REVISION="${APP_BUILD_REVISION}" npm run build

# Danach nur noch, was zur Laufzeit gebraucht wird.
RUN npm prune --omit=dev

# Jede Laufzeit-Abhaengigkeit muss hier laden, auf jeder Plattform einzeln.
# 2.77.1 ging auf linux/arm64 ohne googleapis raus: npm hatte das damals
# optionale Paket still verworfen (120 statt 137 Pakete), der Build war gruen
# und der Container startete nie (#2006). Das Skript laedt alles aus
# `dependencies` per import() und bricht den Build ab, wenn eines fehlt.
COPY scripts/check-runtime-deps.mjs ./scripts/
RUN node scripts/check-runtime-deps.mjs

# ---- Runtime stage ----
FROM node:24-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8

# Der Entrypoint wechselt mit setpriv (util-linux, im Basis-Image enthalten) zum
# node-User. Kein eigenes Paket mehr wie früher gosu - aber falls ein neues
# Basis-Image setpriv nicht mehr mitbringt, bricht der Build hier ab statt erst
# der Start des Containers.
RUN setpriv --version

WORKDIR /app

# Node modules (ohne devDependencies) und die gebaute App aus der Build-Stage.
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist

# Laufzeitcode. public/ bleibt im Image: der Server importiert Module aus
# public/shared/ und liest public/locales/ (geteilter Code, Phase 4 B1).
# Ausgeliefert wird an den Browser nur dist/.
COPY package.json package-lock.json setup.js LICENSE CHANGELOG.md ./
COPY server/ ./server/
COPY public/ ./public/
COPY scripts/check-runtime-deps.mjs ./scripts/

# Node übersetzt sonst bei jedem Start alle Module neu und entfernt dabei die
# Typen der .ts-Dateien. Der Cache entsteht einmal hier und wird zur Laufzeit nur
# gelesen: er gehört root, und Node schreibt ihn mit 0600, daher das chmod.
# PORTABLE hält die Nutzer-ID aus dem Verzeichnisnamen - gebaut als root, gelesen
# von node oder einer beliebigen ID. Scheitert der Lauf, baut das Image trotzdem
# und startet nur so schnell wie ohne Cache.
ENV NODE_COMPILE_CACHE=/app/.compile-cache NODE_COMPILE_CACHE_PORTABLE=1
COPY scripts/warm-compile-cache.mjs ./scripts/
RUN timeout 300 node scripts/warm-compile-cache.mjs || echo "compile cache not filled"; \
    rm -rf /tmp/yuvomi-warm-*; mkdir -p /app/.compile-cache && chmod -R a+rX /app/.compile-cache

# Daten-Volume-Verzeichnisse anlegen (Permissions werden zur Laufzeit gesetzt)
RUN mkdir -p /data /backups /app/modules /documents

# Container-Default für das Backup-Ziel. Ohne diesen ENV fällt die App auf ihren
# Bare-Metal-Default './backups' (= /app/backups) zurück - dort hat der node-User
# keine Schreibrechte, und die Backups landeten nicht im gemounteten Volume.
# Deployments, die BACKUP_DIR selbst setzen (Compose, TrueNAS, Umbrel, Quadlet),
# überschreiben diesen Wert wie gehabt.
ENV BACKUP_DIR=/backups

# Container-Default für die Datenbank, aus demselben Grund: ohne DB_PATH läge
# yuvomi.db unter /app, wo der node-User weder die Datenbank noch die beim ersten
# Start erzeugten Secrets (.secrets daneben) anlegen darf - der Container beendete
# sich sofort. Mit diesem Default reicht ein Volume auf /data. Gesetzte Werte
# (Compose, Quadlet, Kataloge, auch das Legacy-/data/oikos.db) gelten weiter.
ENV DB_PATH=/data/yuvomi.db

# Entrypoint: korrigiert Volume-Permissions und startet als node-User
COPY entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh

# Die Build-Revision kommt aus dem unveränderlichen Git-Commit des Build-Jobs.
# Sie ist kein Installationswert und wird deshalb nicht über .env gesetzt. Erst
# nach den Dateisystem-Layern setzen, damit ein neuer Commit deren Cache behält.
ARG APP_BUILD_REVISION
ENV APP_BUILD_REVISION=${APP_BUILD_REVISION}

EXPOSE 3000

ENTRYPOINT ["/entrypoint.sh"]
CMD ["node", "server/index.js"]

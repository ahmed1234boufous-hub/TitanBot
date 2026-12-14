# TitanBot production image.
# node:22-slim (Debian) instead of alpine: Chromium (used by the optional
# ChatGPT browser mode, AI_CHATGPT_BROWSER=true) needs glibc, which alpine's
# musl libc cannot provide.
FROM node:22-slim

WORKDIR /usr/src/app

ENV NODE_ENV=production
# playwright's postinstall must not pull every bundled browser during the
# dependency install — exactly one Chromium build is installed below.
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1

# Dependencies first for better layer caching (source edits never re-download
# the browser layer).
COPY package*.json ./
RUN npm ci --omit=dev

# ChatGPT browser mode runtime: the playwright package (kept OUT of
# package.json so the committed package-lock.json stays authoritative and
# `npm ci` keeps working everywhere) + one Chromium build with its system
# libraries. Harmless while the mode is off — nothing launches a browser
# unless AI_CHATGPT_BROWSER=true.
RUN npm i --no-save playwright@1.66.0 \
    && npx playwright install --with-deps chromium

COPY . .

EXPOSE 3000

CMD ["npm", "start"]

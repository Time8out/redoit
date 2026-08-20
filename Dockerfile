# Plain Node base — Playwright's own installer (below) downloads whichever
# Chromium build matches the exact `playwright` npm version that ends up
# installed, so there's no risk of a mismatched/unpublished pre-built
# Playwright image tag (this has happened — some exact patch versions
# don't get a corresponding mcr.microsoft.com/playwright image published).
FROM node:20-bookworm-slim

WORKDIR /app

COPY package.json package-lock.json ./
COPY server/package.json server/package.json
COPY client/package.json client/package.json
RUN npm install

COPY . .

# System libraries Chromium needs, plus the browser binary itself, matched
# to the installed playwright version.
RUN npx --prefix server playwright install --with-deps chromium

RUN npm run build

ENV NODE_ENV=production
EXPOSE 4000

CMD ["npm", "run", "start"]

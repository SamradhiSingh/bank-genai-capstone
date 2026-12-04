FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY src ./src
COPY scripts ./scripts
COPY test ./test
# prompts/, eval/ and docs/ are mounted from the repository by docker-compose (read-only prompts; eval and docs receive experiment results)
USER node
EXPOSE 3007
CMD ["node", "src/index.js"]

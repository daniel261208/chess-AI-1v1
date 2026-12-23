FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
COPY client/package.json ./client/package.json
COPY server/package.json ./server/package.json
RUN npm ci --workspace server --include-workspace-root=false
COPY server ./server
WORKDIR /app/server
EXPOSE 3001
CMD ["npm", "start"]

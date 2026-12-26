FROM node:22-slim
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY . .
USER node
ENV SQLITE_PATH=/tmp/ndr.db
EXPOSE 3000
CMD ["node", "src/server.ts"]

FROM node:22-slim
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY server.js ./
COPY public ./public
ENV DATA_DIR=/app/data
EXPOSE 3000
CMD ["node", "--no-warnings", "server.js"]

# 用于部署到 Render / Railway / Fly.io 等云平台
FROM node:20-alpine
WORKDIR /app

COPY package.json ./
COPY server.js ./
COPY public ./public

RUN npm install --omit=dev

ENV NODE_ENV=production
ENV PORT=3000
EXPOSE 3000

CMD ["node", "server.js"]

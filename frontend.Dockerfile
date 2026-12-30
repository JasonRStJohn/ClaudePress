# Standalone runner for the ClaudePress layer.
# Lets you `docker compose up` from this repo without a consuming site.
# Consuming sites use their own Dockerfile and extend this layer in nuxt.config.

FROM node:24.22.1-alpine AS build
WORKDIR /app

# Install deps first for better cache hits
COPY package.json package-lock.json ./
RUN npm ci

# Copy the rest of the layer
COPY . .

ENV NODE_ENV=production
RUN npm run build

FROM node:24.22.1-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3000

COPY --from=build /app/.output /app/.output

RUN cd .output/server && node --input-type=module -e "import sharp from 'sharp'; await sharp({create:{width:2,height:2,channels:3,background:'blue'}}).webp().toBuffer()"
EXPOSE 3000
CMD ["node", ".output/server/index.mjs"]

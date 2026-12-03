FROM mcr.microsoft.com/playwright:v1.65.1-noble
WORKDIR /app
# Python for local captcha recognition (login captcha mode "本地识别", ddddocr).
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-venv && rm -rf /var/lib/apt/lists/*
COPY package*.json ./
RUN npm ci --no-audit --no-fund
# Installed before the full source copy so code changes keep this layer cached.
# Company mirror: docker compose build --build-arg PIP_INDEX_URL=https://<mirror>/simple
ARG PIP_INDEX_URL
COPY ocr ./ocr
COPY src/setup-ocr.ts ./src/setup-ocr.ts
RUN PIP_INDEX_URL="${PIP_INDEX_URL:-https://pypi.org/simple}" npm run setup:ocr
COPY . .
EXPOSE 4400
CMD ["npm", "run", "platform"]

# Costruisce un container pronto all'uso
FROM node:20-slim

# Dipendenze per Puppeteer (Chromium)
RUN apt-get update && apt-get install -y   ca-certificates fonts-liberation libasound2 libatk1.0-0 libatk-bridge2.0-0   libc6 libcairo2 libcups2 libdbus-1-3 libexpat1 libfontconfig1 libgbm1   libgcc1 libglib2.0-0 libgtk-3-0 libnss3 libnspr4 libpango-1.0-0   libpangocairo-1.0-0 libstdc++6 libx11-6 libx11-xcb1 libxcb1 libxcomposite1   libxcursor1 libxdamage1 libxext6 libxfixes3 libxi6 libxrandr2 libxrender1   libxss1 libxtst6 lsb-release wget xdg-utils && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json /app
RUN npm install --omit=dev

COPY . /app

ENV PUPPETEER_SKIP_DOWNLOAD=true
# Puppeteer cercherà Chromium di sistema (installato dai pacchetti sopra)

EXPOSE 3000
CMD ["npm", "start"]

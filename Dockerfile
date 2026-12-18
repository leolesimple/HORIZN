FROM node:24-alpine

WORKDIR /app

COPY package*.json ./
RUN npm install --production

COPY . .

# json/arrets-stopPoint.json est suivi par Git LFS : sans `git lfs pull`, le COPY embarque
# un pointeur de ~130 octets. On échoue le build plutôt que de publier une image sans référentiel.
RUN [ "$(wc -c < json/arrets-stopPoint.json)" -gt 1000000 ] || (echo "json/arrets-stopPoint.json est un pointeur LFS (git lfs pull requis)" >&2; exit 1)

HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD node -e "require('http').get('http://localhost:${PORT:-3003}/health', r => { let d=''; r.on('data',c=>d+=c); r.on('end',()=>{ try{console.log(JSON.parse(d).status)}catch{}; process.exit(r.statusCode===200?0:1); }); }).on('error',()=>process.exit(1))"

# Réimport GTFS planifié par l'application (GTFSRefreshService)
ENV GTFS_AUTO_REFRESH=1

EXPOSE 3003

CMD ["node", "js/index.js"]

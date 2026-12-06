FROM node:24-alpine
WORKDIR /app
RUN mkdir -p /data/reports && chown -R node:node /data
COPY --chown=node:node package.json ./package.json
COPY --chown=node:node support/server.mjs ./support/server.mjs
COPY --chown=node:node src/electron/lib/support-contract.ts ./src/electron/lib/support-contract.ts
USER node
ENV PORT=8787 SUPPORT_BIND=0.0.0.0 SUPPORT_DATA_DIR=/data/reports
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 CMD node -e "fetch('http://127.0.0.1:8787/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "support/server.mjs"]

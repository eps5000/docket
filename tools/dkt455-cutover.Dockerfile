ARG BASE
FROM ${BASE}
COPY --chown=root:root tools/dkt455-cutover-rehearsal.mjs /app/tools/dkt455-cutover-rehearsal.mjs
ENV DKT455_REHEARSAL_CONTAINER=1
ENTRYPOINT ["node", "/app/tools/dkt455-cutover-rehearsal.mjs"]

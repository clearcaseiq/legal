ARG BASE_WEB
FROM ${BASE_WEB} AS candidate
FROM candidate

LABEL org.opencontainers.image.title="ClearCaseIQ QA intake preview"
COPY deploy/qa-intake-preview/site/ /app/app/public/intake-preview/
COPY --from=candidate /app/app/.next/static/media/586e57b3d60ee73a-s.p.woff2 /app/app/public/intake-preview/assets/inter.woff2
COPY --from=candidate /app/app/.next/static/media/6ac3dbe6bb7c591d-s.p.woff2 /app/app/public/intake-preview/assets/fraunces.woff2

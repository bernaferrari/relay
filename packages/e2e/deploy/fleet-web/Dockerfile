# Use the generated release as the build context. Pass a reviewed base
# image digest with --build-arg NODE_IMAGE=... for reproducible deployments.
ARG NODE_IMAGE=node:24-bookworm-slim
FROM ${NODE_IMAGE}
ENV NODE_ENV=production
WORKDIR /opt/relay-web
COPY fleet.mjs ./
COPY dist-fleet/ ./dist-fleet/
RUN chmod -R a+rX /opt/relay-web
USER 1000:1000
EXPOSE 8791
ENTRYPOINT ["node","fleet.mjs","--assets","/opt/relay-web/dist-fleet","--host","0.0.0.0","--config","/etc/relay-web/web.json"]

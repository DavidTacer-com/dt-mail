# Stamps an image CI already built with the commit it is released as (TASK-040, ADR-056). Adds no filesystem layer:
# only ENV, a label and the config change, so the layer digests (the code) stay those that CI built and tested.
# docker build -f infra/deploy/relabel.Dockerfile --pull=false --build-arg BASE=<local image> --build-arg GIT_SHA=<sha> .
ARG BASE
FROM ${BASE}
ARG GIT_SHA
ENV DT_GIT_SHA=${GIT_SHA}
LABEL org.opencontainers.image.revision=${GIT_SHA}

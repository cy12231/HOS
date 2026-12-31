# 与原部署共用 PostgreSQL 17 Alpine 的用户、目录和运行库。
FROM postgres:17-alpine AS pg
FROM pg AS build
RUN apk add --no-cache build-base git ca-certificates \
    && git clone --branch v1.0.0 --depth 1 https://github.com/pgvector/pgvector.git /src \
    && make -C /src OPTFLAGS="" with_llvm=no \
    && make -C /src OPTFLAGS="" with_llvm=no DESTDIR=/extension install

FROM pg
COPY --from=build /extension/ /
RUN test -s "$(pg_config --pkglibdir)/vector.so" \
    && test -s "$(pg_config --sharedir)/extension/vector.control"

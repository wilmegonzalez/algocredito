FROM postgres:17-bookworm AS pg17
FROM node:24-bookworm-slim
RUN apt-get -o Acquire::ForceIPv4=true -o Acquire::http::Timeout=15 -o Acquire::Retries=0 update \
 && apt-get -o Acquire::ForceIPv4=true -o Acquire::http::Timeout=15 -o Acquire::Retries=0 install -y -qq postgresql postgresql-client python3 rsync \
 && rm -rf /var/lib/apt/lists/*
COPY --from=pg17 /usr/lib/postgresql/17 /usr/lib/postgresql/17
COPY --from=pg17 /usr/share/postgresql/17 /usr/share/postgresql/17
COPY --from=pg17 /usr/share/postgresql/postgresql.conf.sample /usr/share/postgresql/postgresql.conf.sample
COPY --from=pg17 /usr/lib/*-linux-gnu/libpq.so.5* /tmp/pg17-libpq/
RUN cp -a /tmp/pg17-libpq/* "/usr/lib/$(uname -m)-linux-gnu/" && rm -rf /tmp/pg17-libpq
ENV PATH=/usr/lib/postgresql/17/bin:$PATH

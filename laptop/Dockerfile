# A world laptop: Node 22 and Docker, with Docker's containers on world time.
# Every container the laptop's Docker starts runs in a gVisor sandbox with the Tesseract time-skipping patch
# (engine/gvisor). Time runs at real speed until the world runs its clock ahead (`worldtime advance 168h`); the
# programs inside never see a flag or a knob. Build context: this directory plus tesseract-time-skip.patch
# (copied in from engine/gvisor by whoever builds it).
FROM golang:1.24-bookworm AS gvisor
ARG GVISOR_COMMIT=1ac1e607b563c65b0e430c93213e9b58e52bc764
ARG GVISOR_RELEASE=20261109
COPY tesseract-time-skip.patch /patch
RUN git clone -q --filter=blob:none --branch go https://github.com/google/gvisor.git /g \
 && cd /g && git checkout -q "$GVISOR_COMMIT" && git apply /patch
WORKDIR /g
ENV CGO_ENABLED=0 GOTOOLCHAIN=auto
RUN go build -o /out/runsc ./runsc \
 && go build -o /out/gvisor-bin/gvisor_sentry ./runsc/cmd/sentry \
 && go build -o /out/gvisor-bin/checkpointgofer ./runsc/checkpointgofer \
 && go build -o /out/gvisor-bin/runsc-netgofer ./runsc/cmd/netgofer \
 && go build -o /out/tesscoord ./tools/tesscoord
RUN apt-get update -qq && apt-get install -y -qq bzip2 >/dev/null \
 && url=https://storage.googleapis.com/gvisor/releases/release/$GVISOR_RELEASE/x86_64 \
 && cd /tmp && curl -fsSLO "$url/gvisor.tar.bz2" && curl -fsSLO "$url/gvisor.tar.bz2.sha512" && sha512sum -c gvisor.tar.bz2.sha512 \
 && mkdir /tmp/x && tar -xjf gvisor.tar.bz2 -C /tmp/x \
 && for f in gvisor-sentry-prewarmer runsc-fd-parking gvisor-proc-umounter runsc-metric-server; do cp /tmp/x/gvisor-bin/$f /out/gvisor-bin/; done

FROM node:22-bookworm
RUN apt-get update -qq && apt-get install -y -qq ca-certificates curl gnupg git jq iptables procps less vim-tiny sudo >/dev/null \
 && install -m 0755 -d /etc/apt/keyrings \
 && curl -fsSL https://download.docker.com/linux/debian/gpg -o /etc/apt/keyrings/docker.asc \
 && echo "deb [arch=amd64 signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/debian bookworm stable" > /etc/apt/sources.list.d/docker.list \
 && apt-get update -qq && apt-get install -y -qq docker-ce docker-ce-cli containerd.io docker-compose-plugin docker-buildx-plugin >/dev/null \
 && rm -rf /var/lib/apt/lists/* \
 && userdel -r node && useradd -m -s /bin/bash -G docker pat && echo 'pat ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/pat
COPY --from=gvisor /out /opt/tess
COPY runsc-world worldtime entrypoint.sh /usr/local/bin/
# The build context may come as a ConfigMap, which keeps no file modes.
RUN chmod 0755 /usr/local/bin/runsc-world /usr/local/bin/worldtime /usr/local/bin/entrypoint.sh
COPY daemon.json /etc/docker/daemon.json
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]

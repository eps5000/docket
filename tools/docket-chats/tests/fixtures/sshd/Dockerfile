FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends openssh-server git && rm -rf /var/lib/apt/lists/*
RUN useradd -u 2000 -m -p '*' -s /bin/sh worker
RUN mkdir -p /run/sshd /root/.ssh /home/worker/.ssh && chmod 700 /root/.ssh /home/worker/.ssh && chown worker:worker /home/worker/.ssh
COPY start.sh /usr/local/bin/start-docket-test-sshd
RUN chmod 755 /usr/local/bin/start-docket-test-sshd
EXPOSE 22
CMD ["/usr/local/bin/start-docket-test-sshd"]

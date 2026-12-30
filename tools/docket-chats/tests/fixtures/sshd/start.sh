#!/bin/sh
set -eu
for home in /root /home/worker; do
  printf '%s\n' "$AUTHORIZED_KEY" > "$home/.ssh/authorized_keys"
  chmod 600 "$home/.ssh/authorized_keys"
done
chown worker:worker /home/worker/.ssh/authorized_keys
git config --global --add safe.directory /workspace/origin.git
exec /usr/sbin/sshd -D -e -o PermitRootLogin=prohibit-password -o PasswordAuthentication=no -o AllowTcpForwarding="${ALLOW_FORWARDING:-remote}" -o MaxStartups=100 -o GatewayPorts="${GATEWAY_PORTS:-no}"

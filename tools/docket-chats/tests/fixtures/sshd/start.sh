#!/bin/sh
set -eu
printf '%s\n' "$AUTHORIZED_KEY" > /root/.ssh/authorized_keys
chmod 600 /root/.ssh/authorized_keys
git config --global --add safe.directory /workspace/origin.git
exec /usr/sbin/sshd -D -e -o PermitRootLogin=prohibit-password -o PasswordAuthentication=no -o AllowTcpForwarding=remote -o GatewayPorts="${GATEWAY_PORTS:-no}"

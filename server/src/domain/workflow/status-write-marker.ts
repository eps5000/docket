/** The test database's trigger observes this connection-local marker. Only the
 * two workflow status writers set it, for exactly the update statement. */
const active = new WeakMap<object, number>();

export function workflowStatusWriteActive(connection: object): boolean {
  return (active.get(connection) ?? 0) > 0;
}

export function withWorkflowStatusWrite<T>(connection: object, write: () => T): T {
  active.set(connection, (active.get(connection) ?? 0) + 1);
  try {
    return write();
  } finally {
    const remaining = (active.get(connection) ?? 1) - 1;
    if (remaining) active.set(connection, remaining);
    else active.delete(connection);
  }
}

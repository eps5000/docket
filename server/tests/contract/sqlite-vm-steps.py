"""Count SQLite VM instructions for read statements against a test database.

Python's sqlite3 progress handler reports work done inside SQLite, including
rows visited by an indexed aggregate that returns only one row to JavaScript.
"""

import json
import sqlite3
import sys


def main():
    db_path = sys.argv[1]
    statements = json.load(sys.stdin)
    connection = sqlite3.connect(db_path)
    connection.execute("PRAGMA query_only = ON")
    steps = []
    try:
        for statement in statements:
            count = 0

            def progress():
                nonlocal count
                count += 1
                return 0

            arguments = statement["args"]
            bindings = arguments[0] if len(arguments) == 1 and isinstance(arguments[0], dict) else arguments
            connection.set_progress_handler(progress, 1)
            try:
                connection.execute(statement["query"], bindings).fetchall()
            finally:
                connection.set_progress_handler(None, 0)
            steps.append(count)
    finally:
        connection.close()
    json.dump(steps, sys.stdout)


if __name__ == "__main__":
    main()

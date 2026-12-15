import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import {
  CLASSIFIED_TABLES,
  GROUP_TABLES,
  MACHINE_LOCAL_TABLES,
  REBUILT_TABLES,
  SPECIAL_TABLES,
  THREAD_TABLES,
} from "./tables.ts";

it.effect("says what a history archive does with every table", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const tables = (yield* sql<{ readonly name: string }>`
      SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'
    `).map((row) => row.name);

    // A new table lands here: decide in tables.ts whether threads need it on another machine.
    expect(tables.filter((name) => !CLASSIFIED_TABLES.has(name))).toEqual([]);
    expect([...CLASSIFIED_TABLES].filter((name) => !tables.includes(name))).toEqual([]);
    expect(CLASSIFIED_TABLES.size).toBe(
      THREAD_TABLES.length +
        GROUP_TABLES.length +
        REBUILT_TABLES.length +
        MACHINE_LOCAL_TABLES.length +
        SPECIAL_TABLES.length,
    );
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

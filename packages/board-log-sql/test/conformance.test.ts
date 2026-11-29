import { boardLogConformance } from "@mighty-board/board/log-conformance";

import { postgresLog, sqliteLog } from "./world.ts";

boardLogConformance("sql on SQLite :memory:", sqliteLog("conformance"));

const postgresUrl = process.env.TEST_DATABASE_URL;

if (postgresUrl !== undefined && postgresUrl !== "") {
  boardLogConformance("sql on Postgres", postgresLog(postgresUrl));
}

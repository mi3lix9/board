import { boardLogConformance } from "@mighty-board/board/log-conformance";

import { logLayer } from "./world.ts";

boardLogConformance("domain in-memory", logLayer("conformance"));

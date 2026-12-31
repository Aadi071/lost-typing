import type { Problem } from "../types.js";
import { back } from "./back.js";
import { refresh } from "./refresh.js";
import { saveFails } from "./save-fails.js";
import { sessionEnds } from "./session-ends.js";

export const PROBLEMS: Problem[] = [...saveFails, sessionEnds, refresh, back];

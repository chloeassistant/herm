import type { HermPlugin } from "./types"
import clock from "./bundled/clock"
import files from "./bundled/files"
import codingAgent from "./bundled/coding-agent"

export const INTERNAL: ReadonlyArray<HermPlugin> = [
  clock,
  files,
  codingAgent,
]

// Where the differential tests find third-party tools and example songs, and when a missing tool is an error.
//
// Every location comes from an environment variable (set by scripts/fetch-differential-tools.mjs in CI) with the
// directories of the local development machine as fallback. The tests skip when a tool is missing, except when the
// tool's variable is set or SIDWAVE_DIFFERENTIAL=1: then a missing tool means the setup is broken, and the test file
// throws instead of skipping silently.
import path from "node:path";
import { homeDirectory } from "./home.mjs";

const LOCAL = path.join(homeDirectory(), ".c64bridge/sidwave-standalone");

/** Local fallback paths. They are the checkouts the thresholds of the differential tests were measured with. */
export const FALLBACK = {
  GT2RELOC: path.join(LOCAL, "tools/goattracker2-upstream-2.77/linux/gt2reloc"),
  SIDWAVE_GT_EXAMPLES: path.join(LOCAL, "tools/goattracker2-upstream-2.77/examples"),
  SIDWAVE_CHEESECUTTER_DIR: path.join(LOCAL, "research-src/theyamo_CheeseCutter"),
  SIDWAVE_CHEESECUTTER_STEREO_DIR: path.join(LOCAL, "research-src/theyamo_CheeseCutter-stereo"),
  SIDWAVE_SF2_DIR: path.join(LOCAL, "research-src/Chordian_sidfactory2"),
  SIDWAVE_SIDWIZARD_DIR: path.join(LOCAL, "research-src/anarkiwi_sid-wizard"),
  SIDWAVE_HVSC_DIR: path.join(homeDirectory(), "dev/c64/C64Music"),
};

/** The path of a tool: the environment variable when set, else the local fallback. */
export const toolPath = (name, env = process.env) => env[name] || FALLBACK[name];

/** True when a missing tool must be an error rather than a skip. `names` are the variables that locate it. */
export const isRequired = (names = [], env = process.env) => env.SIDWAVE_DIFFERENTIAL === "1" || names.some((n) => Boolean(env[n]));

/**
 * The value for the `skip` option of a test. Returns false when `available`. Otherwise it returns `reason` as a skip
 * message, or throws when the tool is required (see isRequired).
 */
export function skipUnless(names, available, reason, env = process.env) {
  const list = Array.isArray(names) ? names : [names];
  if (available) return false;
  if (isRequired(list, env)) throw new Error(`differential test setup is broken: ${reason} (${list.join(", ")} is set or SIDWAVE_DIFFERENTIAL=1, so the tests must not be skipped)`);
  return reason;
}

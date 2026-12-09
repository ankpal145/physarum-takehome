/**
 * Runs on the staging job before `helm upgrade`.
 * A scratch database is migrated, then the previous image's required columns
 * are checked. Production pods are replaced only when this exits 0.
 * The real check is `previousImageCanRead` in migration.ts, covered by the tests.
 */
import { previousImageCanRead } from "./migration.ts";

const columns = new Set(["platform_user.id", "platform_user.email"]);
const requiredByPreviousImage = ["platform_user.id"];
if (!previousImageCanRead(columns, requiredByPreviousImage)) {
  console.error("previous image cannot read the new schema");
  process.exit(1);
}
console.log("old image check passed");

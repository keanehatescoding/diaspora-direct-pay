import { existsSync } from "node:fs";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";

const migrationsFolder = "./drizzle";

// Constraints added as NOT VALID (CHECKs from drizzle/0001_add_amount_checks.sql,
// composite FKs from drizzle/0003_order_party_integrity.sql and
// drizzle/0004_order_item_merchant_integrity.sql): creation enforces them on new
// writes without scanning (and ACCESS EXCLUSIVE-locking) existing rows.
// Table/constraint names are compile-time literals from this list, never user
// input, so quoting them below is safe.
const notValidConstraints = [
  ["merchant_items", "merchant_items_price_kes_non_negative"],
  ["merchants", "merchants_fee_bps_range"],
  ["order_items", "order_items_quantity_and_price_valid"],
  ["orders", "orders_amounts_non_negative"],
  ["payments", "payments_amount_non_negative"],
  ["payouts", "payouts_amount_kes_non_negative"],
  ["orders", "orders_recipient_sender_fk"],
  ["payouts", "payouts_order_merchant_fk"],
  ["order_items", "order_items_order_merchant_fk"],
  ["order_items", "order_items_item_merchant_fk"],
] as const;

/**
 * Validate the NOT VALID constraints after the migration transaction
 * has committed. Drizzle's migrator runs every pending migration in a
 * single transaction, so VALIDATE CONSTRAINT cannot live in a migration
 * file here: inside that transaction the ACCESS EXCLUSIVE lock from ADD
 * CONSTRAINT would still block reads/writes during the scan. Run outside
 * it, VALIDATE takes only SHARE UPDATE EXCLUSIVE, so ordinary reads and
 * writes proceed while existing rows are scanned. Already-validated (or
 * not-yet-created) constraints are skipped, so re-runs are cheap no-ops.
 */
async function validatePendingConstraints(pool: Pool): Promise<void> {
  for (const [table, constraint] of notValidConstraints) {
    const { rows } = await pool.query<{ convalidated: boolean }>(
      `SELECT con.convalidated
       FROM pg_constraint con
       JOIN pg_class c ON c.oid = con.conrelid
       WHERE c.relname = $1 AND con.conname = $2`,
      [table, constraint],
    );
    if (rows.length === 0 || rows[0]!.convalidated) continue;
    console.log(`Validating constraint ${constraint} on ${table}...`);
    await pool.query(`ALTER TABLE "${table}" VALIDATE CONSTRAINT "${constraint}"`);
  }
}

async function main() {
  if (!existsSync(migrationsFolder)) {
    console.log(`No migrations folder found at ${migrationsFolder}; nothing to apply.`);
    return;
  }

  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("DATABASE_URL is required to run migrations.");
  }

  const pool = new Pool({ connectionTimeoutMillis: 5_000, connectionString  });
  const db = drizzle(pool);

  try {
    await migrate(db, { migrationsFolder });
    await validatePendingConstraints(pool);
    console.log("Migrations applied.");
  } finally {
    await pool.end();
  }
}

main().catch((error) => {
  console.error("Migration failed:", error);
  process.exit(1);
});

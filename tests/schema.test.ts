import { SQL, StringChunk } from "drizzle-orm";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import {
  categoryKindEnum,
  merchantItems,
  merchants,
  orderItems,
  orderStatusEnum,
  orders,
  paymentChannelEnum,
  paymentStatusEnum,
  payments,
  payoutStatusEnum,
  payouts,
  recipients,
  users,
} from "../src/db/schema";

function columns(table: PgTable): string[] {
  return getTableConfig(table).columns.map((c) => c.name);
}

function renderChunk(chunk: unknown): string {
  if (typeof chunk === "string") return chunk;
  if (chunk instanceof StringChunk) return chunk.value.join("");
  if (chunk instanceof SQL) return chunk.queryChunks.map(renderChunk).join("");
  if (
    chunk &&
    typeof chunk === "object" &&
    "name" in chunk &&
    typeof (chunk as { name: unknown }).name === "string"
  ) {
    return (chunk as { name: string }).name;
  }
  if (
    chunk &&
    typeof chunk === "object" &&
    "value" in chunk &&
    typeof (chunk as { value: unknown }).value !== "object"
  ) {
    return String((chunk as { value: unknown }).value);
  }
  return "";
}

function uniqueIndexes(
  table: PgTable,
): { name: string; columns: string[]; where: string | null }[] {
  return getTableConfig(table)
    .indexes.filter((i) => i.config.unique)
    .map((i) => ({
      name: i.config.name ?? "",
      columns: i.config.columns.map(renderChunk).filter((c) => c.length > 0),
      where: i.config.where ? renderChunk(i.config.where) : null,
    }));
}

function foreignKeys(
  table: PgTable,
): Record<string, { table: string; onDelete?: string }> {
  const map: Record<string, { table: string; onDelete?: string }> = {};
  for (const fk of getTableConfig(table).foreignKeys) {
    const ref = fk.reference();
    const column = ref.columns.map((c) => c.name).join(",");
    map[column] = {
      table: getTableConfig(ref.foreignTable).name,
      onDelete: fk.onDelete,
    };
  }
  return map;
}

function checks(table: PgTable): { name: string; expression: string }[] {
  return getTableConfig(table).checks.map((c) => ({
    name: c.name,
    expression: renderChunk(c.value),
  }));
}

describe("enum vocabulary", () => {
  it("locks the order lifecycle states", () => {
    expect(orderStatusEnum.enumValues).toEqual([
      "pending_payment",
      "paid",
      "fulfilled",
      "cancelled",
      "refunded",
    ]);
  });

  it("locks the accepted payment channels", () => {
    expect(paymentChannelEnum.enumValues).toEqual([
      "card",
      "ach",
      "wise",
      "mpesa",
    ]);
  });

  it("locks payment and payout statuses", () => {
    expect(paymentStatusEnum.enumValues).toEqual([
      "pending",
      "succeeded",
      "failed",
    ]);
    expect(payoutStatusEnum.enumValues).toEqual(["pending", "paid", "failed"]);
  });

  it("locks the value-in-kind categories", () => {
    expect(categoryKindEnum.enumValues).toEqual([
      "groceries",
      "fuel",
      "pharmacy",
      "utilities",
      "school_fees",
      "medical",
      "airtime",
      "other",
    ]);
  });
});

describe("identity and idempotency constraints", () => {
  it("enforces case-insensitive unique user emails", () => {
    expect(uniqueIndexes(users)).toContainEqual({
      name: "users_email_lower_idx",
      columns: ["lower(email)"],
      where: null,
    });
  });

  it("enforces unique merchant slugs", () => {
    expect(uniqueIndexes(merchants)).toContainEqual({
      name: "merchants_slug_idx",
      columns: ["slug"],
      where: null,
    });
  });

  it("enforces unique order pickup codes", () => {
    expect(uniqueIndexes(orders)).toContainEqual({
      name: "orders_pickup_code_idx",
      columns: ["pickup_code"],
      where: null,
    });
  });

  it("enforces unique payment references so retries cannot double-charge", () => {
    expect(uniqueIndexes(payments)).toContainEqual({
      name: "payments_reference_idx",
      columns: ["reference"],
      where: null,
    });
  });

  it("enforces unique payout external refs only when present", () => {
    expect(uniqueIndexes(payouts)).toContainEqual({
      name: "payouts_external_ref_idx",
      columns: ["external_ref"],
      where: "external_ref IS NOT NULL",
    });
  });

  it("allows at most one non-failed payout per order so a merchant is paid once", () => {
    expect(uniqueIndexes(payouts)).toContainEqual({
      name: "payouts_order_active_idx",
      columns: ["order_id"],
      where: "status <> 'failed'",
    });
  });
});

describe("cross-party ownership", () => {
  function compositeForeignKey(table: PgTable, name: string) {
    const fk = getTableConfig(table).foreignKeys.find((f) => f.getName() === name);
    if (!fk) return undefined;
    const ref = fk.reference();
    return {
      columns: ref.columns.map((c) => c.name),
      table: getTableConfig(ref.foreignTable).name,
      foreignColumns: ref.foreignColumns.map((c) => c.name),
      onDelete: fk.onDelete,
    };
  }

  it("only lets a sender order for their own recipients", () => {
    expect(compositeForeignKey(orders, "orders_recipient_sender_fk")).toEqual({
      columns: ["recipient_id", "sender_id"],
      table: "recipients",
      foreignColumns: ["id", "sender_id"],
      onDelete: "restrict",
    });
    expect(uniqueIndexes(recipients)).toContainEqual({
      name: "recipients_id_sender_idx",
      columns: ["id", "sender_id"],
      where: null,
    });
  });

  it("only pays out to the merchant that owns the order", () => {
    expect(compositeForeignKey(payouts, "payouts_order_merchant_fk")).toEqual({
      columns: ["order_id", "merchant_id"],
      table: "orders",
      foreignColumns: ["id", "merchant_id"],
      onDelete: "restrict",
    });
    expect(uniqueIndexes(orders)).toContainEqual({
      name: "orders_id_merchant_idx",
      columns: ["id", "merchant_id"],
      where: null,
    });
  });

  it("only allows order items from the order's merchant", () => {
    expect(compositeForeignKey(orderItems, "order_items_order_merchant_fk")).toEqual({
      columns: ["order_id", "merchant_id"],
      table: "orders",
      foreignColumns: ["id", "merchant_id"],
      onDelete: "cascade",
    });
    expect(compositeForeignKey(orderItems, "order_items_item_merchant_fk")).toEqual({
      columns: ["item_id", "merchant_id"],
      table: "merchant_items",
      foreignColumns: ["id", "merchant_id"],
      onDelete: "restrict",
    });
    expect(uniqueIndexes(merchantItems)).toContainEqual({
      name: "merchant_items_id_merchant_idx",
      columns: ["id", "merchant_id"],
      where: null,
    });
  });
});

describe("foreign key delete semantics", () => {
  it("restricts deleting senders, recipients or merchants with orders", () => {
    const fks = foreignKeys(orders);
    expect(fks.sender_id).toEqual({ table: "users", onDelete: "restrict" });
    expect(fks.recipient_id).toEqual({
      table: "recipients",
      onDelete: "restrict",
    });
    expect(fks.merchant_id).toEqual({
      table: "merchants",
      onDelete: "restrict",
    });
  });

  it("cascades order deletion to payments but restricts payouts", () => {
    expect(foreignKeys(payments).order_id).toEqual({
      table: "orders",
      onDelete: "cascade",
    });
    expect(foreignKeys(payouts).order_id).toEqual({
      table: "orders",
      onDelete: "restrict",
    });
  });

  it("indexes payments by order for cascade deletes and lookups", () => {
    const idx = getTableConfig(payments)
      .indexes.find((i) => i.config.name === "payments_order_idx");
    expect(idx).toBeDefined();
    expect(idx?.config.columns.map(renderChunk)).toEqual(["order_id"]);
    expect(idx?.config.unique).toBeFalsy();
  });

  it("cascades user deletion to their recipients", () => {
    expect(foreignKeys(recipients).sender_id).toEqual({
      table: "users",
      onDelete: "cascade",
    });
  });

  it("cascades merchant deletion to its items but restricts order items", () => {
    expect(foreignKeys(merchantItems).merchant_id).toEqual({
      table: "merchants",
      onDelete: "cascade",
    });
    expect(foreignKeys(orders).merchant_id.onDelete).toBe("restrict");
  });
});

describe("amount check constraints", () => {
  it("rejects negative merchant fees and fees above 100%", () => {
    expect(checks(merchants)).toEqual([
      {
        name: "merchants_fee_bps_range",
        expression: "fee_bps >= 0 AND fee_bps <= 10000",
      },
    ]);
  });

  it("rejects negative item prices and non-positive order quantities", () => {
    expect(checks(merchantItems)).toEqual([
      {
        name: "merchant_items_price_kes_non_negative",
        expression: "price_kes >= 0",
      },
    ]);
    expect(checks(orderItems)).toEqual([
      {
        name: "order_items_quantity_and_price_valid",
        expression: "quantity > 0 AND price_kes >= 0",
      },
    ]);
  });

  it("rejects negative order amounts and a non-positive FX rate", () => {
    const [orderCheck] = checks(orders);
    expect(orderCheck.name).toBe("orders_amounts_non_negative");
    expect(orderCheck.expression).toBe(
      "sender_amount >= 0 AND merchant_amount_kes >= 0 AND fee_kes >= 0 AND fx_rate_ppm > 0",
    );
  });

  it("rejects negative payment and payout amounts", () => {
    expect(checks(payments)).toEqual([
      {
        name: "payments_amount_non_negative",
        expression: "amount >= 0",
      },
    ]);
    expect(checks(payouts)).toEqual([
      {
        name: "payouts_amount_kes_non_negative",
        expression: "amount_kes >= 0",
      },
    ]);
  });
});

describe("column typing", () => {
  it("types enum-backed columns with their enum", () => {
    const status = getTableConfig(orders).columns.find(
      (c) => c.name === "status",
    );
    expect(status?.columnType).toBe("PgEnumColumn");
    expect((status as { enumValues: string[] }).enumValues).toEqual(
      orderStatusEnum.enumValues,
    );

    const kind = getTableConfig(merchants).columns.find(
      (c) => c.name === "kind",
    );
    expect(kind?.columnType).toBe("PgEnumColumn");
    expect((kind as { enumValues: string[] }).enumValues).toEqual(
      categoryKindEnum.enumValues,
    );
  });

  it("keeps money and FX columns present and non-null", () => {
    const names = columns(orders);
    expect(names).toEqual(
      expect.arrayContaining([
        "sender_amount",
        "sender_currency",
        "merchant_amount_kes",
        "fee_kes",
        "fx_rate_ppm",
      ]),
    );
    for (const name of [
      "sender_amount",
      "merchant_amount_kes",
      "fee_kes",
      "fx_rate_ppm",
    ]) {
      const column = getTableConfig(orders).columns.find(
        (c) => c.name === name,
      );
      expect(column?.notNull).toBe(true);
    }
  });
});

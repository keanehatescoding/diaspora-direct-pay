ALTER TABLE "order_items" ADD COLUMN "merchant_id" uuid;--> statement-breakpoint
UPDATE "order_items"
SET "merchant_id" = "orders"."merchant_id"
FROM "orders"
WHERE "order_items"."order_id" = "orders"."id";--> statement-breakpoint
ALTER TABLE "order_items" ALTER COLUMN "merchant_id" SET NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "merchant_items_id_merchant_idx" ON "merchant_items" USING btree ("id","merchant_id");--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_order_merchant_fk" FOREIGN KEY ("order_id","merchant_id") REFERENCES "public"."orders"("id","merchant_id") ON DELETE cascade ON UPDATE no action NOT VALID;--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_item_merchant_fk" FOREIGN KEY ("item_id","merchant_id") REFERENCES "public"."merchant_items"("id","merchant_id") ON DELETE restrict ON UPDATE no action NOT VALID;

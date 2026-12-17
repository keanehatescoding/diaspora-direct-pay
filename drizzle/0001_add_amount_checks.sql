ALTER TABLE "merchant_items" ADD CONSTRAINT "merchant_items_price_kes_non_negative" CHECK ("merchant_items"."price_kes" >= 0) NOT VALID;--> statement-breakpoint
ALTER TABLE "merchants" ADD CONSTRAINT "merchants_fee_bps_range" CHECK ("merchants"."fee_bps" >= 0 AND "merchants"."fee_bps" <= 10000) NOT VALID;--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_quantity_and_price_valid" CHECK ("order_items"."quantity" > 0 AND "order_items"."price_kes" >= 0) NOT VALID;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_amounts_non_negative" CHECK ("orders"."sender_amount" >= 0 AND "orders"."merchant_amount_kes" >= 0 AND "orders"."fee_kes" >= 0 AND "orders"."fx_rate_ppm" > 0) NOT VALID;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_amount_non_negative" CHECK ("payments"."amount" >= 0) NOT VALID;--> statement-breakpoint
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_amount_kes_non_negative" CHECK ("payouts"."amount_kes" >= 0) NOT VALID;

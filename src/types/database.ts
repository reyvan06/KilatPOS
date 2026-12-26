/**
 * Tipe database KilatPOS - mencerminkan supabase/migrations/0001 & 0002.
 * Ditulis manual agar tidak butuh Supabase CLI di StackBlitz. Bila skema berubah,
 * perbarui file ini (atau generate: `supabase gen types typescript`).
 */

export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[]

export type UserRole = 'owner' | 'manager' | 'cashier'
export type PaymentMethod = 'cash' | 'qris' | 'transfer' | 'debit'
export type TransactionStatus = 'completed' | 'voided' | 'refunded'
export type ShiftStatus = 'open' | 'closed'
export type StockMovementType = 'sale' | 'void' | 'purchase' | 'adjustment' | 'opname'
export type OpnameStatus = 'draft' | 'finalized'
export type PaperSize = '58mm' | '80mm'

// ----------------------------------------------------------------------------
// Row types (numeric Postgres dikembalikan PostgREST sebagai number)
// ----------------------------------------------------------------------------
export type StoreRow = {
  id: string
  name: string
  address: string | null
  phone: string | null
  logo_url: string | null
  currency: string
  tax_rate: number
  receipt_header: string | null
  receipt_footer: string | null
  paper_size: PaperSize
  open_drawer_on_cash: boolean
  /** String QRIS statis merchant (migrasi 0004). */
  qris_static?: string | null
  created_by: string | null
  created_at: string
  updated_at: string
}

export type ProfileRow = {
  id: string
  store_id: string
  full_name: string
  role: UserRole
  is_active: boolean
  created_at: string
  updated_at: string
}

export type CategoryRow = {
  id: string
  store_id: string
  name: string
  sort_order: number
  created_at: string
  updated_at: string
}

export type ProductRow = {
  id: string
  store_id: string
  category_id: string | null
  sku: string
  name: string
  description: string | null
  image_url: string | null
  cost_price: number
  selling_price: number
  stock: number
  min_stock: number
  track_stock: boolean
  has_variants: boolean
  is_active: boolean
  created_at: string
  updated_at: string
}

export type ProductVariantRow = {
  id: string
  store_id: string
  product_id: string
  name: string
  sku: string | null
  cost_price: number
  selling_price: number
  stock: number
  is_active: boolean
  created_at: string
  updated_at: string
}

export type ProductBarcodeRow = {
  id: string
  store_id: string
  product_id: string
  variant_id: string | null
  barcode: string
  is_generated: boolean
  created_at: string
}

export type ShiftRow = {
  id: string
  store_id: string
  cashier_id: string
  status: ShiftStatus
  opening_cash: number
  expected_cash: number | null
  closing_cash: number | null
  cash_difference: number | null
  note: string | null
  opened_at: string
  closed_at: string | null
}

export type TransactionRow = {
  id: string
  store_id: string
  shift_id: string | null
  cashier_id: string
  invoice_no: string
  status: TransactionStatus
  subtotal: number
  discount_total: number
  tax_total: number
  grand_total: number
  total_cost: number
  amount_paid: number
  change_amount: number
  note: string | null
  void_reason: string | null
  voided_at: string | null
  voided_by: string | null
  client_created_at: string
  created_at: string
}

export type TransactionItemRow = {
  id: string
  store_id: string
  transaction_id: string
  product_id: string | null
  variant_id: string | null
  product_name: string
  variant_name: string | null
  sku: string | null
  quantity: number
  unit_price: number
  unit_cost: number
  discount_amount: number
  line_total: number
}

export type TransactionPaymentRow = {
  id: string
  store_id: string
  transaction_id: string
  method: PaymentMethod
  amount: number
  reference: string | null
  created_at: string
}

export type HeldOrderRow = {
  id: string
  store_id: string
  cashier_id: string
  label: string | null
  cart: Json
  created_at: string
}

export type StockMovementRow = {
  id: string
  store_id: string
  product_id: string
  variant_id: string | null
  type: StockMovementType
  quantity_change: number
  stock_after: number | null
  reference_id: string | null
  note: string | null
  created_by: string | null
  created_at: string
}

export type StockOpnameRow = {
  id: string
  store_id: string
  status: OpnameStatus
  note: string | null
  created_by: string | null
  created_at: string
  finalized_at: string | null
}

export type StockOpnameItemRow = {
  id: string
  store_id: string
  opname_id: string
  product_id: string
  variant_id: string | null
  system_stock: number
  counted_stock: number
  difference: number
}

// ----------------------------------------------------------------------------
// Insert types (kolom ber-default dibuat opsional)
// ----------------------------------------------------------------------------
type WithOptional<T, K extends keyof T> = Omit<T, K> & Partial<Pick<T, K>>

export type StoreInsert = WithOptional<
  StoreRow,
  | 'id' | 'address' | 'phone' | 'logo_url' | 'currency' | 'tax_rate' | 'receipt_header'
  | 'receipt_footer' | 'paper_size' | 'open_drawer_on_cash' | 'qris_static' | 'created_by' | 'created_at' | 'updated_at'
>
export type ProfileInsert = WithOptional<ProfileRow, 'full_name' | 'role' | 'is_active' | 'created_at' | 'updated_at'>
export type CategoryInsert = WithOptional<CategoryRow, 'id' | 'sort_order' | 'created_at' | 'updated_at'>
export type ProductInsert = WithOptional<
  ProductRow,
  | 'id' | 'category_id' | 'description' | 'image_url' | 'cost_price' | 'selling_price' | 'stock'
  | 'min_stock' | 'track_stock' | 'has_variants' | 'is_active' | 'created_at' | 'updated_at'
>
export type ProductVariantInsert = WithOptional<
  ProductVariantRow,
  'id' | 'sku' | 'cost_price' | 'selling_price' | 'stock' | 'is_active' | 'created_at' | 'updated_at'
>
export type ProductBarcodeInsert = WithOptional<ProductBarcodeRow, 'id' | 'variant_id' | 'is_generated' | 'created_at'>
export type ShiftInsert = WithOptional<
  ShiftRow,
  'id' | 'status' | 'opening_cash' | 'expected_cash' | 'closing_cash' | 'cash_difference' | 'note' | 'opened_at' | 'closed_at'
>
export type TransactionInsert = WithOptional<
  TransactionRow,
  | 'shift_id' | 'status' | 'subtotal' | 'discount_total' | 'tax_total' | 'grand_total' | 'total_cost'
  | 'amount_paid' | 'change_amount' | 'note' | 'void_reason' | 'voided_at' | 'voided_by'
  | 'client_created_at' | 'created_at'
>
export type TransactionItemInsert = WithOptional<
  TransactionItemRow,
  'id' | 'product_id' | 'variant_id' | 'variant_name' | 'sku' | 'unit_cost' | 'discount_amount'
>
export type TransactionPaymentInsert = WithOptional<TransactionPaymentRow, 'id' | 'reference' | 'created_at'>
export type HeldOrderInsert = WithOptional<HeldOrderRow, 'label' | 'cart' | 'created_at'>
export type StockMovementInsert = WithOptional<
  StockMovementRow,
  'id' | 'variant_id' | 'stock_after' | 'reference_id' | 'note' | 'created_by' | 'created_at'
>
export type StockOpnameInsert = WithOptional<
  StockOpnameRow,
  'id' | 'status' | 'note' | 'created_by' | 'created_at' | 'finalized_at'
>
export type StockOpnameItemInsert = Omit<WithOptional<StockOpnameItemRow, 'id' | 'variant_id'>, 'difference'>

// ----------------------------------------------------------------------------
// View laporan
// ----------------------------------------------------------------------------
export type DailySalesRow = {
  store_id: string
  sale_date: string
  transaction_count: number
  revenue: number
  cogs: number
  gross_profit: number
  discount_total: number
}
export type PaymentSummaryRow = {
  store_id: string
  sale_date: string
  method: PaymentMethod
  payment_count: number
  total_amount: number
}
export type BestSellerRow = {
  store_id: string
  product_id: string | null
  product_name: string
  qty_sold: number
  revenue: number
  gross_profit: number
}
export type LowStockRow = {
  store_id: string
  product_id: string
  sku: string
  name: string
  stock: number
  min_stock: number
}

// ----------------------------------------------------------------------------
// Hasil RPC sinkronisasi
// ----------------------------------------------------------------------------
export type SyncRpcResult = {
  status: 'inserted' | 'duplicate' | 'closed'
  id: string
}

type Table<R, I> = { Row: R; Insert: I; Update: Partial<I>; Relationships: [] }
type View<R> = { Row: R; Relationships: [] }

export type Database = {
  public: {
    Tables: {
      stores: Table<StoreRow, StoreInsert>
      profiles: Table<ProfileRow, ProfileInsert>
      categories: Table<CategoryRow, CategoryInsert>
      products: Table<ProductRow, ProductInsert>
      product_variants: Table<ProductVariantRow, ProductVariantInsert>
      product_barcodes: Table<ProductBarcodeRow, ProductBarcodeInsert>
      shifts: Table<ShiftRow, ShiftInsert>
      transactions: Table<TransactionRow, TransactionInsert>
      transaction_items: Table<TransactionItemRow, TransactionItemInsert>
      transaction_payments: Table<TransactionPaymentRow, TransactionPaymentInsert>
      held_orders: Table<HeldOrderRow, HeldOrderInsert>
      stock_movements: Table<StockMovementRow, StockMovementInsert>
      stock_opnames: Table<StockOpnameRow, StockOpnameInsert>
      stock_opname_items: Table<StockOpnameItemRow, StockOpnameItemInsert>
    }
    Views: {
      v_daily_sales: View<DailySalesRow>
      v_payment_summary: View<PaymentSummaryRow>
      v_best_sellers: View<BestSellerRow>
      v_low_stock: View<LowStockRow>
    }
    Functions: {
      create_store_with_owner: { Args: { p_store_name: string; p_full_name?: string }; Returns: string }
      void_transaction: { Args: { p_transaction_id: string; p_reason?: string }; Returns: undefined }
      close_shift: { Args: { p_shift_id: string; p_counted_cash: number; p_note?: string }; Returns: ShiftRow }
      finalize_stock_opname: { Args: { p_opname_id: string }; Returns: undefined }
      sync_offline_transaction: { Args: { p_payload: Json }; Returns: SyncRpcResult }
      sync_offline_shift_open: {
        Args: { p_shift_id: string; p_opening_cash: number; p_opened_at?: string }
        Returns: SyncRpcResult
      }
      sync_offline_shift_close: {
        Args: { p_shift_id: string; p_counted_cash: number; p_note?: string; p_closed_at?: string }
        Returns: SyncRpcResult
      }
    }
    Enums: {
      user_role: UserRole
      payment_method: PaymentMethod
      transaction_status: TransactionStatus
      shift_status: ShiftStatus
      stock_movement_type: StockMovementType
      opname_status: OpnameStatus
    }
    CompositeTypes: Record<string, never>
  }
}

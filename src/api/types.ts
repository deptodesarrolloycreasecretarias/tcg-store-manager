// Tipos del contrato de API (docs/ARQUITECTURA.md, fase 1).

export type Role = "ADMIN" | "STAFF" | "PANTALLA";

export type User = {
  id: number;
  name: string;
  role: Role;
  active: boolean;
  createdAt: string;
  lastLoginAt: string | null;
};

/** Usuario de la pantalla de login (GET /api/auth/users). */
export type LoginUser = { id: number; name: string; role: Role };

export type LoginResponse = { token: string; user: User; expiresAt: string };

export type Health = { status: string; version: string; dbPath: string };

export type SetupStatus = { needsSetup: boolean };

export type SetupRequest = { storeName: string; adminName: string; pin: string };

export type PublicSettings = {
  storeName: string;
  /** Ciudad (opcional) para las imágenes exportadas. */
  storeCity?: string;
  /** Moneda ISO 4217 (MXN por defecto). 1 crédito = 1 unidad. */
  currency?: string;
  primaryColor: string;
  secondaryColor: string;
  allowNegativeBalance?: boolean;
  /** Versión del logo subido por la tienda; null/ausente = logo genérico. */
  logoVersion?: string | null;
};

export type Settings = {
  storeName: string;
  storeCity?: string;
  currency?: string;
  primaryColor: string;
  secondaryColor: string;
  backupDir: string | null;
  backupRetention: number;
  autoBackup: boolean;
  serverPort: number;
  /** Fase 2: permitir que una operación deje el saldo del cliente en negativo. */
  allowNegativeBalance: boolean;
  /** Fase 6 (solo lectura aquí; se cambian con PUT /api/network). */
  lanEnabled?: boolean;
  lanPort?: number;
  lanAllowAdmin?: boolean;
};

export type BackupKind = "AUTO" | "MANUAL" | "PRE_RESTORE";

export type Backup = {
  fileName: string;
  sizeBytes: number;
  createdAt: string;
  kind: BackupKind;
};

export type BackupList = {
  dir: string;
  lastBackupAt: string | null;
  items: Backup[];
};

export type TiebreakerPreset = "BANDAI" | "POKEMON" | "KONAMI" | "MAGIC" | "CUSTOM";

export type Game = {
  id: number;
  name: string;
  slug: string;
  tiebreakerPreset: TiebreakerPreset;
  winPoints: number;
  drawPoints: number;
  allowDraws: boolean;
  mwFloor: number | null;
  mwCap: number | null;
  color: string;
  active: boolean;
};

export type ActivityAction =
  | "SETUP"
  | "LOGIN"
  | "LOGIN_FAILED"
  | "LOGOUT"
  | "USER_CREATED"
  | "USER_UPDATED"
  | "SETTINGS_UPDATED"
  | "BACKUP_CREATED"
  | "BACKUP_RESTORED"
  | "BACKUP_DELETED"
  | "CUSTOMER_CREATED"
  | "CUSTOMER_UPDATED"
  | "CUSTOMER_DEACTIVATED"
  | "CUSTOMER_REACTIVATED"
  | "OPERATION_CREATED"
  | "OPERATION_REVERSED"
  | "PRODUCT_CREATED"
  | "PRODUCT_UPDATED"
  | "POINTS_TABLE_SAVED"
  | "POINTS_TABLE_DELETED"
  | "RANKING_ADJUSTED"
  | "RANKING_ADJUSTMENT_DELETED"
  | "RANKING_RECALCULATED"
  | "SALE_CREATED"
  | "SALE_CANCELLED"
  | "INVENTORY_ENTRY"
  | "INVENTORY_ADJUSTED"
  | "CASH_OPENED"
  | "CASH_MOVEMENT"
  | "CASH_CLOSED";

export type ActivityItem = {
  id: number;
  userId: number | null;
  userName: string | null;
  action: ActivityAction | string;
  /** Objeto JSON libre o null. */
  detail: Record<string, unknown> | null;
  createdAt: string;
};

export type ActivityPage = { items: ActivityItem[]; total: number };

export type CreateUserRequest = { name: string; role: Role; pin: string };
export type UpdateUserRequest = Partial<{ name: string; role: Role; pin: string; active: boolean }>;

export type ApiErrorBody = {
  error: {
    code: string;
    message: string;
    retryAfterSeconds?: number;
    /** INSUFFICIENT_CREDITS: saldo actual y cantidad requerida. */
    balance?: number;
    required?: number;
  };
};

// ---------------------------------------------------------------------------
// Fase 2 (docs/API_FASE2.md): clientes, créditos, catálogo y reportes
// ---------------------------------------------------------------------------

export type Page<T> = { items: T[]; total: number };

export type CustomerSummary = {
  id: number;
  name: string;
  nickname: string | null;
  phone: string | null;
  active: boolean;
  balance: number;
  hasPhoto: boolean;
  /** actualizado_en de la foto (cache-busting). */
  photoVersion: string | null;
  lastActivityAt: string | null;
};

export type OfficialId = { gameId: number; gameName: string; officialId: string };

export type Customer = CustomerSummary & {
  email: string | null;
  birthday: string | null;
  notes: string | null;
  officialIds: OfficialId[];
  createdAt: string;
  updatedAt: string;
  stats: { operations: number; totalRecharged: number; totalSpent: number };
};

export type CustomerStatus = "active" | "inactive" | "all";
export type CustomerSort = "name" | "balance" | "recent";

export type CustomerListParams = {
  q?: string;
  status?: CustomerStatus;
  sort?: CustomerSort;
  limit?: number;
  offset?: number;
};

export type CreateCustomerRequest = {
  name: string;
  nickname?: string;
  phone?: string;
  email?: string;
  birthday?: string;
  notes?: string;
  officialIds?: { gameId: number; officialId: string }[];
};

/** PATCH: `null` borra los campos opcionales; `officialIds` reemplaza la lista completa. */
export type UpdateCustomerRequest = Partial<{
  name: string;
  nickname: string | null;
  phone: string | null;
  email: string | null;
  birthday: string | null;
  notes: string | null;
  officialIds: { gameId: number; officialId: string }[];
  active: boolean;
}>;

export type Product = {
  id: number;
  name: string;
  category: string | null;
  gameId: number | null;
  price: number;
  trackStock: boolean;
  stock: number | null;
  active: boolean;
  createdAt: string;
  updatedAt: string;
  /** Fase 8: códigos de barras (un producto puede tener varios). */
  barcodes: string[];
  /** Fase 8: costo unitario (solo ADMIN; para STAFF siempre null). */
  cost: number | null;
  /** Fase 8: existencia mínima para la alerta de existencias bajas. */
  minStock: number | null;
  /** Fase 8: trackStock && minStock !== null && stock <= minStock. */
  lowStock: boolean;
};

export type ProductListParams = {
  q?: string;
  status?: CustomerStatus;
  category?: string;
  gameId?: number;
  /** Fase 8: solo productos con existencias bajas. */
  lowStock?: boolean;
};

export type CreateProductRequest = {
  name: string;
  category?: string;
  gameId?: number;
  price: number;
  trackStock?: boolean;
  stock?: number;
  barcodes?: string[];
  cost?: number;
  minStock?: number;
};

export type UpdateProductRequest = Partial<{
  name: string;
  category: string | null;
  gameId: number | null;
  price: number;
  trackStock: boolean;
  stock: number | null;
  active: boolean;
  /** Entero que se suma al stock (compatibilidad; queda como ajuste "Ajuste"). */
  stockDelta: number;
  /** Fase 8: reemplaza la lista de códigos. */
  barcodes: string[];
  cost: number | null;
  minStock: number | null;
}>;

export type OperationType = "RECARGA" | "COMPRA" | "INSCRIPCION" | "PREMIO" | "AJUSTE" | "REVERSO";
export type CreatableOperationType = "RECARGA" | "COMPRA" | "AJUSTE" | "PREMIO";

export type MovementLine = {
  id: number;
  description: string;
  productId: number | null;
  units: number;
  unitPrice: number;
  /** Con signo. */
  amount: number;
};

export type Operation = {
  id: number;
  customerId: number;
  customerName: string;
  customerNickname: string | null;
  type: OperationType;
  total: number;
  note: string | null;
  reversesId: number | null;
  reversedById: number | null;
  userId: number | null;
  userName: string | null;
  createdAt: string;
  lines: MovementLine[];
  /** Saldo del cliente justo después de esta operación. */
  balanceAfter: number;
  /** Fase 8 (RECARGA): si se cobró en efectivo. Puede faltar. */
  paidCash?: boolean;
};

/** Respuesta de POST /api/operations. */
export type OperationResult = Operation & { warnings?: string[] };

export type OperationLineInput = {
  productId?: number;
  description?: string;
  units?: number;
  unitPrice?: number;
};

export type CreateOperationRequest = {
  clientRequestId: string;
  customerId: number;
  type: CreatableOperationType;
  note?: string;
  lines: OperationLineInput[];
  /** Fase 8 (solo RECARGA): la recarga se cobró en efectivo y entra a la caja. Por defecto true. */
  paidCash?: boolean;
};

export type OperationListParams = {
  from?: string;
  to?: string;
  type?: OperationType;
  customerId?: number;
  userId?: number;
  limit?: number;
  offset?: number;
};

export type CustomerOperationsPage = Page<Operation> & { balance: number };

export type CreditReport = {
  from: string;
  to: string;
  issued: number;
  consumed: number;
  reversed: number;
  net: number;
  outstanding: number;
  operations: number;
  activeCustomers: number;
  byType: { type: OperationType; count: number; total: number }[];
  byDay: { date: string; issued: number; consumed: number }[];
};

export type TopProduct = {
  productId: number;
  name: string;
  category: string | null;
  units: number;
  total: number;
};

export type Dashboard = {
  today: {
    recharged: number;
    spent: number;
    operations: number;
    newCustomers: number;
    /** Fase 8: ventas del día (solo COMPLETED). */
    sales?: { count: number; total: number; cash: number; credits: number };
  };
  customers: { active: number; withBalance: number };
  recentOperations: Operation[];
  /** Fase 4. */
  tournaments?: import("./tournaments").DashboardTournaments;
  /** Fase 5: top 5 general del mes actual. */
  ranking?: import("./ranking").DashboardRanking;
  /** Fase 8: estado de la caja. */
  cash?: { open: boolean; expected: number | null };
};

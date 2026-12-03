import { request, requestBinary, requestBlob } from "./client";
import type {
  ActivityPage,
  CreateCustomerRequest,
  CreateOperationRequest,
  CreateProductRequest,
  CreditReport,
  Customer,
  CustomerListParams,
  CustomerOperationsPage,
  CustomerSummary,
  Dashboard,
  Operation,
  OperationListParams,
  OperationResult,
  Page,
  Product,
  ProductListParams,
  TopProduct,
  UpdateCustomerRequest,
  UpdateProductRequest,
  Backup,
  BackupList,
  CreateUserRequest,
  Game,
  Health,
  LoginResponse,
  LoginUser,
  PublicSettings,
  Settings,
  SetupRequest,
  SetupStatus,
  UpdateUserRequest,
  User,
} from "./types";

/** Construye `?a=1&b=2` omitiendo valores vacíos. */
export function qs(params: object): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === "") continue;
    sp.set(k, String(v));
  }
  const str = sp.toString();
  return str ? `?${str}` : "";
}

type DateRange = { from: string; to: string };

export const api = {
  // Sistema
  health: () => request<Health>("/api/health", { auth: false }),
  setupStatus: () => request<SetupStatus>("/api/setup/status", { auth: false }),
  setup: (body: SetupRequest) =>
    request<LoginResponse>("/api/setup", { method: "POST", body, auth: false }),

  // Autenticación
  loginUsers: () => request<LoginUser[]>("/api/auth/users", { auth: false }),
  login: (userId: number, pin: string) =>
    request<LoginResponse>("/api/auth/login", { method: "POST", body: { userId, pin }, auth: false }),
  logout: () => request<void>("/api/auth/logout", { method: "POST" }),
  me: () => request<User>("/api/auth/me"),

  // Usuarios
  users: () => request<User[]>("/api/users"),
  createUser: (body: CreateUserRequest) => request<User>("/api/users", { method: "POST", body }),
  updateUser: (id: number, body: UpdateUserRequest) =>
    request<User>(`/api/users/${id}`, { method: "PATCH", body }),

  // Configuración
  publicSettings: () => request<PublicSettings>("/api/settings/public", { auth: false }),
  storeLogo: (version: string) => requestBlob(`/api/settings/logo?v=${encodeURIComponent(version)}`, { accept: "image/*" }).then((r) => r.blob),
  uploadStoreLogo: (blob: Blob) => requestBinary<PublicSettings>("/api/settings/logo", blob),
  deleteStoreLogo: () => request<PublicSettings>("/api/settings/logo", { method: "DELETE" }),
  settings: () => request<Settings>("/api/settings"),
  updateSettings: (body: Partial<Settings>) =>
    request<Settings>("/api/settings", { method: "PUT", body }),

  // Respaldos
  backups: () => request<BackupList>("/api/backups"),
  createBackup: () => request<Backup>("/api/backups", { method: "POST" }),
  restoreBackup: (fileName: string) =>
    request<{ restored: boolean }>(`/api/backups/${encodeURIComponent(fileName)}/restore`, {
      method: "POST",
    }),
  deleteBackup: (fileName: string) =>
    request<void>(`/api/backups/${encodeURIComponent(fileName)}`, { method: "DELETE" }),

  // Juegos
  games: () => request<Game[]>("/api/games"),

  // Actividad
  activity: (limit = 50, offset = 0) =>
    request<ActivityPage>(`/api/activity?limit=${limit}&offset=${offset}`),

  // Clientes
  customers: (p: CustomerListParams = {}) => request<Page<CustomerSummary>>(`/api/customers${qs(p)}`),
  customer: (id: number) => request<Customer>(`/api/customers/${id}`),
  createCustomer: (body: CreateCustomerRequest) => request<Customer>("/api/customers", { method: "POST", body }),
  updateCustomer: (id: number, body: UpdateCustomerRequest) =>
    request<Customer>(`/api/customers/${id}`, { method: "PATCH", body }),
  uploadCustomerPhoto: (id: number, blob: Blob) => requestBinary<Customer>(`/api/customers/${id}/photo`, blob),
  customerPhoto: (id: number, signal?: AbortSignal) =>
    requestBlob(`/api/customers/${id}/photo`, { signal, accept: "image/*" }).then((r) => r.blob),
  deleteCustomerPhoto: (id: number) => request<void>(`/api/customers/${id}/photo`, { method: "DELETE" }),
  customerOperations: (id: number, p: Omit<OperationListParams, "customerId" | "userId"> = {}) =>
    request<CustomerOperationsPage>(`/api/customers/${id}/operations${qs(p)}`),

  // Operaciones
  createOperation: (body: CreateOperationRequest) =>
    request<OperationResult>("/api/operations", { method: "POST", body }),
  operations: (p: OperationListParams = {}) => request<Page<Operation>>(`/api/operations${qs(p)}`),
  operation: (id: number) => request<Operation>(`/api/operations/${id}`),
  reverseOperation: (id: number, reason: string) =>
    request<Operation>(`/api/operations/${id}/reverse`, { method: "POST", body: { reason } }),

  // Productos
  products: (p: ProductListParams = {}) => request<Product[]>(`/api/products${qs(p)}`),
  productCategories: () => request<string[]>("/api/products/categories"),
  createProduct: (body: CreateProductRequest) => request<Product>("/api/products", { method: "POST", body }),
  updateProduct: (id: number, body: UpdateProductRequest) =>
    request<Product>(`/api/products/${id}`, { method: "PATCH", body }),

  // Reportes (ADMIN)
  creditReport: (r: DateRange) => request<CreditReport>(`/api/reports/credits${qs(r)}`),
  topProducts: (r: DateRange, limit = 10) => request<TopProduct[]>(`/api/reports/top-products${qs({ ...r, limit })}`),
  topBalances: (limit = 10) => request<CustomerSummary[]>(`/api/reports/top-balances?limit=${limit}`),
  operationsCsv: (r: DateRange) => requestBlob(`/api/reports/operations.csv${qs(r)}`, { accept: "text/csv" }),

  // Inicio
  dashboard: () => request<Dashboard>("/api/dashboard"),
};

export const qk = {
  setupStatus: ["setup-status"] as const,
  publicSettings: ["settings", "public"] as const,
  settings: ["settings", "full"] as const,
  loginUsers: ["auth", "users"] as const,
  users: ["users"] as const,
  backups: ["backups"] as const,
  games: ["games"] as const,
  activity: (limit: number, offset: number) => ["activity", limit, offset] as const,
  health: ["health"] as const,
  // Fase 2. Todo lo que depende del saldo cuelga de "customers", "operations", "dashboard" o "reports"
  // para poder invalidarlo por prefijo (ver api/invalidate.ts).
  customers: ["customers"] as const,
  customerList: (p: CustomerListParams) => ["customers", "list", p] as const,
  customer: (id: number) => ["customers", "detail", id] as const,
  customerOperations: (id: number, p: object) => ["customers", "operations", id, p] as const,
  operations: ["operations"] as const,
  operationList: (p: OperationListParams) => ["operations", "list", p] as const,
  products: ["products"] as const,
  productList: (p: ProductListParams) => ["products", "list", p] as const,
  productCategories: ["products", "categories"] as const,
  reports: ["reports"] as const,
  creditReport: (r: DateRange) => ["reports", "credits", r] as const,
  topProducts: (r: DateRange) => ["reports", "top-products", r] as const,
  topBalances: ["reports", "top-balances"] as const,
  dashboard: ["dashboard"] as const,
};

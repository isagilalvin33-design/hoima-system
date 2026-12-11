export const OPENAPI_SPEC = {
  openapi: "3.1.0",
  info: {
    title: "Hoima City Council Revenue Management API",
    version: "1.2.4",
    description:
      "Authenticated JSON HTTP API for Android POS terminals, Android officer phones, and public QR verification.",
  },
  servers: [{ url: "/api/v1", description: "Production API v1" }],
  components: {
    securitySchemes: {
      BearerAuth: { type: "http", scheme: "bearer", bearerFormat: "JWT" },
    },
    schemas: {
      ApiError: {
        type: "object",
        required: ["error"],
        properties: {
          error: {
            type: "object",
            required: ["code", "message", "correlation_id"],
            properties: {
              code: {
                type: "string",
                enum: [
                  "SYSTEM_LOCKED",
                  "SESSION_REVOKED",
                  "DEVICE_LOCKED",
                  "DEVICE_NOT_APPROVED",
                  "DEVICE_ASSIGNMENT_MISMATCH",
                  "HANDOVER_OVERDUE",
                  "INVOICE_NOT_FOUND",
                  "PAYMENT_CONFLICT",
                  "RATE_LIMITED",
                  "VALIDATION_ERROR",
                  "UNAUTHENTICATED",
                  "UNAUTHORIZED",
                  "NOT_FOUND",
                  "INTERNAL_ERROR",
                ],
              },
              message: { type: "string" },
              correlation_id: { type: "string" },
            },
          },
        },
      },
      SystemAccess: {
        type: "object",
        required: ["locked", "version", "can_manage", "session_revoked", "allowed"],
        properties: {
          locked: { type: "boolean" },
          version: { type: "integer" },
          can_manage: { type: "boolean" },
          session_revoked: { type: "boolean" },
          allowed: { type: "boolean" },
        },
      },
      InvoiceDto: {
        type: "object",
        required: [
          "id",
          "invoice_number",
          "tax_type",
          "base_amount",
          "penalty",
          "discount",
          "total",
          "paid_amount",
          "outstanding_balance",
          "status",
          "issue_date",
          "created_at",
        ],
        properties: {
          id: { type: "string", format: "uuid" },
          invoice_number: { type: "string" },
          business_id: { type: ["string", "null"], format: "uuid" },
          business_name: { type: ["string", "null"] },
          tax_type: { type: "string" },
          base_amount: { type: "integer" },
          penalty: { type: "integer" },
          discount: { type: "integer" },
          total: { type: "integer" },
          paid_amount: { type: "integer" },
          outstanding_balance: { type: "integer" },
          status: { type: "string" },
          financial_year: { type: ["string", "null"] },
          assessment_number: { type: ["string", "null"] },
          notes: { type: ["string", "null"] },
          verification_token: { type: ["string", "null"] },
          issue_date: { type: "string", format: "date-time" },
          due_date: { type: ["string", "null"], format: "date-time" },
          created_at: { type: "string", format: "date-time" },
        },
      },
      PaymentDto: {
        type: "object",
        required: [
          "id",
          "receipt_number",
          "amount",
          "payment_method",
          "status",
          "sync_status",
          "paid_at",
          "received_at",
          "created_at",
        ],
        properties: {
          id: { type: "string", format: "uuid" },
          receipt_number: { type: "string" },
          invoice_id: { type: ["string", "null"], format: "uuid" },
          business_id: { type: ["string", "null"], format: "uuid" },
          officer_id: { type: ["string", "null"], format: "uuid" },
          device_id: { type: ["string", "null"], format: "uuid" },
          amount: { type: "integer" },
          payment_method: { type: "string", enum: ["cash", "mobile_money", "bank_transfer"] },
          reference_number: { type: ["string", "null"] },
          status: { type: "string" },
          sync_status: { type: "string" },
          gps_lat: { type: ["number", "null"] },
          gps_lng: { type: ["number", "null"] },
          verification_token: { type: ["string", "null"] },
          paid_at: { type: "string", format: "date-time" },
          received_at: { type: "string", format: "date-time" },
          created_at: { type: "string", format: "date-time" },
        },
      },
    },
  },
  paths: {
    "/health": {
      get: { summary: "Service health check", responses: { "200": { description: "Healthy" } } },
    },
    "/auth/login": {
      post: {
        summary: "Sign in with username/email and password (rate-limited)",
        responses: {
          "200": { description: "Authenticated session, user, roles, officer, system access" },
          "401": { description: "Invalid credentials" },
          "403": { description: "System locked or account disabled" },
          "429": { description: "Rate limited" },
        },
      },
    },
    "/auth/refresh": {
      post: {
        summary: "Refresh access token while enforcing system lock and session revocation",
        responses: { "200": { description: "Refreshed session" }, "401": { description: "Revoked or invalid" } },
      },
    },
    "/auth/logout": {
      post: {
        security: [{ BearerAuth: [] }],
        summary: "Sign out current session and record audit log",
        responses: { "200": { description: "Signed out" } },
      },
    },
    "/system/access": {
      get: {
        security: [{ BearerAuth: [] }],
        summary: "Fetch single-object global system access status",
        responses: { "200": { description: "SystemAccess object" } },
      },
    },
    "/mobile/bootstrap": {
      get: {
        security: [{ BearerAuth: [] }],
        summary: "Reconnect/startup sync bootstrap (access, officer, device, cash balance, recent data)",
        responses: { "200": { description: "Bootstrap state" } },
      },
    },
    "/devices/pair/request": {
      post: {
        security: [{ BearerAuth: [] }],
        summary: "Request an expiring 6-digit pairing code",
        responses: { "201": { description: "Pairing code created" } },
      },
    },
    "/devices/pair/status": {
      get: {
        summary: "Check pairing code approval status",
        parameters: [{ name: "code", in: "query", required: true, schema: { type: "string" } }],
        responses: { "200": { description: "Pairing status" } },
      },
    },
    "/devices/heartbeat": {
      post: {
        security: [{ BearerAuth: [] }],
        summary: "Send authenticated device telemetry & GPS location (anti-stale-overwrite)",
        responses: { "200": { description: "Updated DeviceDto" } },
      },
    },
    "/businesses": {
      get: { security: [{ BearerAuth: [] }], summary: "List/search active taxpayers", responses: { "200": { description: "List of taxpayers" } } },
      post: { security: [{ BearerAuth: [] }], summary: "Register taxpayer", responses: { "201": { description: "Created taxpayer" } } },
    },
    "/invoices": {
      get: { security: [{ BearerAuth: [] }], summary: "List authorized invoices", responses: { "200": { description: "List of InvoiceDto" } } },
      post: { security: [{ BearerAuth: [] }], summary: "Issue invoice atomically & idempotently", responses: { "201": { description: "Created InvoiceDto" } } },
    },
    "/payments": {
      get: { security: [{ BearerAuth: [] }], summary: "List authorized payments", responses: { "200": { description: "List of PaymentDto" } } },
      post: { security: [{ BearerAuth: [] }], summary: "Record payment atomically & idempotently", responses: { "201": { description: "PaymentDto + updated InvoiceDto" } } },
    },
    "/bank-transfers": {
      post: { security: [{ BearerAuth: [] }], summary: "Submit bank transfer + pending payment atomically", responses: { "201": { description: "Created transfer & payment" } } },
    },
    "/sync/batch": {
      post: {
        security: [{ BearerAuth: [] }],
        summary: "Idempotent offline queue sync in dependency order (taxpayers -> invoices -> payments -> bank_transfers)",
        responses: { "200": { description: "Per-item sync results + refreshed device cash balance" } },
      },
    },
    "/verify": {
      get: {
        summary: "Public rate-limited QR verification (minimal approved fields only)",
        parameters: [
          { name: "kind", in: "query", required: true, schema: { type: "string", enum: ["invoice", "receipt"] } },
          { name: "token", in: "query", required: true, schema: { type: "string" } },
        ],
        responses: { "200": { description: "Verification result" }, "429": { description: "Rate limited" } },
      },
    },
  },
} as const;

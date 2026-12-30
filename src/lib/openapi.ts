const jsonContent = (schema: object) => ({
  "application/json": { schema },
});

const response = (description: string, schema?: object) => ({
  description,
  ...(schema ? { content: jsonContent(schema) } : {}),
});

const errorResponse = {
  description: "Standard API error",
  content: jsonContent({ $ref: "#/components/schemas/ApiError" }),
};

const commonErrors = {
  "400": errorResponse,
  "401": errorResponse,
  "403": errorResponse,
  "404": errorResponse,
  "409": errorResponse,
  "422": errorResponse,
  "429": errorResponse,
  "500": errorResponse,
};

export const OPENAPI_SPEC = {
  openapi: "3.1.0",
  info: {
    title: "Hoima City Council Revenue Management API",
    version: "1.2.5",
    description:
      "Authenticated JSON API for Android POS terminals and officer phones, plus public health, OpenAPI, pairing-status, and QR-verification endpoints.",
  },
  servers: [{ url: "/api/v1", description: "Production API v1" }],
  components: {
    securitySchemes: {
      BearerAuth: { type: "http", scheme: "bearer", bearerFormat: "JWT" },
    },
    schemas: {
      ApiErrorCode: {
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
          "CONFLICT",
          "INTERNAL_ERROR",
        ],
      },
      ApiError: {
        type: "object",
        required: ["error"],
        properties: {
          error: {
            type: "object",
            required: ["code", "message", "correlation_id"],
            properties: {
              code: { $ref: "#/components/schemas/ApiErrorCode" },
              message: { type: "string" },
              correlation_id: { type: "string" },
              details: { type: "object", additionalProperties: true },
            },
          },
        },
        example: {
          error: {
            code: "VALIDATION_ERROR",
            message: "Invalid request payload",
            correlation_id: "req-7d71b7f4",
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
        example: {
          locked: false,
          version: 3,
          can_manage: false,
          session_revoked: false,
          allowed: true,
        },
      },
      LoginRequest: {
        type: "object",
        required: ["password"],
        properties: {
          identifier: {
            type: "string",
            description: "Username or email; takes precedence over username and email.",
          },
          username: { type: "string" },
          email: { type: "string", format: "email" },
          password: { type: "string", format: "password" },
        },
        example: { identifier: "officer.name", password: "example-password" },
      },
      AuthUser: {
        type: "object",
        required: ["id", "email", "username", "full_name", "roles"],
        properties: {
          id: { type: "string", format: "uuid" },
          email: { type: "string" },
          username: { type: "string" },
          full_name: { type: "string" },
          roles: { type: "array", items: { type: "string" } },
        },
      },
      Officer: {
        type: ["object", "null"],
        description: "Officer profile as returned by the existing database schema.",
        properties: {
          id: { type: "string", format: "uuid" },
          employee_id: { type: ["string", "null"] },
          full_name: { type: ["string", "null"] },
          division: { type: ["string", "null"] },
          collection_area: { type: ["string", "null"] },
          status: { type: ["string", "null"] },
          handover_deadline: { type: ["string", "null"], format: "date-time" },
        },
        additionalProperties: true,
      },
      AuthSession: {
        type: "object",
        required: [
          "access_token",
          "refresh_token",
          "expires_at",
          "token_type",
          "user",
          "officer",
          "system_access",
        ],
        properties: {
          access_token: { type: "string" },
          refresh_token: { type: "string" },
          expires_at: { type: ["integer", "null"], description: "Unix timestamp in seconds." },
          token_type: { type: "string", const: "bearer" },
          user: { $ref: "#/components/schemas/AuthUser" },
          officer: { $ref: "#/components/schemas/Officer" },
          system_access: { $ref: "#/components/schemas/SystemAccess" },
        },
      },
      RefreshRequest: {
        type: "object",
        required: ["refresh_token"],
        properties: { refresh_token: { type: "string" } },
        example: { refresh_token: "refresh-token-from-login" },
      },
      RefreshResponse: {
        type: "object",
        required: ["access_token", "refresh_token", "expires_at", "token_type", "system_access"],
        properties: {
          access_token: { type: "string" },
          refresh_token: { type: "string" },
          expires_at: { type: ["integer", "null"] },
          token_type: { type: "string", const: "bearer" },
          system_access: { $ref: "#/components/schemas/SystemAccess" },
        },
      },
      HealthResponse: {
        type: "object",
        required: ["ok", "service", "version", "timestamp"],
        properties: {
          ok: { type: "boolean", const: true },
          service: { type: "string" },
          version: { type: "string" },
          timestamp: { type: "string", format: "date-time" },
        },
      },
      DeviceDto: {
        type: "object",
        required: [
          "id",
          "serial_number",
          "device_type",
          "assigned_officer_id",
          "status",
          "locked",
          "online_status",
          "sync_status",
          "cash_balance",
        ],
        properties: {
          id: { type: "string", format: "uuid" },
          serial_number: { type: "string" },
          device_type: { type: "string" },
          model: { type: ["string", "null"] },
          manufacturer: { type: ["string", "null"] },
          assigned_officer_id: { type: ["string", "null"], format: "uuid" },
          status: { type: "string" },
          locked: { type: "boolean" },
          lock_reason: { type: ["string", "null"] },
          online_status: { type: "string" },
          sync_status: { type: "string" },
          battery_level: { type: ["integer", "null"] },
          network_strength: { type: ["string", "null"] },
          app_version: { type: ["string", "null"] },
          cash_balance: { type: "integer", description: "UGX shillings." },
          current_lat: { type: ["number", "null"] },
          current_lng: { type: ["number", "null"] },
          location_accuracy: { type: ["number", "null"] },
          location_timestamp: { type: ["string", "null"], format: "date-time" },
          last_seen: { type: ["string", "null"], format: "date-time" },
          approved_at: { type: ["string", "null"], format: "date-time" },
        },
      },
      BusinessDto: {
        type: "object",
        required: ["id", "business_name", "status"],
        properties: {
          id: { type: "string", format: "uuid" },
          business_name: { type: "string" },
          owner_name: { type: ["string", "null"] },
          tin: { type: ["string", "null"] },
          phone: { type: ["string", "null"] },
          email: { type: ["string", "null"] },
          physical_address: { type: ["string", "null"] },
          division: { type: ["string", "null"] },
          category: { type: ["string", "null"] },
          gps_lat: { type: ["number", "null"] },
          gps_lng: { type: ["number", "null"] },
          status: { type: "string" },
          created_at: { type: "string", format: "date-time" },
        },
        additionalProperties: true,
      },
      CreateBusinessRequest: {
        type: "object",
        required: ["business_name"],
        properties: {
          business_name: { type: "string" },
          owner_name: { type: ["string", "null"] },
          tin: { type: ["string", "null"] },
          phone: { type: ["string", "null"] },
          email: { type: ["string", "null"], format: "email" },
          physical_address: { type: ["string", "null"] },
          division: { type: ["string", "null"] },
          category: { type: ["string", "null"] },
          gps_lat: { type: ["number", "null"], minimum: -90, maximum: 90 },
          gps_lng: { type: ["number", "null"], minimum: -180, maximum: 180 },
          device_id: { type: ["string", "null"], format: "uuid" },
          client_ref: { type: ["string", "null"], maxLength: 128 },
          idempotency_key: { type: ["string", "null"], maxLength: 128 },
        },
        example: {
          business_name: "Kampala Road Shop",
          owner_name: "A. Taxpayer",
          tin: "TIN-001",
          phone: "+256700000001",
          division: "Central",
          device_id: "52f2dd67-82c5-42ec-b29f-504f91c745cf",
          client_ref: "officer-install-123:taxpayer-45",
        },
      },
      BusinessListResponse: {
        type: "object",
        required: ["items"],
        properties: {
          items: { type: "array", items: { $ref: "#/components/schemas/BusinessDto" } },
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
          tax_type: {
            type: "string",
            enum: [
              "Business License",
              "Hotel Levy",
              "Service Levy",
              "Property Tax",
              "Signage Fee",
              "Market Fee",
              "Trading License",
              "Ground Rent",
              "Parking Fee",
              "Other Revenue",
            ],
          },
          base_amount: { type: "integer", description: "UGX shillings, no decimals." },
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
      IssueInvoiceRequest: {
        type: "object",
        required: ["business_id", "tax_type"],
        properties: {
          business_id: { type: "string", format: "uuid" },
          tax_type: { type: "string" },
          base_amount: { type: "integer", exclusiveMinimum: 0 },
          amount: { type: "integer", exclusiveMinimum: 0, description: "Alias for base_amount." },
          penalty: { type: "integer", minimum: 0, default: 0 },
          discount: { type: "integer", minimum: 0, default: 0 },
          due_date: { type: ["string", "null"], format: "date-time" },
          financial_year: { type: ["string", "null"] },
          assessment_number: { type: ["string", "null"] },
          notes: { type: ["string", "null"] },
          device_id: { type: ["string", "null"], format: "uuid" },
          idempotency_key: { type: ["string", "null"], maxLength: 128 },
        },
        example: {
          business_id: "ce7cbf3f-d45d-4787-8fd2-010da247bcc1",
          tax_type: "Business License",
          base_amount: 50000,
          penalty: 0,
          discount: 0,
          device_id: "52f2dd67-82c5-42ec-b29f-504f91c745cf",
          idempotency_key: "officer-install-123:invoice-45",
        },
      },
      InvoiceListResponse: {
        type: "object",
        required: ["items"],
        properties: {
          items: { type: "array", items: { $ref: "#/components/schemas/InvoiceDto" } },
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
          amount: { type: "integer", description: "UGX shillings, no decimals." },
          payment_method: { type: "string", enum: ["cash", "mobile_money", "bank_transfer"] },
          reference_number: { type: ["string", "null"] },
          status: { type: "string" },
          sync_status: { type: "string" },
<<<<<<< HEAD
          handover_id: { type: ["string", "null"], format: "uuid" },
=======
>>>>>>> 1d74da5e38e0815dd014cda0af37aedc4dcf4698
          gps_lat: { type: ["number", "null"] },
          gps_lng: { type: ["number", "null"] },
          verification_token: { type: ["string", "null"] },
          paid_at: { type: "string", format: "date-time" },
          received_at: { type: "string", format: "date-time" },
          created_at: { type: "string", format: "date-time" },
        },
      },
      RecordPaymentRequest: {
        type: "object",
        required: ["amount", "payment_method"],
        properties: {
          invoice_id: { type: ["string", "null"], format: "uuid" },
          business_id: { type: ["string", "null"], format: "uuid" },
          device_id: { type: ["string", "null"], format: "uuid" },
          amount: { type: "integer", exclusiveMinimum: 0 },
          payment_method: { type: "string", enum: ["cash", "mobile_money", "bank_transfer"] },
          reference_number: { type: ["string", "null"], maxLength: 128 },
          receipt_number: { type: ["string", "null"], maxLength: 64 },
          gps_lat: { type: ["number", "null"], minimum: -90, maximum: 90 },
          gps_lng: { type: ["number", "null"], minimum: -180, maximum: 180 },
          paid_at: { type: ["string", "null"], format: "date-time" },
          idempotency_key: { type: ["string", "null"], maxLength: 128 },
        },
        example: {
          invoice_id: "c2d4d6c3-91b1-42b0-9303-d6cbd0809fe5",
          amount: 50000,
          payment_method: "cash",
          device_id: "52f2dd67-82c5-42ec-b29f-504f91c745cf",
          idempotency_key: "officer-install-123:payment-45",
        },
      },
      PaymentResult: {
        type: "object",
        required: ["payment", "invoice", "device_cash_balance"],
        properties: {
          payment: { $ref: "#/components/schemas/PaymentDto" },
          invoice: { anyOf: [{ $ref: "#/components/schemas/InvoiceDto" }, { type: "null" }] },
          device_cash_balance: { type: ["integer", "null"], description: "UGX shillings." },
        },
      },
      PaymentListResponse: {
        type: "object",
        required: ["items"],
        properties: {
          items: { type: "array", items: { $ref: "#/components/schemas/PaymentDto" } },
        },
      },
      PairRequest: {
        type: "object",
        properties: {
          device_type: {
            type: "string",
            enum: ["android_pos", "mobile_phone"],
            default: "android_pos",
          },
          imei: { type: ["string", "null"], maxLength: 64 },
          model: { type: ["string", "null"], maxLength: 120 },
          manufacturer: { type: ["string", "null"], maxLength: 120 },
          android_version: { type: ["string", "null"], maxLength: 32 },
        },
        example: {
          device_type: "android_pos",
          model: "Android POS",
          manufacturer: "Example Devices",
          android_version: "14",
        },
      },
      PairRequestResponse: {
        type: "object",
        required: ["id", "code", "status", "expires_at", "created_at"],
        properties: {
          id: { type: "string", format: "uuid" },
          code: { type: "string", pattern: "^\\d{6}$" },
          status: { type: "string", const: "pending" },
          expires_at: { type: "string", format: "date-time" },
          created_at: { type: "string", format: "date-time" },
        },
      },
      PairStatusResponse: {
        type: "object",
        required: ["status", "approved_device_id", "serial_number", "expires_at"],
        properties: {
          status: { type: "string", enum: ["pending", "approved", "rejected", "expired"] },
          approved_device_id: { type: ["string", "null"], format: "uuid" },
          serial_number: { type: ["string", "null"] },
          expires_at: { type: "string", format: "date-time" },
        },
      },
      HeartbeatRequest: {
        type: "object",
        required: ["device_id"],
        properties: {
          device_id: { type: "string", format: "uuid" },
          latitude: { type: ["number", "null"], minimum: -90, maximum: 90 },
          longitude: { type: ["number", "null"], minimum: -180, maximum: 180 },
          accuracy: { type: ["number", "null"], minimum: 0, maximum: 100000 },
          location_time: { type: ["string", "null"], format: "date-time" },
          battery_level: { type: ["integer", "null"], minimum: 0, maximum: 100 },
          network_strength: { type: ["string", "null"], maxLength: 40 },
          app_version: { type: ["string", "null"], maxLength: 40 },
          sync_status: {
            type: ["string", "null"],
            enum: ["idle", "syncing", "synced", "pending", "failed", null],
          },
        },
        example: {
          device_id: "52f2dd67-82c5-42ec-b29f-504f91c745cf",
          latitude: 1.4331,
          longitude: 31.3525,
          accuracy: 18,
          location_time: "2026-12-11T09:30:00Z",
          battery_level: 82,
          network_strength: "good",
          app_version: "2.0.0",
          sync_status: "synced",
        },
      },
      HeartbeatResponse: {
        type: "object",
        required: ["device", "server_time"],
        properties: {
          device: { $ref: "#/components/schemas/DeviceDto" },
          server_time: { type: "string", format: "date-time" },
        },
      },
      BootstrapResponse: {
        type: "object",
        required: [
          "system_access",
          "roles",
          "officer",
          "device",
          "businesses",
          "invoices",
          "payments",
        ],
        properties: {
          system_access: { $ref: "#/components/schemas/SystemAccess" },
          roles: { type: "array", items: { type: "string" } },
          officer: { $ref: "#/components/schemas/Officer" },
          device: { anyOf: [{ $ref: "#/components/schemas/DeviceDto" }, { type: "null" }] },
          businesses: { type: "array", items: { $ref: "#/components/schemas/BusinessDto" } },
          invoices: { type: "array", items: { $ref: "#/components/schemas/InvoiceDto" } },
          payments: { type: "array", items: { $ref: "#/components/schemas/PaymentDto" } },
        },
      },
      BankTransferRequest: {
        type: "object",
        required: ["bank_name", "transaction_reference", "amount"],
        properties: {
          invoice_id: { type: ["string", "null"], format: "uuid" },
          business_id: { type: ["string", "null"], format: "uuid" },
          device_id: { type: ["string", "null"], format: "uuid" },
          bank_name: { type: "string" },
          bank_code: { type: ["string", "null"] },
          account_name: { type: ["string", "null"] },
          account_number: { type: ["string", "null"] },
          transaction_reference: { type: "string" },
          amount: { type: "integer", exclusiveMinimum: 0 },
          proof_document_url: { type: ["string", "null"] },
          notes: { type: ["string", "null"] },
          client_ref: { type: ["string", "null"], maxLength: 128 },
          idempotency_key: { type: ["string", "null"], maxLength: 128 },
        },
        example: {
          bank_name: "Bank of Example",
          transaction_reference: "BANK-REF-20261211-45",
          amount: 50000,
          business_id: "ce7cbf3f-d45d-4787-8fd2-010da247bcc1",
          device_id: "52f2dd67-82c5-42ec-b29f-504f91c745cf",
        },
      },
      BankTransferResponse: {
        type: "object",
        required: ["success", "transfer_id", "payment_id", "receipt_number", "status"],
        properties: {
          success: { type: "boolean" },
          transfer_id: { type: "string", format: "uuid" },
          payment_id: { type: "string", format: "uuid" },
          receipt_number: { type: "string" },
          status: { type: "string" },
        },
      },
      SyncBatchRequest: {
        type: "object",
        properties: {
          device_id: { type: ["string", "null"], format: "uuid" },
          taxpayers: {
            type: "array",
            items: { $ref: "#/components/schemas/CreateBusinessRequest" },
          },
          invoices: { type: "array", items: { $ref: "#/components/schemas/SyncInvoiceRequest" } },
          payments: { type: "array", items: { $ref: "#/components/schemas/SyncPaymentRequest" } },
          bank_transfers: {
            type: "array",
            items: { $ref: "#/components/schemas/SyncBankTransferRequest" },
          },
        },
        example: {
          device_id: "52f2dd67-82c5-42ec-b29f-504f91c745cf",
          taxpayers: [
            {
              business_name: "Kampala Road Shop",
              tin: "TIN-002",
              client_ref: "install-123:taxpayer-46",
            },
          ],
          invoices: [],
          payments: [],
          bank_transfers: [],
        },
      },
      SyncItemError: {
        type: "object",
        required: ["ok", "error", "code"],
        properties: {
          client_ref: { type: ["string", "null"] },
          ok: { type: "boolean", const: false },
          error: {
            type: "string",
            description: "Human-readable error retained for compatibility.",
          },
          code: {
            allOf: [{ $ref: "#/components/schemas/ApiErrorCode" }],
            description: "Stable machine-readable API error code.",
          },
        },
      },
      SyncInvoiceRequest: {
        allOf: [
          { $ref: "#/components/schemas/IssueInvoiceRequest" },
          { type: "object", properties: { client_ref: { type: "string" } } },
        ],
      },
      SyncPaymentRequest: {
        allOf: [
          { $ref: "#/components/schemas/RecordPaymentRequest" },
          { type: "object", properties: { client_ref: { type: "string" } } },
        ],
      },
      SyncBankTransferRequest: {
        $ref: "#/components/schemas/BankTransferRequest",
      },
      SyncTaxpayerResult: {
        oneOf: [
          {
            type: "object",
            required: ["ok", "id"],
            properties: {
              client_ref: { type: ["string", "null"] },
              ok: { type: "boolean", const: true },
              id: { type: "string", format: "uuid" },
            },
          },
          { $ref: "#/components/schemas/SyncItemError" },
        ],
      },
      SyncInvoiceResult: {
        oneOf: [
          {
            type: "object",
            required: ["ok", "data"],
            properties: {
              client_ref: { type: "string" },
              ok: { type: "boolean", const: true },
              data: { $ref: "#/components/schemas/InvoiceDto" },
            },
          },
          { $ref: "#/components/schemas/SyncItemError" },
        ],
      },
      SyncPaymentResult: {
        oneOf: [
          {
            type: "object",
            required: ["ok", "data"],
            properties: {
              client_ref: { type: "string" },
              ok: { type: "boolean", const: true },
              data: { $ref: "#/components/schemas/PaymentResult" },
            },
          },
          { $ref: "#/components/schemas/SyncItemError" },
        ],
      },
      SyncBankTransferResult: {
        oneOf: [
          {
            type: "object",
            required: ["ok", "data"],
            properties: {
              client_ref: { type: "string" },
              ok: { type: "boolean", const: true },
              data: { $ref: "#/components/schemas/BankTransferResponse" },
            },
          },
          { $ref: "#/components/schemas/SyncItemError" },
        ],
      },
      SyncBatchResponse: {
        type: "object",
        required: ["synced_at", "system_access", "device", "results"],
        properties: {
          synced_at: { type: "string", format: "date-time" },
          system_access: { $ref: "#/components/schemas/SystemAccess" },
          device: { anyOf: [{ $ref: "#/components/schemas/DeviceDto" }, { type: "null" }] },
          results: {
            type: "object",
            required: ["taxpayers", "invoices", "payments", "bank_transfers"],
            properties: {
              taxpayers: {
                type: "array",
                items: { $ref: "#/components/schemas/SyncTaxpayerResult" },
              },
              invoices: {
                type: "array",
                items: { $ref: "#/components/schemas/SyncInvoiceResult" },
              },
              payments: {
                type: "array",
                items: { $ref: "#/components/schemas/SyncPaymentResult" },
              },
              bank_transfers: {
                type: "array",
                items: { $ref: "#/components/schemas/SyncBankTransferResult" },
              },
            },
          },
        },
      },
      VerificationResponse: {
        type: "object",
        required: ["verified"],
        properties: {
          verified: { type: "boolean" },
          kind: { type: "string", enum: ["invoice", "receipt"] },
          document_number: { type: "string" },
          taxpayer_name: { type: "string" },
          tax_type: {
            type: "string",
            enum: [
              "Business License",
              "Hotel Levy",
              "Service Levy",
              "Property Tax",
              "Signage Fee",
              "Market Fee",
              "Trading License",
              "Ground Rent",
              "Parking Fee",
              "Other Revenue",
            ],
          },
          financial_year: { type: ["string", "null"] },
          total_amount: { type: "integer", description: "UGX shillings." },
          paid_amount: { type: "integer", description: "UGX shillings." },
          outstanding_balance: { type: "integer", description: "UGX shillings." },
          payment_method: { type: "string" },
          amount: { type: "integer", description: "UGX shillings." },
          status: { type: "string" },
          issued_at: { type: "string", format: "date-time" },
          due_date: { type: ["string", "null"], format: "date-time" },
          paid_at: { type: "string", format: "date-time" },
          currency: { type: "string", const: "UGX" },
        },
      },
    },
  },
  paths: {
    "/health": {
      get: {
        operationId: "getHealth",
        summary: "Check API health",
        responses: {
          "200": response("API is available.", { $ref: "#/components/schemas/HealthResponse" }),
          "500": errorResponse,
        },
      },
    },
    "/openapi": {
      get: {
        operationId: "getOpenApi",
        summary: "Get this OpenAPI document",
        responses: { "200": response("OpenAPI 3.1 document.", { type: "object" }) },
      },
    },
    "/auth/login": {
      post: {
        operationId: "login",
        summary: "Sign in with a username or email and password",
        description:
          "A bare username is converted to username@hoima.gov. Login attempts are rate limited.",
        requestBody: {
          required: true,
          content: jsonContent({ $ref: "#/components/schemas/LoginRequest" }),
        },
        responses: {
          "200": response("Authenticated session and officer context.", {
            $ref: "#/components/schemas/AuthSession",
          }),
          "401": errorResponse,
          "403": errorResponse,
          "422": errorResponse,
          "429": errorResponse,
          "500": errorResponse,
        },
      },
    },
    "/auth/refresh": {
      post: {
        operationId: "refreshSession",
        summary: "Refresh access and refresh tokens",
        description:
          "The refreshed session is still checked against the global lock and managed session revocation.",
        requestBody: {
          required: true,
          content: jsonContent({ $ref: "#/components/schemas/RefreshRequest" }),
        },
        responses: {
          "200": response("Refreshed session.", { $ref: "#/components/schemas/RefreshResponse" }),
          "401": errorResponse,
          "403": errorResponse,
          "422": errorResponse,
          "500": errorResponse,
        },
      },
    },
    "/auth/logout": {
      post: {
        operationId: "logout",
        security: [{ BearerAuth: [] }],
        summary: "Sign out the current session",
        responses: {
          "200": response("Session signed out.", {
            type: "object",
            required: ["ok"],
            properties: { ok: { type: "boolean", const: true } },
          }),
          ...commonErrors,
        },
      },
    },
    "/system/access": {
      get: {
        operationId: "getSystemAccess",
        security: [{ BearerAuth: [] }],
        summary: "Check global system access and session status",
        responses: {
          "200": response("System access state.", { $ref: "#/components/schemas/SystemAccess" }),
          ...commonErrors,
        },
      },
    },
    "/mobile/bootstrap": {
      get: {
        operationId: "getMobileBootstrap",
        security: [{ BearerAuth: [] }],
        summary: "Load the officer's initial or reconnect state",
        parameters: [
          {
            name: "device_id",
            in: "query",
            required: false,
            schema: { type: "string", format: "uuid" },
            description: "Optional device. Officers may only load their assigned device.",
          },
        ],
        responses: {
          "200": response(
            "Access state, officer, assigned device, taxpayers, invoices, and payments.",
            {
              $ref: "#/components/schemas/BootstrapResponse",
            },
          ),
          ...commonErrors,
        },
      },
    },
    "/devices/pair/request": {
      post: {
        operationId: "requestDevicePairing",
        security: [{ BearerAuth: [] }],
        summary: "Create a 6-digit device-pairing code",
        description: "Code expires in 15 minutes. An authorized dashboard user must approve it.",
        requestBody: {
          required: true,
          content: jsonContent({ $ref: "#/components/schemas/PairRequest" }),
        },
        responses: {
          "201": response("Pairing code created.", {
            $ref: "#/components/schemas/PairRequestResponse",
          }),
          ...commonErrors,
        },
      },
    },
    "/devices/pair/status": {
      get: {
        operationId: "getDevicePairingStatus",
        summary: "Poll pairing approval status",
        description: "Public and rate limited. approved_device_id is present after approval.",
        parameters: [
          {
            name: "code",
            in: "query",
            required: true,
            schema: { type: "string", minLength: 4, maxLength: 16 },
          },
        ],
        responses: {
          "200": response("Pairing state and approved device identifier.", {
            $ref: "#/components/schemas/PairStatusResponse",
          }),
          "403": errorResponse,
          "404": errorResponse,
          "422": errorResponse,
          "429": errorResponse,
          "500": errorResponse,
        },
      },
    },
    "/devices/heartbeat": {
      post: {
        operationId: "sendDeviceHeartbeat",
        security: [{ BearerAuth: [] }],
        summary: "Update device telemetry and GPS",
        requestBody: {
          required: true,
          content: jsonContent({ $ref: "#/components/schemas/HeartbeatRequest" }),
        },
        responses: {
          "200": response("Updated device and server timestamp.", {
            $ref: "#/components/schemas/HeartbeatResponse",
          }),
          "400": errorResponse,
          "401": errorResponse,
          "403": errorResponse,
          "413": errorResponse,
          "422": errorResponse,
          "500": errorResponse,
        },
      },
    },
    "/businesses": {
      get: {
        operationId: "listBusinesses",
        security: [{ BearerAuth: [] }],
        summary: "List or search taxpayers",
        parameters: [{ name: "q", in: "query", required: false, schema: { type: "string" } }],
        responses: {
          "200": response("Taxpayer results.", {
            $ref: "#/components/schemas/BusinessListResponse",
          }),
          ...commonErrors,
        },
      },
      post: {
        operationId: "createBusiness",
        security: [{ BearerAuth: [] }],
        summary: "Register a taxpayer idempotently",
        requestBody: {
          required: true,
          content: jsonContent({ $ref: "#/components/schemas/CreateBusinessRequest" }),
        },
        responses: {
          "201": response("Created or previously synchronized taxpayer.", {
            $ref: "#/components/schemas/BusinessDto",
          }),
          ...commonErrors,
        },
      },
    },
    "/invoices": {
      get: {
        operationId: "listInvoices",
        security: [{ BearerAuth: [] }],
        summary: "List invoices visible to the authenticated user",
        parameters: [
          { name: "status", in: "query", required: false, schema: { type: "string" } },
          {
            name: "business_id",
            in: "query",
            required: false,
            schema: { type: "string", format: "uuid" },
          },
        ],
        responses: {
          "200": response("Invoice results.", { $ref: "#/components/schemas/InvoiceListResponse" }),
          ...commonErrors,
        },
      },
      post: {
        operationId: "issueInvoice",
        security: [{ BearerAuth: [] }],
        summary: "Issue an invoice atomically and idempotently",
        requestBody: {
          required: true,
          content: jsonContent({ $ref: "#/components/schemas/IssueInvoiceRequest" }),
        },
        responses: {
          "201": response("Issued invoice.", { $ref: "#/components/schemas/InvoiceDto" }),
          ...commonErrors,
        },
      },
    },
    "/payments": {
      get: {
        operationId: "listPayments",
        security: [{ BearerAuth: [] }],
        summary: "List payments visible to the authenticated user",
        responses: {
          "200": response("Payment results.", { $ref: "#/components/schemas/PaymentListResponse" }),
          ...commonErrors,
        },
      },
      post: {
        operationId: "recordPayment",
        security: [{ BearerAuth: [] }],
        summary: "Record a payment atomically and idempotently",
        requestBody: {
          required: true,
          content: jsonContent({ $ref: "#/components/schemas/RecordPaymentRequest" }),
        },
        responses: {
          "201": response("Recorded payment and updated invoice/device balance.", {
            $ref: "#/components/schemas/PaymentResult",
          }),
          ...commonErrors,
        },
      },
    },
    "/bank-transfers": {
      post: {
        operationId: "submitBankTransfer",
        security: [{ BearerAuth: [] }],
        summary: "Submit a bank transfer and pending payment atomically",
        requestBody: {
          required: true,
          content: jsonContent({ $ref: "#/components/schemas/BankTransferRequest" }),
        },
        responses: {
          "201": response("Transfer and pending payment created.", {
            $ref: "#/components/schemas/BankTransferResponse",
          }),
          ...commonErrors,
        },
      },
    },
    "/sync/batch": {
      post: {
        operationId: "syncOfflineBatch",
        security: [{ BearerAuth: [] }],
        summary: "Upload an offline queue in dependency order",
        description:
          "Taxpayers are processed first, then invoices, payments, and bank transfers. Each item reports ok and preserves the human-readable error field; failed items also include a stable code.",
        requestBody: {
          required: true,
          content: jsonContent({ $ref: "#/components/schemas/SyncBatchRequest" }),
        },
        responses: {
          "200": response("Per-item results and refreshed device state.", {
            $ref: "#/components/schemas/SyncBatchResponse",
          }),
          ...commonErrors,
        },
      },
    },
    "/verify": {
      get: {
        operationId: "verifyPublicDocument",
        summary: "Verify a public invoice or receipt QR token",
        description: "Public, rate limited, and returns only minimal verification details.",
        parameters: [
          {
            name: "kind",
            in: "query",
            required: true,
            schema: { type: "string", enum: ["invoice", "receipt"] },
          },
          {
            name: "token",
            in: "query",
            required: true,
            schema: { type: "string", maxLength: 128 },
          },
        ],
        responses: {
          "200": response("Document verification result.", {
            $ref: "#/components/schemas/VerificationResponse",
          }),
          "403": errorResponse,
          "404": errorResponse,
          "422": errorResponse,
          "429": errorResponse,
          "500": errorResponse,
        },
      },
    },
  },
} as const;

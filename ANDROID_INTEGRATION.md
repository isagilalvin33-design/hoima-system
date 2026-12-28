# Android officer/POS API integration

This document describes the deployed JSON API used by the Hoima City Council Revenue Management Android apps. The server contract is rooted at `/api/v1`; the production origin is `https://hoima-system.vercel.app`.

## Base URL and request rules

```text
Production: https://hoima-system.vercel.app/api/v1
Local:      http://localhost:3000/api/v1
```

Send HTTPS in production, `Accept: application/json`, and JSON request bodies with `Content-Type: application/json`. Authenticated requests use:

```http
Authorization: Bearer <access_token>
```

Money fields are integer UGX shillings (no decimal values). Send timestamps as ISO-8601/RFC 3339; server timestamps are UTC. Operational dates, receipt numbering, and financial-day calculations use `Africa/Kampala`. The canonical payment methods are `cash`, `mobile_money`, and `bank_transfer`.

Examples use placeholder UUIDs, tokens, and officer details. Replace them with values returned by the API; do not ship the example credentials or tokens.

## Login, refresh, logout

### Login

`POST /auth/login` accepts `identifier`, `username`, or `email` and `password`. A bare username is converted to `<username>@hoima.gov`. If more than one identifier field is sent, the precedence is `identifier`, then `username`, then `email`.

```http
POST /auth/login
Content-Type: application/json
```

```json
{ "identifier": "officer.name", "password": "<password>" }
```

```json
{
  "access_token": "<access-jwt>",
  "refresh_token": "<refresh-token>",
  "expires_at": 1797000000,
  "token_type": "bearer",
  "user": {
    "id": "a1411cbb-4a14-4955-832f-ccbed74cec38",
    "email": "officer.name@hoima.gov",
    "username": "officer.name",
    "full_name": "Example Officer",
    "roles": ["revenue_officer"]
  },
  "officer": {
    "id": "8bfa9f0e-5a88-4015-9d8d-e8ba44e8ae07",
    "employee_id": "HOI-001",
    "full_name": "Example Officer",
    "division": "Central",
    "collection_area": "Central",
    "status": "active",
    "handover_deadline": null
  },
  "system_access": {
    "locked": false,
    "version": 3,
    "can_manage": false,
    "session_revoked": false,
    "allowed": true
  }
}
```

Store tokens securely. Treat `system_access.allowed=false`, `locked=true`, or `session_revoked=true` as no operational access.

### Refresh

`POST /auth/refresh` has no Bearer requirement; it accepts the current refresh token. A refreshed JWT does not restore a revoked session.

```json
{ "refresh_token": "<refresh-token>" }
```

```json
{
  "access_token": "<new-access-jwt>",
  "refresh_token": "<new-refresh-token>",
  "expires_at": 1797003600,
  "token_type": "bearer",
  "system_access": {
    "locked": false,
    "version": 3,
    "can_manage": false,
    "session_revoked": false,
    "allowed": true
  }
}
```

### Logout

`POST /auth/logout` requires Bearer auth and no JSON body. Preserve encrypted pending offline records when signing out.

```json
{ "ok": true }
```

## Device pairing

### Request a pairing code

`POST /devices/pair/request` is authenticated and rate limited. The dashboard device administrator must approve the request within 15 minutes.

```json
{
  "device_type": "android_pos",
  "imei": "<device-imei>",
  "model": "Android POS",
  "manufacturer": "Example Devices",
  "android_version": "14"
}
```

```json
{
  "id": "1ac1b73a-e5ca-4b6c-a2c6-87cf83f9fd2a",
  "code": "483921",
  "status": "pending",
  "expires_at": "2026-12-11T10:45:00Z",
  "created_at": "2026-12-11T10:30:00Z"
}
```

### Poll pairing status

`GET /devices/pair/status?code=483921` is public and rate limited. Poll with a delay/backoff rather than continuously. After approval, persist `approved_device_id` and send it as `device_id` in bootstrap, heartbeat, invoice/payment requests, bank transfers, and sync.

```json
{
  "status": "approved",
  "approved_device_id": "52f2dd67-82c5-42ec-b29f-504f91c745cf",
  "serial_number": "POS-001",
  "expires_at": "2026-12-11T10:45:00Z"
}
```

## System access and bootstrap

### Check system access

`GET /system/access` requires Bearer auth. Call after login, on app resume, and before starting or draining an offline queue.

```json
{
  "locked": false,
  "version": 3,
  "can_manage": false,
  "session_revoked": false,
  "allowed": true
}
```

### Bootstrap

`GET /mobile/bootstrap` requires Bearer auth. An optional `device_id` selects a device; an officer can only bootstrap their assigned device.

```json
{
  "system_access": {
    "locked": false,
    "version": 3,
    "can_manage": false,
    "session_revoked": false,
    "allowed": true
  },
  "roles": ["revenue_officer"],
  "officer": {
    "id": "8bfa9f0e-5a88-4015-9d8d-e8ba44e8ae07",
    "full_name": "Example Officer",
    "status": "active"
  },
  "device": {
    "id": "52f2dd67-82c5-42ec-b29f-504f91c745cf",
    "serial_number": "POS-001",
    "device_type": "android_pos",
    "assigned_officer_id": "8bfa9f0e-5a88-4015-9d8d-e8ba44e8ae07",
    "status": "active",
    "locked": false,
    "lock_reason": null,
    "online_status": "offline",
    "sync_status": "idle",
    "cash_balance": 0,
    "approved_at": "2026-12-11T10:35:00Z"
  },
  "businesses": [],
  "invoices": [],
  "payments": []
}
```

## Heartbeat

`POST /devices/heartbeat` requires Bearer auth and an approved, assigned, unlocked device. Newer GPS timestamps are protected from stale-location overwrites.

```json
{
  "device_id": "52f2dd67-82c5-42ec-b29f-504f91c745cf",
  "latitude": 1.4331,
  "longitude": 31.3525,
  "accuracy": 18,
  "location_time": "2026-12-11T10:40:00Z",
  "battery_level": 82,
  "network_strength": "good",
  "app_version": "2.0.0",
  "sync_status": "synced"
}
```

```json
{
  "device": {
    "id": "52f2dd67-82c5-42ec-b29f-504f91c745cf",
    "serial_number": "POS-001",
    "device_type": "android_pos",
    "assigned_officer_id": "8bfa9f0e-5a88-4015-9d8d-e8ba44e8ae07",
    "status": "active",
    "locked": false,
    "lock_reason": null,
    "online_status": "online",
    "sync_status": "synced",
    "battery_level": 82,
    "network_strength": "good",
    "app_version": "2.0.0",
    "cash_balance": 0,
    "current_lat": 1.4331,
    "current_lng": 31.3525,
    "approved_at": "2026-12-11T10:35:00Z"
  },
  "server_time": "2026-12-11T10:40:02Z"
}
```

## Taxpayers, invoices, payments, and bank transfers

### Businesses

`GET /businesses?q=shop` returns `{"items":[...]}`. `POST /businesses` accepts:

```json
{
  "business_name": "Kampala Road Shop",
  "owner_name": "A. Taxpayer",
  "tin": "TIN-001",
  "phone": "+256700000001",
  "email": "owner@example.test",
  "physical_address": "Kampala Road",
  "division": "Central",
  "category": "Retail",
  "gps_lat": 1.4331,
  "gps_lng": 31.3525,
  "device_id": "52f2dd67-82c5-42ec-b29f-504f91c745cf",
  "client_ref": "install-123:taxpayer-45"
}
```

`client_ref`, `idempotency_key`, or the `Idempotency-Key` header can identify a retry. Without one, an identical normalized taxpayer payload is fingerprinted. Reusing an explicit key with different data returns `409 CONFLICT`. A successful response is the created or already-matched business row:

```json
{
  "id": "ce7cbf3f-d45d-4787-8fd2-010da247bcc1",
  "business_name": "Kampala Road Shop",
  "owner_name": "A. Taxpayer",
  "tin": "TIN-001",
  "phone": "+256700000001",
  "email": "owner@example.test",
  "physical_address": "Kampala Road",
  "division": "Central",
  "category": "Retail",
  "gps_lat": 1.4331,
  "gps_lng": 31.3525,
  "status": "active",
  "created_at": "2026-12-11T10:42:00Z"
}
```

### Invoices

`GET /invoices` accepts optional `status` and `business_id` query parameters and returns `{"items":[...]}`. `POST /invoices` accepts either `base_amount` or its alias `amount`.

```json
{
  "business_id": "ce7cbf3f-d45d-4787-8fd2-010da247bcc1",
  "tax_type": "Business License",
  "base_amount": 50000,
  "penalty": 0,
  "discount": 0,
  "financial_year": "2026/2027",
  "device_id": "52f2dd67-82c5-42ec-b29f-504f91c745cf",
  "idempotency_key": "install-123:invoice-45"
}
```

```json
{
  "id": "c2d4d6c3-91b1-42b0-9303-d6cbd0809fe5",
  "invoice_number": "INV-2026-000123",
  "business_id": "ce7cbf3f-d45d-4787-8fd2-010da247bcc1",
  "business_name": "Kampala Road Shop",
  "tax_type": "Business License",
  "base_amount": 50000,
  "penalty": 0,
  "discount": 0,
  "total": 50000,
  "paid_amount": 0,
  "outstanding_balance": 50000,
  "status": "pending",
  "financial_year": "2026/2027",
  "assessment_number": null,
  "notes": null,
  "verification_token": "<invoice-verification-token>",
  "issue_date": "2026-12-11T10:43:00Z",
  "due_date": "2027-01-10T10:43:00Z",
  "created_at": "2026-12-11T10:43:00Z"
}
```

### Payments

`GET /payments` returns `{"items":[...]}`. Always supply a stable `idempotency_key` on offline payments; the same key returns the existing payment instead of creating another.

```json
{
  "invoice_id": "c2d4d6c3-91b1-42b0-9303-d6cbd0809fe5",
  "amount": 50000,
  "payment_method": "cash",
  "reference_number": null,
  "gps_lat": 1.4331,
  "gps_lng": 31.3525,
  "paid_at": "2026-12-11T10:44:00Z",
  "device_id": "52f2dd67-82c5-42ec-b29f-504f91c745cf",
  "idempotency_key": "install-123:payment-45"
}
```

```json
{
  "payment": {
    "id": "6a6303af-213d-4c2b-80f8-5260d36015e5",
    "receipt_number": "RC-2026-000123",
    "invoice_id": "c2d4d6c3-91b1-42b0-9303-d6cbd0809fe5",
    "business_id": "ce7cbf3f-d45d-4787-8fd2-010da247bcc1",
    "officer_id": "8bfa9f0e-5a88-4015-9d8d-e8ba44e8ae07",
    "device_id": "52f2dd67-82c5-42ec-b29f-504f91c745cf",
    "amount": 50000,
    "payment_method": "cash",
    "reference_number": null,
    "status": "success",
    "sync_status": "synced",
    "gps_lat": 1.4331,
    "gps_lng": 31.3525,
    "verification_token": "<receipt-verification-token>",
    "paid_at": "2026-12-11T10:44:00Z",
    "received_at": "2026-12-11T10:44:00Z",
    "created_at": "2026-12-11T10:44:00Z"
  },
  "invoice": {
    "id": "c2d4d6c3-91b1-42b0-9303-d6cbd0809fe5",
    "invoice_number": "INV-2026-000123",
    "business_id": "ce7cbf3f-d45d-4787-8fd2-010da247bcc1",
    "business_name": "Kampala Road Shop",
    "tax_type": "Business License",
    "base_amount": 50000,
    "penalty": 0,
    "discount": 0,
    "total": 50000,
    "paid_amount": 50000,
    "outstanding_balance": 0,
    "status": "paid",
    "financial_year": "2026/2027",
    "assessment_number": null,
    "notes": null,
    "verification_token": "<invoice-verification-token>",
    "issue_date": "2026-12-11T10:43:00Z",
    "due_date": "2027-01-10T10:43:00Z",
    "created_at": "2026-12-11T10:43:00Z"
  },
  "device_cash_balance": 50000
}
```

### Bank transfers

`POST /bank-transfers` creates a pending bank transfer and payment. Include a stable `client_ref` or `idempotency_key` for offline retry safety.

```json
{
  "business_id": "ce7cbf3f-d45d-4787-8fd2-010da247bcc1",
  "bank_name": "Bank of Example",
  "transaction_reference": "BANK-REF-20261211-45",
  "amount": 50000,
  "device_id": "52f2dd67-82c5-42ec-b29f-504f91c745cf",
  "client_ref": "install-123:transfer-45"
}
```

```json
{
  "success": true,
  "transfer_id": "b4b983c0-c241-4658-8ea4-b733afffd2bd",
  "payment_id": "6a6303af-213d-4c2b-80f8-5260d36015e5",
  "receipt_number": "RC-2026-000124",
  "status": "pending"
}
```

## Offline batch sync

`POST /sync/batch` processes dependency groups in this order: `taxpayers` → `invoices` → `payments` → `bank_transfers`. A batch can partially succeed; inspect every item result and retain failed queue entries.

- Give every queue item a stable, unique `client_ref` (or `idempotency_key`). A taxpayer retry returns the original business ID. Invoice and payment keys are scoped to the authenticated user. Bank-transfer retries return the original transfer/payment.
- If an item omits a key, the server uses a stable payload fingerprint. Explicit keys are preferable because a fingerprint treats an identical payload as the same queue item.
- Use the `client_ref` mapping to replace local taxpayer IDs with server IDs before queuing dependent invoices and payments. Each accepted taxpayer item includes its server `id`.
- Retry network failures and transient `INTERNAL_ERROR` responses with the same keys. Do not generate a new payment or transfer key after a timeout.
- A top-level `device_id` is applied to items that do not specify their own. Device-specific writes require that device to be approved, assigned to the officer, unlocked, and not overdue for handover.

```json
{
  "device_id": "52f2dd67-82c5-42ec-b29f-504f91c745cf",
  "taxpayers": [
    {
      "business_name": "Kampala Road Shop",
      "tin": "TIN-002",
      "client_ref": "install-123:taxpayer-46"
    }
  ],
  "invoices": [
    {
      "business_id": "ce7cbf3f-d45d-4787-8fd2-010da247bcc1",
      "tax_type": "Business License",
      "base_amount": 50000,
      "client_ref": "install-123:invoice-46"
    }
  ],
  "payments": [
    {
      "invoice_id": "c2d4d6c3-91b1-42b0-9303-d6cbd0809fe5",
      "amount": 50000,
      "payment_method": "cash",
      "client_ref": "install-123:payment-46"
    }
  ],
  "bank_transfers": [
    {
      "business_id": "ce7cbf3f-d45d-4787-8fd2-010da247bcc1",
      "bank_name": "Bank of Example",
      "transaction_reference": "BANK-REF-20261211-46",
      "amount": 50000,
      "client_ref": "install-123:transfer-46"
    }
  ]
}
```

```json
{
  "synced_at": "2026-12-11T10:50:00Z",
  "system_access": {
    "locked": false,
    "version": 3,
    "can_manage": false,
    "session_revoked": false,
    "allowed": true
  },
  "device": {
    "id": "52f2dd67-82c5-42ec-b29f-504f91c745cf",
    "serial_number": "POS-001",
    "device_type": "android_pos",
    "status": "active",
    "locked": false,
    "online_status": "online",
    "sync_status": "synced",
    "cash_balance": 50000
  },
  "results": {
    "taxpayers": [
      {
        "client_ref": "install-123:taxpayer-46",
        "ok": true,
        "id": "ce7cbf3f-d45d-4787-8fd2-010da247bcc1"
      }
    ],
    "invoices": [
      {
        "client_ref": "install-123:invoice-46",
        "ok": true,
        "data": {
          "id": "c2d4d6c3-91b1-42b0-9303-d6cbd0809fe5",
          "invoice_number": "INV-2026-000123",
          "business_id": "ce7cbf3f-d45d-4787-8fd2-010da247bcc1",
          "tax_type": "Business License",
          "base_amount": 50000,
          "penalty": 0,
          "discount": 0,
          "total": 50000,
          "paid_amount": 0,
          "outstanding_balance": 50000,
          "status": "pending",
          "issue_date": "2026-12-11T10:43:00Z",
          "created_at": "2026-12-11T10:43:00Z"
        }
      }
    ],
    "payments": [
      {
        "client_ref": "install-123:payment-46",
        "ok": true,
        "data": {
          "payment": {
            "id": "6a6303af-213d-4c2b-80f8-5260d36015e5",
            "receipt_number": "RC-2026-000123",
            "amount": 50000,
            "payment_method": "cash",
            "status": "success",
            "sync_status": "synced",
            "paid_at": "2026-12-11T10:44:00Z",
            "received_at": "2026-12-11T10:44:00Z",
            "created_at": "2026-12-11T10:44:00Z"
          },
          "invoice": null,
          "device_cash_balance": 50000
        }
      }
    ],
    "bank_transfers": [
      {
        "client_ref": "install-123:transfer-46",
        "ok": true,
        "data": {
          "success": true,
          "transfer_id": "b4b983c0-c241-4658-8ea4-b733afffd2bd",
          "payment_id": "6a6303af-213d-4c2b-80f8-5260d36015e5",
          "receipt_number": "RC-2026-000124",
          "status": "pending"
        }
      }
    ]
  }
}
```

Failed item example (the existing human-readable `error` field is retained; `code` is additive):

```json
{
  "client_ref": "install-123:payment-47",
  "ok": false,
  "error": "POS device is locked",
  "code": "DEVICE_LOCKED"
}
```

## Public QR verification

`GET /verify?kind=invoice&token=<verification-token>` and `GET /verify?kind=receipt&token=<verification-token>` are public and rate limited.

```json
{
  "verified": true,
  "kind": "invoice",
  "document_number": "INV-2026-000123",
  "taxpayer_name": "Kampala Road Shop",
  "tax_type": "Business License",
  "financial_year": "2026/2027",
  "total_amount": 50000,
  "paid_amount": 50000,
  "outstanding_balance": 0,
  "status": "paid",
  "issued_at": "2026-12-11T10:43:00Z",
  "due_date": "2027-01-10T10:43:00Z",
  "currency": "UGX"
}
```

## Health and OpenAPI

### Health

`GET /health` is public and returns JSON:

```json
{
  "ok": true,
  "service": "hoima-revenue-api",
  "version": "1.2.5",
  "timestamp": "2026-12-11T10:19:58.343Z"
}
```

### OpenAPI

`GET /openapi` is public and returns the complete OpenAPI 3.1 document for this API. Example excerpt:

```json
{
  "openapi": "3.1.0",
  "info": { "title": "Hoima City Council Revenue Management API", "version": "1.2.5" },
  "servers": [{ "url": "/api/v1", "description": "Production API v1" }],
  "paths": { "/health": { "get": { "operationId": "getHealth" } } }
}
```

## Error handling and retry guidance

All API errors use this envelope:

```json
{
  "error": {
    "code": "DEVICE_LOCKED",
    "message": "POS device is locked",
    "correlation_id": "req-7d71b7f4"
  }
}
```

Use `code` for control flow and retain `correlation_id` for support. Typical actions:

| Code                         | HTTP | Android action                                                                                                               |
| ---------------------------- | ---: | ---------------------------------------------------------------------------------------------------------------------------- |
| `SYSTEM_LOCKED`              |  403 | Stop operational work and sync. Keep the durable offline queue; do not erase it or try another role/device.                  |
| `SESSION_REVOKED`            |  401 | Clear the local auth session and require fresh sign-in. Keep queued records. Do not try to revive the session by refreshing. |
| `DEVICE_LOCKED`              |  403 | Stop transactions on this device. Keep the queue and contact the office/admin for device resolution.                         |
| `DEVICE_NOT_APPROVED`        |  403 | Do not transact; finish dashboard approval/pairing.                                                                          |
| `DEVICE_ASSIGNMENT_MISMATCH` |  403 | Do not retry on this device; ask an administrator to correct assignment.                                                     |
| `HANDOVER_OVERDUE`           |  403 | Stop collection operations until the required handover is confirmed.                                                         |
| `INVOICE_NOT_FOUND`          |  404 | Do not submit the dependent payment; refresh/bootstrap or resolve the invoice mapping.                                       |
| `PAYMENT_CONFLICT`           |  409 | Reconcile the existing payment/receipt using the same idempotency key; never create a new key just to retry.                 |
| `CONFLICT`                   |  409 | Resolve the taxpayer duplicate or idempotency-key/payload mismatch; do not blindly retry.                                    |
| `RATE_LIMITED`               |  429 | Back off and retry after a delay; keep the same queue keys.                                                                  |
| `VALIDATION_ERROR`           |  422 | Correct the invalid payload before retrying.                                                                                 |
| `UNAUTHENTICATED`            |  401 | Refresh once if the session is otherwise valid; if refresh fails, sign in again.                                             |
| `UNAUTHORIZED`               |  403 | Stop and request appropriate role/access; do not retry automatically.                                                        |
| `NOT_FOUND`                  |  404 | Refresh local data or resolve the missing resource; do not retry unchanged forever.                                          |
| `INTERNAL_ERROR`             |  500 | Retry with exponential backoff and the same idempotency keys. Do not assume the write failed until reconciled.               |

Public exceptions are intentional: `/health`, `/openapi`, `/devices/pair/status`, and `/verify` do not require Bearer auth. `/auth/refresh` uses its refresh-token body. Logout and system-access checks accept an authenticated token even when operational access has ended so the app can clean up and show the lock/session state.

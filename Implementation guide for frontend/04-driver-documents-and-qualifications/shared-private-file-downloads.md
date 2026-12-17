# Shared: Private File Downloads

Driver identity documents live in private storage. The API never returns a storage key or permanent
URL to a client. It returns a short-lived signed URL on demand.

## 1. Endpoint

`GET /api/v1/driver-documents/files/:fileId/download-url`

Roles: `DRIVER` (own files only) and `ADMIN`/`SUPER_ADMIN` (any file).

An administrator also needs the permission `admin:driver-document:download` (else
`403 RBAC_PERMISSION_DENIED`) and a step-up token with scope `SENSITIVE_DATA_ACCESS` in
`X-Step-Up-Token` (else `403 AUTH_STEP_UP_REQUIRED`; see
[step-up](../01-authentication-and-sessions/admin-authentication-and-invitations.md#3-step-up-post-apiv1authstep-up)).
One token covers every file for 5 minutes. Drivers need neither.

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Download link created",
  "data": {
    "url": "https://private-storage.example.com/...",
    "expiresAt": "2026-12-10T10:02:00.000Z"
  }
}
```

The response sets `Cache-Control: no-store`.

## 2. How to use the link

1. Call the endpoint when the user taps the file, not in advance.
2. Open `data.url` exactly as returned:
   - do not add `Authorization`;
   - do not change the host;
   - do not edit the query string.
3. Images open inline. PDFs download.
4. Do not store the URL in local storage, logs, analytics or crash reports.
5. Do not share it. Anyone holding it can open the file until `expiresAt`.

## 3. Lifetime

The default is 120 seconds. The server can be configured between 1 and 300 seconds. Always use
`expiresAt`; do not hard-code 120.

## 4. File shapes

On the per-Driver/admin list:

```json
{
  "id": "f1...",
  "role": "FRONT",
  "mimeType": "image/jpeg",
  "sizeBytes": 48213,
  "storage": "PRIVATE",
  "legacyUrl": null,
  "downloadPath": "/api/v1/driver-documents/files/f1.../download-url"
}
```

| Field | Meaning |
|---|---|
| `storage: "PRIVATE"` | Use `downloadPath` / the download-url endpoint |
| `storage: "LEGACY"` | Open `legacyUrl`; there is no private copy |
| `legacyUrl` | The old public URL, when the file is legacy |
| `downloadPath` | Relative path to request a signed link; `null` for legacy |

The pending queue's files include only `id`, `role`, `mimeType` and `sizeBytes`; they are private.

## 5. Legacy files

A private link request for a legacy file returns:

```json
{
  "success": false,
  "statusCode": 409,
  "message": "This is a legacy file with no private download. Use the existing KYC document endpoints.",
  "code": "LEGACY_FILE",
  "errorSources": [
    {
      "path": "",
      "message": "This is a legacy file with no private download. Use the existing KYC document endpoints."
    }
  ]
}
```

Open `legacyUrl` instead.

## 6. `private-document:<fileId>` markers

Older endpoints may return:

```text
private-document:f1e2d3c4-...
```

This is not a URL or a storage key. It is a file id marker. Strip `private-document:` and call:

```text
GET /api/v1/driver-documents/files/f1e2d3c4-.../download-url
```

For a licence or identity document, the marker names the front file.

## 7. Security and errors

| Status | `code` | Cause | UI |
|---|---|---|---|
| `401` | `UNAUTHORIZED` | Missing/expired token | Refresh/sign in |
| `404` | `NOT_FOUND` | File missing, deleted profile, or not yours | Show "file unavailable" |
| `409` | `LEGACY_FILE` | Legacy file | Open `legacyUrl` |
| `503` | `PRIVATE_STORAGE_UNAVAILABLE` | Storage unavailable | Retry later |
| `429` | `RATE_LIMIT_EXCEEDED` | More than 60/minute | Wait |

## 8. Admin audit

Admin link requests are audited with the actor, role, IP, file id, record id, driver profile id,
document type, file role and link expiry. Do not proxy or cache the link.

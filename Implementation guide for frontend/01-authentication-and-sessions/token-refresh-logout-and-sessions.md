# Token Refresh, Logout and Active Sessions

For every portal. All paths start with `/api/v1`. Shared headers and cookie rules are in
[shared-auth-and-errors.md](../shared-auth-and-errors.md).

## 1. Refresh an access token

### `POST /api/v1/auth/refresh`

`POST /api/v1/auth/refresh-token` is the same route.

### Web

Send `{}` and include cookies:

```js
await fetch(`${API}/auth/refresh`, {
  method: 'POST',
  credentials: 'include',
  headers: { 'Content-Type': 'application/json' },
  body: '{}',
});
```

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Token refreshed successfully",
  "data": {
    "tokens": {
      "accessToken": "<accessToken>",
      "expiresIn": 900
    }
  }
}
```

The browser stores the new `rt_<portal>` cookie automatically. No refresh token is returned in JSON
when the token came from a cookie.

### Mobile

Send the header **and** the body token:

```js
await fetch(`${API}/auth/refresh`, {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'X-Client-Platform': 'mobile',
  },
  body: JSON.stringify({
    refreshToken: await secureStore.get('refreshToken'),
  }),
});
```

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Token refreshed successfully",
  "data": {
    "tokens": {
      "accessToken": "<accessToken>",
      "refreshToken": "<newRefreshToken>",
      "expiresIn": 900
    }
  }
}
```

Save the new refresh token before doing anything else.

If the browser holds several portal cookies, send `X-Auth-Portal: customer | driver | operator |
admin` on refresh or the server returns `400 AMBIGUOUS_PORTAL`.

### Rotation and reuse

- Every refresh marks the old session `ROTATED` and creates a new session.
- The old refresh token stops working.
- Reusing an old token revokes **all** sessions for the account.
- Concurrent refresh with the same token is treated as reuse.

Response errors:

| Status | Message | Meaning |
|---|---|---|
| `401` | `Refresh token is required` | No body token and no cookie |
| `401` | `Invalid refresh token` | Unknown token, wrong portal, or bad signature |
| `401` | `Refresh token has expired. Please sign in again.` | Session expired |
| `401` | `Session revoked due to detected token reuse security violation` | Old token reused |
| `401` | `Session revoked due to concurrent token reuse` | Two refreshes raced |
| `401` | `This session was logged out. Please sign in again.` | Logged out |
| `401` | `Session has been revoked. Please sign in again.` | Revoked by the server |
| `401` | `Your session has expired. Please sign in again.` | Admin session past its limits (see below) |
| `403` | Account blocked message (`FORBIDDEN`) | Suspended/deactivated; sign out |
| `400` | `AMBIGUOUS_PORTAL` | Several cookies and no portal header |

### Single-flight refresh

Use one in-flight refresh for the whole app. On web, coordinate across tabs too.

```js
let refreshPromise = null;

export function refreshAccessToken() {
  refreshPromise ??= navigator.locks
    .request('deligo-auth-refresh', async () => {
      const res = await fetch(`${API}/auth/refresh`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      const body = await res.json();
      if (!res.ok) throw Object.assign(new Error(body.message), { status: res.status });
      return body.data.tokens.accessToken;
    })
    .finally(() => {
      refreshPromise = null;
    });

  return refreshPromise;
}
```

Do not add automatic retries to refresh. If the server processed it but the response was lost,
sending the old token again triggers reuse protection.

## 2. When to refresh

1. A protected request returns `401`.
2. If you already hold a newer access token than the request used, retry with it.
3. Otherwise run one refresh, then retry the original request **once**.
4. If refresh returns `401` or `403`, delete local tokens and show sign-in.
5. Do not refresh after a `401` from sign-in or from refresh itself.

### Administrator sessions

`ADMIN` and `SUPER_ADMIN` sessions have limits that other portals do not:

| Limit | Rule |
|---|---|
| Second factor | The session must have passed MFA ([two-step sign-in](admin-authentication-and-invitations.md#1-sign-in)) |
| Idle timeout | Ends after 15 minutes without an authenticated request |
| Absolute lifetime | Ends 8 hours after sign-in. Refreshing does not extend it |
| `rememberMe` | Ignored. The `rt_admin` cookie never lasts longer than the session |

The two durations are server settings (`ADMIN_SESSION_IDLE_TIMEOUT_MINUTES`,
`ADMIN_SESSION_ABSOLUTE_HOURS`); the values above are the defaults. When a limit is reached, the
request **and** the refresh answer `401 UNAUTHORIZED`: delete the tokens and show sign-in. Refreshing
a token is not activity, so a background refresh does not keep an idle session alive.

## 3. Logout

### `POST /api/v1/auth/logout`

Optional Bearer. Always send the **latest** refresh token.

Web:

```json
{}
```

with `credentials: 'include'`.

Mobile:

```json
{
  "refreshToken": "<latestRefreshToken>",
  "fcmToken": "<thisDevicePushToken>"
}
```

Optional fields:

| Field | Effect |
|---|---|
| `fcmToken` | Clears the saved push token only if it matches this device |
| `clearFcmToken: false` | Keeps the push token |

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Logged out successfully",
  "data": {
    "message": "Successfully logged out"
  }
}
```

The server ends the session that the refresh token belongs to. If a valid access token from a
different session is also sent, both sessions end. The portal refresh cookie is cleared.

> **Access token alone is not enough.** If you send only an access token from before your latest
> refresh, the server cannot find the current session and it stays signed in.

> **Invalid Bearer header fails the request.** If you send an expired or malformed `Authorization`
> header, logout returns `401` before it can log out. Omit the header if you only have the refresh
> token.

Logout returns `200` even if there was no valid session to end. Delete local tokens whatever the
response is.

## 4. Log out everywhere

### `POST /api/v1/auth/logout-all`

Requires a Bearer token.

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Signed out of all devices",
  "data": {
    "message": "Signed out of all devices"
  }
}
```

Every session and access token is revoked and the push token is cleared. The current refresh cookie
is cleared too.

## 5. List active sessions

### `GET /api/v1/auth/sessions`

Requires a Bearer token.

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Sessions retrieved successfully",
  "data": {
    "sessions": [
      {
        "id": "6a2f4d4e-1a1c-4c4b-9c6e-5f0b7c2d9a11",
        "userAgent": "Mozilla/5.0 ...",
        "ipAddress": "127.0.0.1",
        "rememberMe": false,
        "createdAt": "2026-12-10T09:00:00.000Z",
        "expiresAt": "2026-12-11T09:00:00.000Z",
        "isCurrent": true
      }
    ]
  }
}
```

Sessions are newest first. Only live sessions are returned.

## 6. Revoke one session

### `DELETE /api/v1/auth/sessions/:sessionId`

Requires a Bearer token. The session must belong to the caller.

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Session revoked successfully",
  "data": {
    "message": "Session revoked"
  }
}
```

- `404 NOT_FOUND` if the id is unknown or belongs to another user.
- Revoking the current session also clears the refresh cookie.
- Revoking another session ends only that device.

## 7. Session errors

| Status | `code` | Cause |
|---|---|---|
| `401` | `UNAUTHORIZED` | Missing/invalid/expired access token or revoked session |
| `401` | `UNAUTHORIZED` | A suspended or deactivated account used its access token |
| `403` | `FORBIDDEN` | Refresh or sign-in by a suspended or deactivated account |
| `403` | See [403 codes](../shared-auth-and-errors.md#403-codes) | Signed in, but not allowed |
| `404` | `NOT_FOUND` | Session id not owned by the caller or already gone |
| `422` | `VALIDATION_ERROR` | `sessionId` is not a UUID |
| `429` | `RATE_LIMIT_EXCEEDED` | Account security limiter |

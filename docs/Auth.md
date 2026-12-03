# Deligo Authentication API

> **Web ও Mobile developer-দের জন্য customer flow-এর পূর্ণ guide (English):** [Customer Authentication, Profile & Contact Verification](./customer-auth.md)

এই নথি বর্তমান Express route, controller, validation schema এবং auth service অনুযায়ী লেখা। API prefix `/api/v1`; তাই নিচের প্রতিটি path-এর আগে `/api/v1` বসবে। Local server-এর port `PORT` setting থেকে আসে (code ও `.env.example`-এ default `3000`)। JSON body-যুক্ত request-এ `Content-Type: application/json` পাঠান।

## Endpoint তালিকা

| Method ও path                                                      | ব্যবহারকারী                                          | Authentication                      | কাজ                                                                                                |
| ------------------------------------------------------------------ | --------------------------------------------------- | ----------------------------------- | -------------------------------------------------------------------------------------------------- |
| `POST /auth/login`                                                 | Driver, Operator, Fleet Manager, Admin, Super Admin | Public; `X-Auth-Portal` আবশ্যক       | **Shared** password login (নিচে "Shared authentication endpoints")                                 |
| `POST /auth/verify-otp`                                            | Customer, Driver, Operator                          | Public                              | **Shared** OTP verification; flow আসে server-এর OTP session থেকে                                   |
| `POST /auth/forgot-password`                                       | Driver, Operator, Fleet Manager, Admin, Super Admin | Public; `X-Auth-Portal` আবশ্যক       | **Shared** password reset OTP                                                                      |
| `POST /auth/reset-password`                                        | একই                                                 | Public; `X-Auth-Portal` আবশ্যক       | **Shared** reset                                                                                   |
| `POST /auth/refresh`                                               | যেকোনো session                                      | Refresh cookie অথবা body token      | `/auth/refresh-token`-এর alias                                                                     |
| `POST /auth/customer/request-otp`                                  | Customer                                            | Public                              | Email বা Portuguese phone-এ OTP পাঠায়; পরিচিত account হলে login, নতুন হলে signup                    |
| `POST /auth/customer/verify-otp`                                   | Customer                                            | Public                              | OTP যাচাই করে login করায় বা account তৈরি করে                                                       |
| `POST /auth/customer/resend-otp`                                   | Customer                                            | Public                              | একই session-এ নতুন OTP পাঠায়                                                                        |
| `POST /auth/google`                                                | Customer                                            | Public                              | Google login/signup                                                                                |
| `POST /auth/facebook`                                              | Customer                                            | Public                              | Facebook login/signup                                                                              |
| `POST /auth/apple`                                                 | Customer                                            | Public                              | Apple login/signup                                                                                 |
| `POST /auth/driver/signup`                                         | Driver                                              | Public                              | Email ও password দিয়ে signup শুরু                                                                    |
| `POST /auth/driver/resend-otp`                                     | Driver                                              | Public                              | Driver signup OTP পুনরায় পাঠায়                                                                      |
| `POST /auth/driver/verify-otp`                                     | Driver                                              | Public                              | OTP যাচাই করে driver account তৈরি করে                                                              |
| `POST /auth/driver/login`                                          | Driver                                              | Public                              | Password login                                                                                     |
| `POST /auth/operator/signup`                                       | TVDE Operator                                       | Public                              | Email ও password দিয়ে signup শুরু (আগে `/auth/fleet-manager/signup`)                                 |
| `POST /auth/operator/resend-otp`                                   | TVDE Operator                                       | Public                              | Signup OTP পুনরায় পাঠায়                                                                             |
| `POST /auth/operator/verify-otp`                                   | TVDE Operator                                       | Public                              | OTP যাচাই করে operator account ও খালি (`DRAFT`) Operator তৈরি করে                                  |
| `POST /auth/operator/login`                                        | TVDE Operator                                       | Public                              | Password login                                                                                     |
| `POST /auth/fleet-manager/login`                                   | Fleet Manager                                       | Public                              | Password login। Fleet Manager-এর self-service signup নেই: Operator তাঁকে নিয়োগ দিলে account তৈরি হয় |
| `POST /auth/admin/login`                                           | Admin, Super Admin                                  | Public                              | Password login (`ADMIN` ও `SUPER_ADMIN` role)                                                      |
| `POST /auth/admin/create`                                          | `ADMIN`, `SUPER_ADMIN`                              | Bearer access token                 | নতুন Admin-কে invitation পাঠায়                                                                      |
| `POST /auth/admin/resend-invite`                                   | আমন্ত্রিত Admin                                       | Public                              | Invitation email আবার পাঠায়                                                                        |
| `POST /auth/admin/set-password`                                    | আমন্ত্রিত Admin                                       | Public; invitation token body-তে    | Password সেট ও account activate করে                                                                |
| `POST /auth/{driver,operator,fleet-manager,admin}/forget-password` | ওই role                                             | Public                              | Password reset OTP পাঠায় (নিচে "Password recovery")                                                |
| `POST /auth/{driver,operator,fleet-manager,admin}/reset-password`  | ওই role                                             | Public; reset session ও OTP body-তে | নতুন password সেট করে ও সব session বাতিল করে                                                        |
| `POST /auth/change-password`                                       | যেকোনো password-ধারী role                           | Bearer access token                 | Current password দিয়ে password বদলায়; সব session বাতিল                                             |
| `GET /auth/sessions`                                               | যেকোনো role                                         | Bearer access token                 | নিজের active session-এর তালিকা                                                                     |
| `DELETE /auth/sessions/:sessionId`                                 | যেকোনো role                                         | Bearer access token                 | নিজের একটি session বাতিল                                                                           |
| `POST /auth/logout-all`                                            | যেকোনো role                                         | Bearer access token                 | সব device-এ logout                                                                                 |
| `POST /auth/refresh-token`                                         | যেকোনো session                                      | Refresh cookie অথবা body token      | Refresh token rotate করে নতুন access token দেয়                                                      |
| `POST /auth/logout`                                                | যেকোনো session                                      | Refresh token এবং/অথবা Bearer       | Session revoke করে এবং refresh cookie মুছে দেয়                                                      |
| `POST /profile/me/contact/request-otp`                             | Customer                                            | Bearer                              | বাদ পড়া (unverified) email/phone-এ OTP পাঠায়                                                       |
| `POST /profile/me/contact/verify-otp`                              | Customer                                            | Bearer                              | OTP যাচাই করে email/phone যোগ করে                                                                  |

**গুরুত্বপূর্ণ:** এখন সব role-এর জন্য shared endpoint আছে (নিচের "Shared authentication endpoints" section দেখুন); per-role route-গুলো backward compatibility-র জন্য থেকে গেছে। Customer-এর কোনো password login নেই। Customer, driver ও fleet manager-এর OTP route আলাদা; এক flow-এর `authSessionId` অন্য flow-এর route-এ চলে না। Customer-এর password নেই, তাই তার recovery route-ও নেই (OTP দিয়ে login)। Driver, Operator, Fleet Manager ও Admin-এর প্রত্যেকের নিজস্ব forgot/reset route আছে।

## Shared authentication endpoints (সব role)

যেখানে ভেতরের authentication flow একই, সেখানে role অনুযায়ী আলাদা route না রেখে একটিই shared route আছে। ছয়টি role-ই (`CUSTOMER`, `DRIVER`, `TVDE_OPERATOR`, `FLEET_MANAGER`, `ADMIN`, `SUPER_ADMIN`) এগুলো ব্যবহার করতে পারে, যেখানে flow-টি তাদের জন্য প্রযোজ্য।

| Shared route                 | Role                                                | `X-Auth-Portal`                          | কাজ                                                                                                    |
| ---------------------------- | --------------------------------------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `POST /auth/login`           | Driver, Operator, Fleet Manager, Admin, Super Admin | **আবশ্যক** (`driver`/`operator`/`admin`)  | Password login; allowed role portal থেকে আসে, কিন্তু আসল role সবসময় database থেকে                        |
| `POST /auth/verify-otp`      | Customer, Driver, Operator                          | ঐচ্ছিক                                    | OTP session-এর `flowType` দেখে সঠিক verification চালায় (customer login/signup, driver/operator signup) |
| `POST /auth/refresh`         | যেকোনো session                                      | ঐচ্ছিক (একাধিক portal cookie থাকলে দরকার) | `POST /auth/refresh-token`-এর সমান; দুটোই একই handler                                                   |
| `POST /auth/logout`          | যেকোনো session                                      | ঐচ্ছিক                                    | আগে থেকেই shared                                                                                       |
| `POST /auth/forgot-password` | Driver, Operator, Fleet Manager, Admin, Super Admin | **আবশ্যক**                                | Password reset OTP; উত্তর সবসময় একই (account আছে কি না বোঝা যায় না)                                     |
| `POST /auth/reset-password`  | একই                                                 | **আবশ্যক**                                | OTP যাচাই করে নতুন password সেট; সব session বাতিল                                                       |
| `POST /auth/change-password` | যেকোনো password-ধারী role                           | —                                        | আগে থেকেই shared (Bearer token)                                                                        |

**Role কখনো client থেকে নেওয়া হয় না।** Request body-র `role` field উপেক্ষা করা হয়। `X-Auth-Portal` শুধু _সংকীর্ণ_ করতে পারে কে route ব্যবহার করবে; এটি কাউকে বাড়তি অধিকার দেয় না:

| Portal     | যে role-গুলো ঢুকতে পারে                                                               | Refresh cookie |
| ---------- | ----------------------------------------------------------------------------------- | -------------- |
| `driver`   | `DRIVER`                                                                            | `rt_driver`    |
| `operator` | `TVDE_OPERATOR`, `FLEET_MANAGER`                                                    | `rt_operator`  |
| `admin`    | `ADMIN`, `SUPER_ADMIN`                                                              | `rt_admin`     |
| `customer` | `CUSTOMER` (password নেই: `login`/`forgot`/`reset`-এ `400 AUTH_PORTAL_NO_PASSWORD`) | `rt_customer`  |

- Header না থাকলে password route-এ `400 AUTH_PORTAL_REQUIRED`; অজানা portal হলে `400`। Header আবশ্যক রাখার কারণ: এটি ছাড়া shared `login` বুঝতে পারত না এটি admin app নাকি driver app, ফলে যেকোনো role যেকোনো app-এ ঢুকতে পারত। আগে `/auth/admin/login`-এ Driver ঢুকলে `403` হতো; এখনও তাই হয়।
- ভুল portal-এ সঠিক password দিলেও `403` হয় এবং কোনো session/cookie তৈরি হয় না।
- Forgot-password: portal-এর বাইরের account, অজানা email বা customer-এর জন্য কোনো OTP যায় না, কিন্তু উত্তর হুবহু একই। Reset session-এ account-এর নিজের role-এর scope লেখা থাকে (`DRIVER`/`OPERATOR`/`FLEET_MANAGER`/`ADMIN`); অন্য portal থেকে সেটি শেষ করা যায় না, আর request ও reset-এর মাঝে role বদলালে session বাতিল হয়।
- `verify-otp`-এ role/flow আসে server-এর OTP session থেকে। `X-Auth-Portal` দিলে সেটি session-এর flow-এর সাথে না মিললে `403`, এবং তখন OTP খরচ হয় না। Driver/Operator session-এ `email` লাগে (phone নয়)।
- OTP-র purpose আলাদা: sign-in/signup (`auth:session:*`, `flowType` = `CUSTOMER`/`DRIVER`/`OPERATOR`), password reset (`pwd_reset:session:*`), contact verification (`CONTACT_VERIFY`)। এক purpose-এর code অন্য purpose-এর route-এ চলে না।
- Rate limit: shared route ও per-role route একই flow-এর, তাই একটি account-এর identifier budget একটিই (শুধু per-IP route counter আলাদা)। নইলে `/auth/login` আর `/auth/<role>/login` মিলিয়ে একই account-এ বেশিবার password অনুমান করা যেত।

**যে route-গুলো কেন আলাদা থাকল:**

| Route                                                                                                                                           | কারণ                                                                                                                                                            |
| ----------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/auth/customer/request-otp`, `/auth/customer/resend-otp`                                                                                       | Customer-এর password নেই; code-ই credential। ভিন্ন mechanism                                                                                                     |
| `/auth/driver/signup`, `/auth/operator/signup`, `*/resend-otp`                                                                                  | Signup কোন role তৈরি হবে সেটাই client-এর উদ্দেশ্য; password-সহ payload নিয়ে OTP session তৈরি করে                                                                  |
| `/auth/google`, `/auth/facebook`, `/auth/apple`                                                                                                 | Provider token দিয়ে ভিন্ন mechanism                                                                                                                              |
| `/auth/admin/create`, `/auth/admin/set-password`, `/auth/admin/resend-invite`                                                                   | Invitation token-ভিত্তিক; self-service নয়                                                                                                                        |
| `/auth/fleet-manager/signup`, `/resend-otp`, `/verify-otp`                                                                                      | Deprecated alias (operator signup)                                                                                                                              |
| `/auth/{driver,operator,fleet-manager,admin}/login`, `.../forget-password`, `.../reset-password`, `/auth/{customer,driver,operator}/verify-otp` | Backward compatibility: বিদ্যমান web/mobile client ভাঙবে না। একই service code চালায়, তাই আচরণ একই। Deprecated চিহ্নিত করা হয়নি; কবে সরানো হবে তা business সিদ্ধান্ত |
| `/auth/refresh-token`                                                                                                                           | মূল নাম; `/auth/refresh` তার alias                                                                                                                               |

**Compatibility নোট:** `operator` portal-এ `FLEET_MANAGER`-ও ঢুকতে পারে (আগে `/auth/operator/login` শুধু Operator নিত)। দুটি role-ই এক cookie (`rt_operator`) ব্যবহার করত এবং authorization role অনুযায়ীই চলে, তাই বাড়তি অধিকার তৈরি হয় না; তবে শুধু-Operator কড়াকড়ি চাইলে per-role route ব্যবহার করুন। Shared `login`-এ Operator-এর জন্য `Deprecation` header পাঠানো হয় না।

### Final security review-এর পর কঠোর করা নিয়ম

- **CORS:** `X-Auth-Portal` এখন CORS `allowedHeaders`-এ আছে, তাই অন্য origin-এর browser portal shared `login`/`forgot-password`/`reset-password` (ও portal-নির্বাচনকারী refresh/logout) call করতে পারে।
- **Per-IP সীমা:** `login`, `forget/forgot-password` ও `verify-otp`-এর shared route এবং সব per-role alias একই per-IP route counter ভাগ করে (২০/১৫ মিনিট)। আলাদা account দিয়ে সব alias ঘুরে চেষ্টা করলেও মোট ২০-এর বেশি হয় না। Per-account সীমা (১০ per IP+account, ১০০ global) আগের মতোই।
- **Fleet Manager membership:** `FLEET_MANAGER` কেবল **`ACTIVE`** `OperatorMember` থাকলে login ও refresh করতে পারে। Membership না থাকা, `PENDING`, `SUSPENDED` বা `REMOVED` হলে login `403` ("This account is not authorized to sign in to this app.") — অন্য যেকোনো অননুমোদিত account-এর সঙ্গে হুবহু এক বার্তা, membership নিয়ে কিছু বলে না; আর সঠিক password না দিলে `401`। Session তৈরির একই lock-এর ভেতরে যাচাই হয়। Membership শেষ হলে refresh `401`। Operator (`TVDE_OPERATOR`) প্রভাবিত নয়; Password recovery আগের মতো চলে। Resource-level `OperatorAccess` যাচাই অপরিবর্তিত।
- **Content-Type:** সব `/auth/*` request-এ body থাকলে তা `application/json` হতে হবে; অন্যথায় `415 UNSUPPORTED_MEDIA_TYPE`, credential পড়া বা rate limiter গোনার আগেই। কারণ form (`application/x-www-form-urlencoded`, `multipart/form-data`, `text/plain`) যেকোনো সাইট থেকে CORS preflight ছাড়াই পাঠানো যায় (login CSRF)। Body ছাড়া request (logout, logout-all, cookie দিয়ে refresh) প্রভাবিত নয়। Auth ছাড়া অন্য route-এ এই নিয়ম নেই।

## Request ও response-এর সাধারণ নিয়ম

সফল response controller অনুযায়ী `success`, `statusCode`, `message` এবং প্রয়োজনমতো `data` দেয়:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Logged in successfully",
  "data": {}
}
```

Error response-এ `success: false`, `statusCode`, `message`, `code` ও `errorSources` থাকে; development environment-এ `stack`-ও থাকতে পারে। Validation error সাধারণত `422 VALIDATION_ERROR`।

ভুল OTP-এর error-এ কত বার চেষ্টা বাকি তা `meta.attemptsRemaining`-এ থাকে (customer, driver, fleet manager, contact ও password reset)। শেষ চেষ্টাও ভুল হলে `429` এবং `attemptsRemaining: 0`:

```json
{
  "success": false,
  "statusCode": 400,
  "message": "Invalid verification code",
  "code": "BAD_REQUEST",
  "errorSources": [{ "path": "", "message": "Invalid verification code" }],
  "meta": { "attemptsRemaining": 4 }
}
```

### Contact ও password validation

- Customer OTP-এর `request-otp` ও `verify-otp`-এ `email` এবং `contactNumber`-এর মধ্যে **ঠিক একটি** দিতে হবে; দুইটি বা কোনোটিই না দিলে `422`।
- Driver/fleet manager signup এবং সব password login শুধু `email` দিয়ে হয়।
- `contactNumber` অবশ্যই Portuguese `+351` নম্বর হতে হবে। National/spaced format গ্রহণ করে এবং E.164-এ normalize হয়। অন্য দেশের নম্বর প্রত্যাখ্যাত হয়।
- Email trim ও lowercase হয়।
- Signup এবং admin password: কমপক্ষে ৮ অক্ষর, uppercase, lowercase, digit এবং special character থাকতে হবে।
- Login password কেবল non-empty হতে হবে।
- `identifier`, `phone`, `firstName` ইত্যাদি schema-তে না থাকা field-এর ওপর নির্ভর করবেন না। Zod object-এর অজানা property বাদ যায়; প্রয়োজনীয় field না থাকলে validation ব্যর্থ হবে।

## Customer OTP login/signup

### OTP পাঠানো

`POST /api/v1/auth/customer/request-otp`

```json
{
  "email": "customer@example.com",
  "referralCode": "DLABC234"
}
```

অথবা:

```json
{ "contactNumber": "912 345 678" }
```

`email` বা `contactNumber` থেকে একটি আবশ্যক; `referralCode` optional, শুধু নতুন account-এ প্রযোজ্য। Response `200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Verification code sent successfully",
  "data": {
    "authSessionId": "00000000-0000-4000-8000-000000000000",
    "channel": "EMAIL",
    "maskedTarget": "c***r@example.com",
    "expiresIn": 300
  }
}
```

Response-এ account নতুন কিনা বলা হয় না। প্রতি contact-এ ৬০ সেকেন্ড cooldown ও ঘণ্টায় ৫টি code। ভুল `referralCode`-এ `400`; এতে cooldown শুরু হয় না এবং ঘণ্টার limit-এও গোনা হয় না। Cooldown চলাকালে করা request-ও ঘণ্টার limit-এ গোনা হয় না।

### OTP যাচাই

`POST /api/v1/auth/customer/verify-otp`

```json
{
  "authSessionId": "00000000-0000-4000-8000-000000000000",
  "email": "customer@example.com",
  "otp": "123456"
}
```

Session-এর একই `email` অথবা `contactNumber` দিতে হবে; `otp` ছয়টি digit। নতুন customer হলে `201`, `data.isNewUser: true`; পুরোনো customer হলে `200`, `data.isNewUser: false`। উভয় ক্ষেত্রেই `data.user` ও `data.tokens` ফেরত আসে।

Token delivery অন্য login endpoint-গুলোর মতোই: refresh token সব সময় `HttpOnly` cookie-তে সেট হয়। Web response-এর `data.tokens`-এ শুধু `accessToken` ও `expiresIn` থাকে; `refreshToken` JSON-এ আসে শুধু mobile client-এর জন্য (`x-client-platform: mobile`)। Customer OTP session 1 দিনের।

### OTP পুনরায় পাঠানো

`POST /api/v1/auth/customer/resend-otp`

```json
{ "authSessionId": "00000000-0000-4000-8000-000000000000" }
```

Response `200`-এ একই `authSessionId`; আগের code আর চলে না।

## Driver ও Operator signup

### Signup শুরু

- `POST /api/v1/auth/driver/signup`
- `POST /api/v1/auth/operator/signup`

```json
{
  "email": "driver@example.com",
  "password": "Password123!",
  "referralCode": "DLABC234"
}
```

`email` ও `password` আবশ্যক; `referralCode` optional। Response `200`-এর `data`-তে `authSessionId`, `channel` (`EMAIL`), `maskedTarget`, `expiresIn`। Email আগে থেকে থাকলে `409`; ভুল referral code-এ `400`।

### Signup OTP resend

- `POST /api/v1/auth/driver/resend-otp`
- `POST /api/v1/auth/operator/resend-otp`

```json
{ "authSessionId": "00000000-0000-4000-8000-000000000000" }
```

`email`/`contactNumber` optional; দিলে session-এর contact-এর সঙ্গে মিলতে হবে।

### Signup OTP verify

- `POST /api/v1/auth/driver/verify-otp`
- `POST /api/v1/auth/operator/verify-otp`

```json
{
  "authSessionId": "00000000-0000-4000-8000-000000000000",
  "email": "driver@example.com",
  "otp": "482913",
  "includeRefreshToken": true
}
```

`authSessionId`, `email` ও ছয়-সংখ্যার `otp` আবশ্যক; `includeRefreshToken` optional। সফল হলে `201`, `data.user` ও `data.tokens`; refresh cookie-ও সেট হয় (1 দিন)। Account `PENDING_VERIFICATION` অবস্থায় তৈরি হয়, সঙ্গে wallet এবং Driver-এর `DriverProfile` বা Fleet Manager-এর `FleetManagerProfile`।

Driver ও fleet manager-এর code সব environment-এই random; `123456` শুধু customer flow-এর test contact-এর জন্য।

## Password login

| Role          | Path                               | গ্রহণযোগ্য account role  |
| ------------- | ---------------------------------- | ---------------------- |
| Driver        | `/api/v1/auth/driver/login`        | `DRIVER`               |
| TVDE Operator | `/api/v1/auth/operator/login`      | `TVDE_OPERATOR`        |
| Fleet Manager | `/api/v1/auth/fleet-manager/login` | `FLEET_MANAGER`        |
| Admin         | `/api/v1/auth/admin/login`         | `ADMIN`, `SUPER_ADMIN` |

```json
{
  "email": "driver@example.com",
  "password": "Password123!",
  "rememberMe": true,
  "includeRefreshToken": true
}
```

শুধু email দিয়ে login হয়; phone দিয়ে নয়। `rememberMe` default `false`; `true` হলে refresh session 30 দিনের। `includeRefreshToken` optional mobile signal।

সফল response `200`; `data.user` এবং `data.tokens` থাকে। ভুল credentials-এ `401 Invalid credentials`; সঠিক credentials হলেও অন্য role হলে `403`। Suspended বা deactivated account `403` পায়। `PENDING_VERIFICATION` অবস্থায় শুধু `DRIVER` ও `TVDE_OPERATOR` login ও refresh করতে পারেন (onboarding শেষ করার জন্য); অন্য role-এ `403`। Login, OTP verify, social login ও refresh সবই একই status নিয়ম মানে (নিচে "Account status" দেখুন)। Password-এর সর্বোচ্চ দৈর্ঘ্য ৭২ অক্ষর (bcrypt-এর সীমা; এর বেশি হলে password চুপচাপ ছোট হয়ে যেত)।

## Social login (Customer)

সব endpoint public `POST`; successful response `200` এবং `data.user`, `data.tokens` দেয়। Body-তে `rememberMe` default `true`, `preferredLanguage` (`EN`/`PT`, default `EN`), `referralCode` ও `includeRefreshToken` optional।

| Path                    | আবশ্যক body field | Provider token                                                                   |
| ----------------------- | ---------------- | -------------------------------------------------------------------------------- |
| `/api/v1/auth/google`   | `idToken`        | Google ID token; configured audience ও verified email পরীক্ষা হয়                  |
| `/api/v1/auth/facebook` | `accessToken`    | Facebook user access token; server Facebook API দিয়ে যাচাই করে                   |
| `/api/v1/auth/apple`    | `idToken`        | Apple identity token; optional `user: { "firstName": "...", "lastName": "..." }` |

Linked provider account থাকলে সেটি দিয়ে login হয়। Verified provider email দিয়ে বিদ্যমান account link করা কেবল customer account-এর ক্ষেত্রে অনুমোদিত; অন্য role বা অযোগ্য account-এ `403`। Unverified provider email অন্য account-এ থাকলে `409`। Invalid provider token সাধারণত `401`; invalid referral code `400`। Facebook profile email-কে service verified বলে ধরে না।

## Access/refresh token, cookie ও platform

Access token-এর default lifetime 15 মিনিট। Refresh session default 1 দিন; `rememberMe: true` হলে 30 দিন। Login, social login, signup verify এবং refresh endpoint refresh token-কে `httpOnly` cookie-তেও সেট করে; cookie path `/api/v1/auth`। **Cookie-র নাম portal অনুযায়ী আলাদা**: `rt_customer`, `rt_driver`, `rt_operator` (`TVDE_OPERATOR` ও `FLEET_MANAGER`), `rt_admin` (`ADMIN` ও `SUPER_ADMIN`)। এক host-এ একাধিক portal থাকলে এক portal-এর login অন্যটির session মুছে ফেলে না। পুরনো shared `refreshToken` cookie আর লেখা হয় না; নতুন cookie সেট হলে সেটি মুছে ফেলা হয়, তবে refresh/logout এখনও পুরনো cookie পড়ে (migration-এর জন্য)। `Secure` production-এ, অথবা `SAMESITE_COOKIE=none` হলে চালু। Cookie-তে JavaScript access পায় না।

সব token-returning endpoint (customer OTP verify সহ):

- Default web response `data.tokens`: `accessToken`, `expiresIn`; refresh token cookie-তে থাকে।
- Mobile response-এ JSON-এ `refreshToken`-ও থাকে এবং cookie-ও সেট হয়।
- Mobile signal: `x-client-platform` বা `x-platform`-এর মান `mobile`, `android`, `ios`; অথবা body-তে `includeRefreshToken: true`; অথবা native app User-Agent (`okhttp`, `Dart`, `CFNetwork`, `Expo`, `ReactNative`)। Platform header দিলে সেটিই অগ্রাধিকার পায়; অন্য মান web হিসেবে গণ্য হয়।
- Browser request-এ mobile header দেবেন না। Mobile app JSON-এ পাওয়া refresh token Keychain/SecureStore-এ রাখবে।
- Web client সব auth request `credentials: 'include'` দিয়ে পাঠাবে, আর তার origin `CORS_ORIGIN`-এ থাকতে হবে। CORS-এ `X-Client-Platform` ও `X-Platform` header অনুমোদিত।

`POST /api/v1/auth/refresh-token`-এ body optional। Server প্রথমে body `refreshToken`, না থাকলে portal cookie নেয়। Body token থাকলে cookie-র চেয়ে সেটি অগ্রাধিকার পায়।

**কোন cookie:** একাধিক portal-এ একসাথে login থাকলে client `X-Auth-Portal: customer|driver|operator|admin` header পাঠিয়ে বেছে নেবে। Header ছাড়া ঠিক একটি portal cookie থাকলে সেটিই ব্যবহার হয়; একাধিক থাকলে `400 AMBIGUOUS_PORTAL` (অনুমান করা হয় না)। Portal cookie থেকে আসা token সেই portal-এর role-এর হতে হবে: customer-এর refresh token `rt_admin`-এ বসালেও admin/driver session হয় না (`401`)। CORS-এ `X-Auth-Portal` header অনুমোদিত করতে হবে।

```json
{ "refreshToken": "{{refreshToken}}" }
```

Refresh token প্রতিবার rotate হয়। Response `200`।

- Token **cookie** থেকে এলে (body-তে `refreshToken` নেই) নতুন refresh token শুধু cookie-তে যায়। `includeRefreshToken: true`, platform header বা User-Agent দিয়েও তা JSON-এ পাওয়া যায় না। তাই cookie jar-নির্ভর mobile app-কেও body-তে token পাঠাতে হবে।
- Token **body** থেকে এলে উপরের platform নিয়ম অনুযায়ী mobile client JSON-এ নতুন token পায়।
- আগে rotate হওয়া token আবার পাঠালে user-এর সব session বাতিল হয় (একই সময়ে দুটি request হলেও), তাই client একবারে একটিই refresh request পাঠাবে।
- Logout করা বা বাতিল করা session-এর token পাঠালে শুধু `401`; অন্য device login অবস্থায় থাকে।

প্রতিটি protected request-এ database থেকে যাচাই হয়:

- Access token শুধু `JWT_ACCESS_SECRET` ও `HS256` দিয়ে যাচাই হয়। আর কোনো secret (পুরনো `JWT_SECRET`) বা algorithm গৃহীত হয় না; refresh secret-এ sign করা token access token হিসেবে চলে না।
- Token-এ `sessionId` থাকতে হবে এবং ওই session-টি থাকতে, মেয়াদের মধ্যে ও বাতিল না হতে হবে। (Rotate হওয়া session-এর access token মেয়াদ শেষ পর্যন্ত চলে, যাতে একসাথে চলা দুটি request একে অপরকে ব্যর্থ না করে।)
- **Role token থেকে নয়, database থেকে আসে।** Token-এর role database-এর role-এর সঙ্গে না মিললে (যেমন role বদলানো হয়েছে) `401`, নতুন করে login করতে হয়।
- Suspended, deactivated বা soft-deleted account সঙ্গে সঙ্গে `401` পায়। `PENDING_VERIFICATION` অবস্থায় শুধু `DRIVER` ও `TVDE_OPERATOR` (onboarding-এর জন্য) access পায়।
- Revocation-এর সত্যিকারের উৎস PostgreSQL-এর `sessions` table। Redis-এর `revoked:*` marker শুধু দ্রুত পথ; Redis-এ marker লেখা ব্যর্থ হলে বা মুছে গেলেও বাতিল token প্রত্যাখ্যাত হয়।

কারও email প্রথমবার প্রমাণিত হলে (email OTP, অথবা verified Google/Apple), আর account-টি আগে unverified social login দিয়ে তৈরি হয়ে থাকলে, আগের সব sign-in link, session, push token ও phone number মুছে যায়। যে email অন্য account-এ আছে, unverified social login দিয়ে সেটি ব্যবহার করলে `409`।

### Logout

`POST /api/v1/auth/logout`

```json
{
  "refreshToken": "{{refreshToken}}",
  "fcmToken": "{{fcmToken}}",
  "clearFcmToken": true
}
```

সব field optional। Web client `refreshToken` cookie পাঠায়, mobile client body-তে। `Authorization: Bearer <accessToken>` header-ও optional।

- **সব সময় সর্বশেষ refresh token পাঠান।** যে session-এর token, server সেটি বাতিল করে।
- সঙ্গে **অন্য** session-এর valid access token থাকলে (যেমন refresh-এর আগের token) **দুটি session-ই** বাতিল হয়, এবং দুটির access token সঙ্গে সঙ্গে অচল হয়।
- ভুল বা মেয়াদোত্তীর্ণ Bearer header উপেক্ষা করা হয়; এজন্য `401` হয় না। মেয়াদোত্তীর্ণ refresh token দিয়েও logout করা যায়। এই server-এর sign না করা refresh token-এ কিছু বাতিল হয় না।
- শুধু refresh-এর আগের access token পাঠালে (refresh token ছাড়া), অথবা আগেই rotate হওয়া refresh token পাঠালে, **বর্তমান session চালু থেকে যায়**।
- চলমান refresh request শেষ হওয়ার পর logout করুন।
- `fcmToken` দিলে সংশ্লিষ্ট user-এর push token শুধু সেটির সঙ্গে মিললে মোছে; না দিলে default-এ মোছে। `clearFcmToken: false` দিলে রাখা হয়।

Response `200` (বাতিল করার মতো session না থাকলেও); refresh cookie clear করা হয়।

### Session তালিকা, একটি session বাতিল, সব device-এ logout

সব endpoint-এ `Authorization: Bearer <accessToken>` লাগে এবং কেবল নিজের session নিয়ে কাজ করে।

`GET /api/v1/auth/sessions` → `200`, `data.sessions[]`: `id`, `isCurrent`, `userAgent`, `ipAddress`, `rememberMe`, `createdAt`, `expiresAt`। শুধু বাতিল-না-হওয়া ও মেয়াদের মধ্যের session আসে। Token, token hash বা অন্য কোনো credential কখনও আসে না। মনে রাখুন: refresh করলে session `id` ও `createdAt` নতুন হয় (rotation), তাই `isCurrent` দেখে বর্তমান device চিনুন।

`DELETE /api/v1/auth/sessions/:sessionId` → `200`। Session-টি সঙ্গে সঙ্গে অচল হয় (access ও refresh token দুটিই) এবং তার socket বন্ধ হয়। অন্য user-এর বা না-থাকা session `404` (দুটির উত্তর একই, তাই id যাচাই করে দেখা যায় না); `sessionId` UUID না হলে `422`। নিজের বর্তমান session বাতিল করলে সেটি logout, এবং refresh cookie মুছে যায়। Ownership service-এ যাচাই হয়, শুধু controller-এ নয়।

`POST /api/v1/auth/logout-all` → `200`। ওই user-এর **সব** session (আগে rotate হওয়াগুলোসহ) বাতিল হয়, সব access token অচল হয় (Redis marker ও database দুটিতেই), পুরনো কোনো refresh token আর চলে না, socket বন্ধ হয় এবং push token (`fcmToken`) মোছে। একসাথে চলা refresh-এর সঙ্গে race করলেও কোনো live session থাকে না (user row lock)।

### Password বদলানো

`POST /api/v1/auth/change-password`, body `{ "currentPassword": "...", "newPassword": "..." }` (নতুন password signup-এর নিয়ম মানে)। ভুল current password `401`; একই password `400`; দুর্বল password `422`; password-বিহীন account (customer, শুধু social) `400 NO_PASSWORD`; একই সময়ে দুটি পরিবর্তনে একটি সফল, অন্যটি `409`। সফল হলে **সব** session বাতিল হয় (বর্তমান device-সহ); সবখানে আবার login করতে হয়। Current password অনুমান ঠেকাতে প্রতি user-এ ১৫ মিনিটে ১০টি request।

## Customer-এর বাদ পড়া email/phone যোগ করা

Login করা **customer** শুধু **যে contact এখনো verified নয়** সেটি যোগ করতে পারেন: email যখন `isEmailVerified` `false`, phone যখন `isPhoneVerified` `false`। **Verified email বা phone এখান থেকে বদলানো যায় না** (`409`, message: `Verified contact cannot be replaced directly`), নতুন value আগেরটির মতো হলেও। না হলে চুরি হওয়া একটি session দিয়েই account অন্যের contact-এ সরিয়ে নেওয়া যেত। বর্তমানে verified contact বদলানোর কোনো self-service flow নেই। নতুন contact-এ পাঠানো OTP যাচাই না হওয়া পর্যন্ত কিছুই সংরক্ষিত হয় না। দুটি endpoint-এই Bearer access token লাগে; driver, fleet manager ও admin `403` পায়।

### 1. OTP পাঠানো

`POST /api/v1/profile/me/contact/request-otp`

```json
{ "type": "EMAIL", "email": "new@example.com" }
```

```json
{ "type": "PHONE", "phone": "912 345 678" }
```

`type` অনুযায়ী শুধু সেই field দিতে হবে। Phone অবশ্যই Portuguese `+351` নম্বর (SMS login-এর মতোই); E.164-এ normalize হয়। Response `200`: `authSessionId`, `channel`, `maskedTarget`, `expiresIn`।

- অন্য account-এ যাচাই করা email/phone হলে `409` (soft-deleted account-এর contact, এবং staff/driver-এর unverified email-ও)।
- নিজের account-এ ওই ধরনের contact আগে থেকেই verified থাকলে `409` `Verified contact cannot be replaced directly`। এ ক্ষেত্রে কোনো code পাঠানো হয় না এবং কোনো send limit খরচ হয় না।
- প্রতি contact-এ ৬০ সেকেন্ড cooldown ও ঘণ্টায় ৫টি code (login OTP-এর সঙ্গে একই limit); প্রতি account-এ ঘণ্টায় ৫টি। Cooldown-এ আটকে যাওয়া request এই ঘণ্টার limit-গুলোতে গোনা হয় না। তবে প্রতি account ও endpoint-এ ১৫ মিনিটে ১০টি request-এর সাধারণ limit সব request গোনে।
- পাঠানো না গেলে `502`।
- শুধু `NODE_ENV=development`-এ `*@deligo.test` ও `+35191000000X`-এর code `123456`।
- আলাদা resend endpoint নেই; cooldown-এর পর আবার request করুন।

### 2. OTP যাচাই

`POST /api/v1/profile/me/contact/verify-otp`

```json
{ "authSessionId": "00000000-0000-4000-8000-000000000000", "otp": "123456" }
```

Response `200`-এ হালনাগাদ profile ফেরত আসে; contact verified হিসেবে সংরক্ষিত হয় এবং পরে সেটি দিয়ে OTP login করলে একই account খোলে।

- যে account request করেছিল শুধু সেটিই session ব্যবহার করতে পারে। অন্য কেউ `404` পায়, এবং এতে মালিকের attempt কমে না।
- Code একবারই ব্যবহার করা যায়। ৫ম ভুল code-এ `429` দিয়ে session শেষ হয়; এরপর `404`।
- Contact session login/signup route-এ, বা login session এখানে ব্যবহার করলে `400 OTP_FLOW_MISMATCH`।
- এর মধ্যে অন্য account contact-টি যাচাই করে ফেললে `409`।
- Code পাঠানোর পরে ওই ধরনের contact অন্য কোনোভাবে verified হয়ে গেলে (যেমন আগে চাওয়া আরেকটি code দিয়ে) `409` `Verified contact cannot be replaced directly`; কিছুই বদলায় না।
- অন্য কোনো account-এ contact-টি **unverified** অবস্থায় থাকলে সেখান থেকে সরিয়ে দেওয়া হয়।

### Message-এর ভাষা

Email ও SMS user-এর `preferredLanguage` (`en`/`pt`) অনুযায়ী যায় এবং স্পষ্টভাবে বলে যে code-টি **contact যাচাই** করার জন্য (`verify your contact` / `verificar o seu contacto`)। Email template: `contact-verification.ejs`; SMS text: `profile.constant.ts`। Portuguese SMS-এ ইচ্ছা করে accent-ওয়ালা অক্ষর নেই (GSM-7)। Login/signup OTP-এর message বদলায়নি।

## Profile preference

`PATCH /api/v1/profile/me` দিয়ে customer `firstName`, `lastName`, `avatar`, `countryCode`, `preferredLanguage`, `homeAddress`, `workAddress`, `emergencyContactNumber` বদলাতে পারেন (সব optional)।

| Field               | নিয়ম                                                                                                                                                                 |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `preferredLanguage` | `en` বা `pt` (যেকোনো case); default `en`। `GET /profile/me` lowercase দেয়। Login response-এর `user.preferredLanguage` এবং social login-এর request আগের মতো `EN`/`PT` |
| `countryCode`       | ISO 3166-1 alpha-2, যেমন `PT`                                                                                                                                        |
| `avatar`            | আগে `POST /upload` (`folder=avatars`) দিয়ে upload করে পাওয়া URL                                                                                                      |

`phone` পাঠালে `422`; `email` উপেক্ষা করা হয়। বাদ পড়া email/phone উপরের contact endpoint দিয়ে যোগ করা যায়; verified হলে বদলানো যায় না। `GET /profile/me` এখন `isEmailVerified`, `isPhoneVerified`, `avatar`, `countryCode`, `preferredLanguage`-ও দেয়।

## Admin invitation

### Admin তৈরি

`POST /api/v1/auth/admin/create`-এ `ADMIN` বা `SUPER_ADMIN` Bearer token আবশ্যক:

```json
{
  "firstName": "Sam",
  "lastName": "Admin",
  "email": "sam.admin@example.com",
  "role": "ADMIN"
}
```

`role` `ADMIN` বা `SUPER_ADMIN`; default `ADMIN`। `SUPER_ADMIN` কেবল SUPER_ADMIN তৈরি করতে পারে। সফল response `201`; invite token response body-তে নয়, invitation email link-এ থাকে। Token ২৪ ঘণ্টা কার্যকর এবং URL `ADMIN_FRONTEND_URL`-এর `/set-password?token=...` path ব্যবহার করে।

### Password সেট

`POST /api/v1/auth/admin/set-password` public; email invite থেকে পাওয়া token body-তে দিতে হবে:

```json
{
  "token": "<invitation token>",
  "password": "NewAdmin123!"
}
```

সফল হলে `200`; account activate হয়, password সেট হয়, invitation token একবার ব্যবহার করে invalid হয়, এবং আগের সব session বাতিল হয়। ভুল/মেয়াদোত্তীর্ণ token-এ `400`।

### Invitation আবার পাঠানো

`POST /api/v1/auth/admin/resend-invite`, body `{ "email": "sam.admin@example.com" }`। উত্তর **সব email-এর জন্য হুবহু এক**: `200` ও `"If a pending administrator account exists for this email, an invitation has been sent."`; অজানা email, non-admin, আগে থেকে active admin আর password সেট থাকা account-এর জন্য কোনো error নেই এবং কিছু পাঠানোও হয় না। কেবল password-সেট-না-হওয়া pending Admin/Super Admin invitation পায়। Email-গুলো একটি আলাদা cooldown (৬০ সেকেন্ড) ও ঘণ্টায় ৫টির সীমায় গোনা হয় (সব email-এর জন্য সমান), তাই একই inbox-এ বারবার invitation যায় না; সীমা পেরোলে সবার জন্য `429`। Delivery ব্যর্থ হলে তা শুধু log হয়, caller-কে জানানো হয় না।

### Password recovery (forgot / reset)

প্রতিটি password-ধারী role-এর নিজের route আছে; reset session শুধু যে route-পরিবার শুরু করেছে সেখানেই শেষ করা যায়:

| Role                   | Forgot                                     | Reset                                     |
| ---------------------- | ------------------------------------------ | ----------------------------------------- |
| `DRIVER`               | `POST /auth/driver/forget-password`        | `POST /auth/driver/reset-password`        |
| `TVDE_OPERATOR`        | `POST /auth/operator/forget-password`      | `POST /auth/operator/reset-password`      |
| `FLEET_MANAGER`        | `POST /auth/fleet-manager/forget-password` | `POST /auth/fleet-manager/reset-password` |
| `ADMIN`, `SUPER_ADMIN` | `POST /auth/admin/forget-password`         | `POST /auth/admin/reset-password`         |

Customer-এর password নেই (OTP দিয়ে login), তাই তার জন্য recovery নেই। **আচরণ-পরিবর্তন:** আগে `/auth/admin/*` যেকোনো non-customer role ব্যবহার করতে পারত; এখন কেবল `ADMIN`/`SUPER_ADMIN`। Driver, Operator ও Fleet Manager উপরের নিজস্ব route ব্যবহার করবে।

```json
{ "email": "sam.admin@example.com" }
```

Response সব ক্ষেত্রে `200` এবং হুবহু একই আকারের: `data.result`-এ `resetSessionId`, `channel`, `maskedTarget`, `expiresIn`, `maxAttempts`, `message`। Account আছে কি না তা এই উত্তর থেকে জানা যায় না। **Reset আসলে শুরু হয়** শুধু তখন, যখন email-এ ওই route-পরিবারের role-এর একটি বিদ্যমান account আছে, সেটি ব্যবহারযোগ্য (`ACTIVE`, অথবা onboarding role-এর `PENDING_VERIFICATION`; suspended/deactivated/deleted নয়) এবং তার password আছে। বাকি সব ক্ষেত্রে (অজানা email, customer, suspended account, শুধু social account, অন্য role-এর email) কোনো code পাঠানো হয় না এবং `resetSessionId` একটি অকেজো UUID, যা reset-এ মেয়াদোত্তীর্ণ session-এর মতোই `400` দেয়। কাজেই "সফল" উত্তর মানে "code পাঠানো হয়েছে" নয়; এটি ইচ্ছাকৃত (account enumeration ঠেকাতে)। Code পাঠানো ব্যর্থ হলে সেটি server log-এ যায় (email মোছা অবস্থায়), caller-কে জানানো হয় না, code বাতিল হয় এবং cooldown শেষে আবার চেষ্টা করা যায়। Code background-এ পাঠানো হয়, যাতে response-এর সময় থেকে account আছে কি না বোঝা না যায়।

প্রতি email-এ ৬০ সেকেন্ড cooldown ও ঘণ্টায় ৫টি send, যা সব flow-এর (signup, customer login, resend, contact verify, recovery) মধ্যে ভাগ করা এবং email আছে কি না নির্বিশেষে গোনা হয়। একটি account-এ একসময়ে একটিই live reset session থাকে: নতুন request আগেরটি ও তার code বাতিল করে।

`POST /api/v1/auth/<family>/reset-password`

```json
{
  "resetSessionId": "00000000-0000-4000-8000-000000000000",
  "otp": "482913",
  "password": "NewAdmin123!"
}
```

সফল হলে `200`; password বদলায় (শুধু বিদ্যমান password; কখনও নতুন তৈরি হয় না) এবং ওই user-এর **সব** session ও access token একই database transaction-এ বাতিল হয়। একই সময়ে চলা login নতুন session তৈরি করতে পারে না (সেটি `401` পায়)। ভুল code-এ `400` ও `meta.attemptsRemaining`; ৫ম ভুলে `429`। অজানা, মেয়াদোত্তীর্ণ, ব্যবহৃত বা অন্য route-পরিবারের reset session-এ `400`। `resetSessionId` UUID না হলে `422`।

- প্রতি reset session-এ সর্বোচ্চ ৫টি code যাচাই হয়, একসাথে অনেক request এলেও। Code একবারই ব্যবহার করা যায়।
- ১৫ মিনিটের request limit: প্রতি IP-তে ২০টি, প্রতি reset session-এ ১০টি, প্রতি IP ও account-এ ১০টি, এবং প্রতি account-এ সব IP মিলিয়ে ১০০টি। শেষেরটি ইচ্ছাকৃতভাবে ঢিলা: কেউ অন্যের email জেনে নিজের limit দিয়ে তাকে আটকাতে পারে না। Limit পার হলে `429` ও `Retry-After`।

## প্রধান status ও error

| Status | Auth-এ দেখা যায় এমন কারণ                                                                                                                   |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `200`  | OTP পাঠানো, login, social login, refresh, logout, admin password সেট/reset                                                                 |
| `201`  | Customer OTP দিয়ে নতুন account, driver/fleet signup verify, admin invite তৈরি বা পুনরায় পাঠানো                                               |
| `400`  | ভুল/মেয়াদোত্তীর্ণ OTP, session contact mismatch, `OTP_FLOW_MISMATCH`, invalid referral/invite token                                           |
| `401`  | ভুল credentials, invalid/expired/reused refresh token, invalid Bearer (protected route) বা provider token                                   |
| `403`  | ভুল role, suspended/deactivated account, `ACTIVE` নয় এমন account-এর refresh, অনুমোদনহীন SUPER_ADMIN invite                                   |
| `404`  | OTP/signup/contact session পাওয়া যায়নি বা মেয়াদ শেষ                                                                                        |
| `409`  | Email/phone আগেই ব্যবহৃত; অথবা verified contact বদলানোর চেষ্টা                                                                                |
| `422`  | Body/schema validation ব্যর্থ                                                                                                                |
| `429`  | Auth rate limit, OTP cooldown/send/resend limit বা ভুল OTP attempt limit                                                                    |
| `503`  | Rate limiter-এর Redis পাওয়া যাচ্ছে না (`RATE_LIMIT_UNAVAILABLE`): auth route **fail closed**, অর্থাৎ অনুরোধ প্রত্যাখ্যাত হয়, চুপচাপ পার হয় না     |
| `500`  | Admin invitation email পাঠাতে না পারা (`EMAIL_DELIVERY_FAILED`) সহ অপ্রত্যাশিত server error                                                  |
| `502`  | OTP email বা SMS পাঠানো যায়নি (`OTP_EMAIL_DELIVERY_FAILED`, `SMS_DELIVERY_FAILED`); বার্তা সবসময় সাধারণ, provider-এর error কখনও ফেরত যায় না |

OTP ৬ digit এবং default ৫ মিনিট কার্যকর; signup ও customer OTP session default ১৫ মিনিট। Resend-এ ৬০ সেকেন্ড cooldown ও প্রতি session-এ সর্বোচ্চ ৩টি resend; cooldown, resend-গণনা ও নতুন code বসানো Redis-এ একটিই atomic ধাপ, তাই একসাথে অনেক resend এলেও ঠিক একটি সফল হয় এবং বাকিগুলো কোটা খরচ করে না। Driver/Operator signup-ও এখন একই cooldown ও ঘণ্টার কোটা মানে। ৫টি ভুল code-এর পর session শেষ হয় (customer, driver, fleet manager route-এ পরের চেষ্টাও `429`; contact route-এ `404`)। Auth route-এ limiter (logout ও password reset যাচাই বাদে; reset-এর limit উপরে)। ১৫ মিনিটে: প্রতি IP ও route-এ ২০টি; প্রতি IP, route ও `email`/`contactNumber`/`authSessionId`/`token`-এ ১০টি; এবং সব IP মিলিয়ে প্রতি route ও identifier-এ ১০০টি। Counter route-অনুযায়ী আলাদা, তাই login-এর limit শেষ হলে একই email-এর signup বা recovery আটকায় না; আর অন্য IP থেকে ভুল login করে কেউ আসল মালিককে আটকাতে পারে না। Route-এর বানান (বড়/ছোট হাতের অক্ষর, শেষের `/`) যাই হোক, একই counter গোনা হয়। Refresh: প্রতি IP-তে ৫ মিনিটে ৬০টি। Change password, session বাতিল ও logout-all: প্রতি user ও route-এ ১৫ মিনিটে ১০টি। Redis সাড়া না দিলে (২ সেকেন্ডের বেশি) auth limiter `503` দেয়; শুধু capacity-র জন্য limiter (general, ride, upload) খোলা থাকে।

প্রতিটি OTP session শুধু নিজের flow-তে (customer, driver, fleet manager, contact) ব্যবহার করা যায়; অন্য flow-এর verify বা resend route-এ পাঠালে `400 OTP_FLOW_MISMATCH`। Resend করলে ভুল attempt-এর হিসাব reset হয় না। SMS OTP শুধু verified phone number-এর account-এ login করায়।

## প্রাসঙ্গিক environment config

| Variable                                                               | কাজ                                                                                                                                                                                |
| ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`                              | Access ও refresh token-এর আলাদা signing secret (HS256)। Production-এ `JWT_ACCESS_SECRET` আবশ্যক, দুটি আলাদা হতে হবে এবং placeholder হতে পারবে না                                     |
| `JWT_SECRET`                                                           | শুধু local development-এ `JWT_ACCESS_SECRET` না থাকলে তার বিকল্প। **আর কখনও দ্বিতীয় verification key নয়**: এই secret-এ sign করা পুরনো token এখন প্রত্যাখ্যাত (user-কে আবার login করতে হবে) |
| `JWT_EXPIRES_IN`                                                       | বাতিল (deprecated), আর ব্যবহার হয় না; পুরনো `.env` যাতে চালু হয় সেজন্য রাখা                                                                                                            |
| `JWT_ACCESS_EXPIRES_IN`                                                | Access-token expiry; default `15m`                                                                                                                                                 |
| `JWT_REFRESH_EXPIRES_IN_DEFAULT`, `JWT_REFRESH_EXPIRES_IN_REMEMBER`    | Refresh expiry; default `1d` / `30d`                                                                                                                                               |
| `OTP_EXPIRES_IN_SECONDS`, `SIGNUP_SESSION_TTL_SECONDS`                 | OTP/session lifetime; default `300` / `900`                                                                                                                                        |
| `SAMESITE_COOKIE`                                                      | `lax` (default), `strict` অথবা `none`                                                                                                                                              |
| `SMTP_*`, `EMAIL_FROM_NAME`, `EMAIL_FROM_ADDRESS`                      | OTP, welcome ও admin invitation email; production-এ `SMTP_USER` ও `SMTP_PASS` আবশ্যক                                                                                                |
| `BULKGATE_APPLICATION_ID`, `BULKGATE_APPLICATION_TOKEN`                | SMS OTP; production-এ আবশ্যক                                                                                                                                                        |
| `NODE_ENV`                                                             | না দিলে `production`। `development` শুধু নিজের machine-এর জন্য: error stack, না-পাঠানো message console-এ, এবং test account-এ `123456`                                                 |
| `GOOGLE_CLIENT_ID`, `GOOGLE_ANDROID_CLIENT_ID`, `GOOGLE_IOS_CLIENT_ID` | Google token audience                                                                                                                                                              |
| `FACEBOOK_APP_ID`, `FACEBOOK_APP_SECRET`                               | Facebook token যাচাই                                                                                                                                                               |
| `APPLE_CLIENT_ID`, `APPLE_BUNDLE_ID`                                   | Apple token audience। সব environment-এ আসল Apple token-ই যাচাই হয়; কোনো demo mode নেই                                                                                              |
| `ADMIN_FRONTEND_URL`                                                   | Admin invitation link-এর base URL                                                                                                                                                  |

পূর্ণ config ও environment setup-এর জন্য `.env.example` দেখুন।

## Account status

সব প্রবেশপথ (password login, customer OTP verify, social login, refresh, প্রতিটি protected request) একই নিয়ম মানে:

| Status                     | Session পাবে?                                                       |
| -------------------------- | ------------------------------------------------------------------- |
| `ACTIVE`                   | হ্যাঁ                                                                 |
| `PENDING_VERIFICATION`     | শুধু `DRIVER` ও `TVDE_OPERATOR` (onboarding শেষ করতে); অন্য role `403` |
| `SUSPENDED`, `DEACTIVATED` | না: `403`। বিদ্যমান session-ও সঙ্গে সঙ্গে অচল                          |
| soft-deleted               | না                                                                  |

নিয়মগুলো Session তৈরির মুহূর্তে user row lock ধরে _আবার_ যাচাই হয়, তাই suspension, password reset/change বা logout-all-এর সঙ্গে race করা login/refresh কোনো live session রেখে যেতে পারে না।

- **KYC suspension-কে ছুঁতে পারে না।** Document জমা দেওয়া, approve, reject ও review কোনোটিই suspended/deactivated account-কে বদলায় না: `409 Cannot ...`। শুধু block/unblock বা status পরিবর্তন suspension তোলে। Block-এর আগের status (`previousStatus`) রাখা হয় এবং unblock সেটি ফিরিয়ে দেয়।
- `PATCH /users/:id/status` (Admin): `ACTIVE` শুধু suspended/deactivated account-কে ফেরায়; onboarding role-এর account আগের অবস্থায় (সাধারণত `PENDING_VERIFICATION`) ফেরে, সরাসরি `ACTIVE` নয়। কখনও-না-সক্রিয় account-কে `ACTIVE` করা যায় না (`400`): সেটি KYC review বা invitation-এর কাজ। `SUSPENDED`/`DEACTIVATED` করলে সব session বাতিল হয়; Driver হলে অফলাইন হয়, কিন্তু **চলমান ride বদলায় না**: ride শেষ হয়, শুধু ভবিষ্যৎ eligibility যায় (Driver eligibility `EligibilityService` একমাত্র কর্তৃপক্ষ)।
- Admin invitation link একবারই চলে (একসাথে অনেকবার পাঠালেও একটি সফল), এবং শুধু `PENDING_VERIFICATION` admin-কে সক্রিয় করে; suspended admin-এর পুরনো invitation কিছুই করে না (`400`)।

## Role, permission ও ownership

- `authorize(...roles)`/`requireRole(...)`: route-এ role লাগে। `SUPER_ADMIN` শুধু `ADMIN`-এর route পায়; `ADMIN` কখনও `SUPER_ADMIN`-এর route নয়।
- **ADMIN ও SUPER_ADMIN এক নয়:** অন্য কোনো admin-এর (`ADMIN` বা `SUPER_ADMIN`) account status শুধু `SUPER_ADMIN` বদলাতে পারে; `SUPER_ADMIN` তৈরি করতে পারে শুধু `SUPER_ADMIN`; নিজের status কেউ বদলাতে পারে না। **শেষ active `SUPER_ADMIN`-কে suspend/deactivate করা যায় না** (`403`), এমনকি দুজন একসাথে একে অপরকে করতে চাইলেও (একটি advisory lock এগুলো ক্রমানুসারে চালায়)। কে কাজ করছে তা database থেকে পড়া হয়, token থেকে নয়।
- এখনও **কোনো role-পরিবর্তনের API নেই**। `AdminProfile.accessLabel` (`SUPPORT`/`REGIONAL`) কোথাও প্রয়োগ হয় না; এর অর্থ ব্যবসায়িক সিদ্ধান্ত (নিচে "বাকি সিদ্ধান্ত")।
- **Operator ownership** (`src/modules/operator/operator.access.ts`, `OperatorAccess`): Operator বা Fleet Manager-এর যেকোনো Operator-সংক্রান্ত service নিজের `operatorId` client-এর কাছ থেকে নেয় না, এখান থেকে যাচাই করে নেয়।
  - `TVDE_OPERATOR`: কেবল যে Operator-এর `userId` সে নিজে।
  - `FLEET_MANAGER`: কেবল যে Operator-এ তার **`ACTIVE`** `OperatorMember` আছে। `PENDING`, `SUSPENDED` বা `REMOVED` membership কিছুই দেয় না, এবং তা _পরের call_ থেকেই কার্যকর (cache নেই)।
  - `ADMIN`/`SUPER_ADMIN`: যেকোনো Operator, কিন্তু কোনটি তা বলতে হবে।
  - Role একই query-তে database-এর সঙ্গে মিলিয়ে দেখা হয়, তাই পুরনো token-এর role কিছু খুলতে পারে না। অন্যের Operator আর না-থাকা Operator-এর উত্তর একই (`404`), তাই id অনুমান করা যায় না। `requireApproved` দিলে Operator `APPROVED` হতে হয়।
  - `requireActiveFleetMember` middleware আগের মতোই `req.operatorId` সেট করে।
- Operator-এর document/signature URL এখন আমাদের নিজস্ব file storage-এর URL হতে হবে (`422` অন্যথায়); আগে যেকোনো URL চলত।

## আচরণ-পরিবর্তন (compatibility)

1. `/auth/admin/forget-password` ও `/reset-password` আর Driver/Operator/Fleet Manager-এর জন্য চলে না; তাদের নিজস্ব route ব্যবহার করুন।
2. Refresh cookie-র নাম এখন portal অনুযায়ী (`rt_*`)। পুরনো `refreshToken` cookie পড়া চলে, লেখা বন্ধ। Mobile (body token) অপরিবর্তিত। একাধিক portal-এ login থাকলে `X-Auth-Portal` লাগে।
3. পুরনো `JWT_SECRET`-এ sign করা access token আর গৃহীত নয়।
4. `sessionId` ছাড়া বা role-মিলহীন access token প্রত্যাখ্যাত।
5. `PENDING_VERIFICATION` `DRIVER`/`TVDE_OPERATOR` এখন refresh করতে পারে (আগে ১৫ মিনিট পরপর login লাগত)।
6. Forgot-password-এর উত্তর সব ক্ষেত্রে একই আকারের (`maxAttempts` সবসময় থাকে); ডেলিভারি ব্যর্থ হলে আর `502` নয়।
7. Social login-এ বিদ্যমান link-করা account `CUSTOMER` না হলে `403`।
8. Password সর্বোচ্চ ৭২ অক্ষর (signup/reset/change)।
9. Rate limit: auth route-এ ঢিলা global counter ও কড়া per-IP counter (উপরে); Redis বন্ধ থাকলে `503`।
10. Operator document URL-এ বাইরের URL `422`। KYC/approval-এর suspended account-এ `409`।

## বাকি সিদ্ধান্ত ও পরিচিত সীমা

- **ADMIN-এর সীমা:** pricing (`PATCH /pricing/:vehicleType`), finance ledger ও promotion এখন `ADMIN` ও `SUPER_ADMIN` দুজনের জন্যই খোলা। কোনটি `SUPER_ADMIN`-এ সীমিত হবে, তা ব্যবসায়িক সিদ্ধান্ত। `authorize('SUPER_ADMIN')` তৈরি আছে, route-এ বসানোই বাকি। `accessLabel`-এর অর্থও সিদ্ধান্ত-সাপেক্ষ।
- Session `id` প্রতিটি refresh-এ নতুন হয় (এক session = এক token প্রজন্ম); স্থায়ী "device id" দরকার হলে schema-তে `familyId` লাগবে।
- Distributed guessing-এ কোনো account-এর login প্রতি ১৫ মিনিটে ১০০ অনুরোধের পর অস্থায়ীভাবে আটকাতে পারে; পূর্ণ সমাধান CAPTCHA/risk scoring, যা এই task-এর বাইরে।
- Customer request-otp এখনও অন্য role-এর email-এ code পাঠায় (verify-এ প্রত্যাখ্যাত হয়)। এটি staff email-এ OTP spam ঘটাতে পারে; ঠেকাতে অনুরোধ আচরণ বদলাতে হবে, তাই আলাদা সিদ্ধান্ত।
- **Auth-এর বাইরের blocker:** Emergency/SOS SMS অপব্যবহার (`/safety/sos`) Safety module-এর বিষয়; এই task-এ বদলানো হয়নি।

## Deprecated route (সাময়িক alias)

Sprint 1-এ পুরনো "fleet manager" onboarding-কে Operator onboarding নাম দেওয়া হয়েছে। পুরনো route এখনও চলে, একই code-এ যায় এবং response-এ `Deprecation: true` ও `Link: <নতুন route>; rel="successor-version"` header থাকে।

| পুরনো route                            | নতুন route                        | পার্থক্য                                                                                                |
| ------------------------------------- | -------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `POST /auth/fleet-manager/signup`     | `POST /auth/operator/signup`     | নেই; `TVDE_OPERATOR` তৈরি হয়                                                                          |
| `POST /auth/fleet-manager/resend-otp` | `POST /auth/operator/resend-otp` | নেই; এক path-এ শুরু করে অন্য path-এ শেষ করা যায়                                                          |
| `POST /auth/fleet-manager/verify-otp` | `POST /auth/operator/verify-otp` | `data.user.role` এখন `TVDE_OPERATOR`                                                                  |
| `POST /auth/fleet-manager/login`      | `POST /auth/operator/login`      | Operator এখনও login করতে পারেন (deprecated); নিয়োগপ্রাপ্ত `FLEET_MANAGER`-এর login এটিই (deprecated নয়) |
| `/fleet/onboarding/*`                 | `/operator/onboarding/*`         | পুরনো field নাম ও response shape বজায় থাকে                                                             |

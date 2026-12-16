# AWS Console Deployment Guide (Amplify + Cognito login)

**How it is split**
- **AWS Amplify** hosts the **web page** and deploys it straight from GitHub.
- **Amazon Cognito** handles **user login**. Users in the `Staff` group get full access. Everyone else is a student and can only see and request their own loans.
- **EC2 + Load Balancer + CloudFront** host the **API**. The API checks the Cognito login token on every request.
- **DynamoDB** stores the data. **Lambda** writes the audit log.
- **IAM** secures *your* login to AWS (Step 1) and gives EC2 and Lambda least-privilege roles (Step 5).

```
Browser ──► Amplify (web page) ──► Cognito (login page) ──► back to app with a token
   │
   └─ API calls + token ──► CloudFront ──► Load Balancer ──► EC2 ×2 ──► DynamoDB ──► Stream ──► Lambda
```

Use **one region** for everything. This guide uses **Europe (London) `eu-west-2`**. If you pick another region, change `eu-west-2` in the IAM policies and in `scripts/ec2-user-data.sh`.

📸 = take a screenshot for your report evidence.

> **Using AWS Academy / Learner Lab?** You usually **cannot create IAM users or roles** there. Skip Step 1. In Step 5, use the ready-made **`LabRole`** for Lambda and **`LabInstanceProfile`** for EC2, and explain in your report that in a real account you would use the least-privilege policies in `iam/`.

---

## Step 0: Put the code on GitHub

1. Create a **public** GitHub repository and upload every file from this project, except the `node_modules` folder. Keep `amplify.yml` in the **root** of the repo.
2. Find your **AWS Account ID** (top-right menu in the console, 12 digits). In both files in `iam/`, replace `ACCOUNT_ID` with it.
3. You will fill in the values at the top of `scripts/ec2-user-data.sh` as you go (Steps 2 and 3).

---

## Step 1: IAM: secure your own AWS console login

Don't use the root account for daily work.

1. Signed in as root, go to **top-right menu → Security credentials → Assign MFA device**. Add an authenticator app. 📸
2. Go to **IAM → User groups → Create group**. Name it `Admins` and attach **AdministratorAccess**.
3. Go to **IAM → Users → Create user**. Name it `admin-yourname` and tick **Provide user access to the AWS Management Console**. Add the user to `Admins`.
4. Open the new user and go to **Security credentials → Assign MFA device**. 📸
5. **Sign out**, then sign back in with the **IAM user sign-in URL** shown on the IAM dashboard. Do every step below as this user. 📸

---

## Step 2: Amplify (web page hosting)

1. Go to **AWS Amplify → Create new app → GitHub**. Authorise Amplify and choose your **repository** and the **main** branch.
2. App name: `campus-kit-loans`. Amplify detects `amplify.yml` (baseDirectory `app/public`). Let it **create a new service role**.
3. Click **Save and deploy** and wait about 1–2 minutes. 📸
4. Copy the app's **domain**, for example `https://main.d1a2b3c4d5e6f7.amplifyapp.com`, and put it in `scripts/ec2-user-data.sh` as `AMPLIFY_URL` (no `/` at the end).

> The site will say **"Server not reachable"** until Step 11. That's expected.

---

## Step 3: Amazon Cognito (user login)

**Create the user pool**
1. Go to **Amazon Cognito → User pools → Create user pool**.
2. Application type: **Single-page application (SPA)**. Application name: `campus-kit-web`.
3. Sign-in identifiers: **Email**. Tick **Enable self-registration** so students can sign up. Required attribute: **email**.
4. Return URL: your Amplify URL **with a `/` at the end**, for example `https://main.d1a2b3c4d5e6f7.amplifyapp.com/`.
5. Click **Create user directory**. 📸

**Configure the app client**
1. Open your user pool and go to **Applications → App clients → `campus-kit-web` → Login pages → Edit**.
2. Set these values:
   - Allowed callback URLs: `https://main.d1a2b3c4d5e6f7.amplifyapp.com/`
   - Allowed sign-out URLs: the same URL
   - OAuth 2.0 grant types: **Authorization code grant**
   - OpenID Connect scopes: **OpenID**, **Email**, **Profile**
3. Click **Save**. 📸
4. Check that the app client has **no client secret**. An SPA must not hold secrets.

**Copy three values** (you need them in Steps 9 and 11):

| Value | Where to find it | Example |
|---|---|---|
| User pool ID | User pool **Overview** | `eu-west-2_AbC123xYz` |
| Client ID | **App clients → campus-kit-web** | `1abc2defgh3ijk4lmnop5qrst` |
| Cognito domain | **Branding → Domain** | `https://eu-west-2abc123.auth.eu-west-2.amazoncognito.com` |

Put the **User pool ID** and **Client ID** into `scripts/ec2-user-data.sh` (`COGNITO_POOL_ID`, `COGNITO_CLIENT_ID`).

**Create the Staff group and users**
1. Go to **User management → Groups → Create group**. Name it exactly `Staff`. 📸
2. Go to **User management → Users → Create user**. Create a staff user with your email (send an invitation, or set a password). Open the user and click **Add user to group → Staff**.
3. Create a second user as a **student** and do **not** add them to any group. Students can also use **Sign up** on the login page.
4. **Recommended (security evidence):** go to **Authentication → Sign-in** and set **Multi-factor authentication** to *Optional*, with authenticator apps. Also review the **password policy**. 📸

> Passwords are typed only on **Cognito's** page. The app never sees or stores them. The app receives a signed **ID token** that expires after 1 hour.

---

## Step 4: DynamoDB (database)

**Table 1: EquipmentLoans**
1. Go to **DynamoDB → Tables → Create table**. Name: `EquipmentLoans`. Partition key: `id` (String).
2. Table settings: **Customize settings**. Capacity: **On-demand**. Encryption: default, or **AWS managed key**.
3. Click **Create table**.
4. On the **Backups** tab, turn on **Point-in-time recovery**. 📸
5. On the **Exports and streams** tab, turn on the **DynamoDB stream** with **New and old images**. 📸

**Table 2: LoanAudit**
1. Click **Create table**. Name: `LoanAudit`. Partition key: `auditId` (String). On-demand capacity.
2. Under **Additional settings → Time to Live (TTL)**, turn it on with the attribute `expiresAt`. 📸

---

## Step 5: IAM roles for EC2 and Lambda (least privilege)

**Role for EC2**
1. Go to **IAM → Policies → Create policy → JSON**. Paste `iam/ec2-app-policy.json` (with your account ID). Name it `CampusKitEC2Policy`.
2. Go to **IAM → Roles → Create role → AWS service → EC2**. Attach `CampusKitEC2Policy` and **AmazonSSMManagedInstanceCore**.
3. Name the role `CampusKitEC2Role`. 📸

**Role for Lambda**
1. Create a policy from `iam/lambda-audit-policy.json` named `CampusKitLambdaPolicy`.
2. Go to **IAM → Roles → Create role → AWS service → Lambda**. Attach `CampusKitLambdaPolicy`.
3. Name the role `CampusKitLambdaRole`. 📸

> **Two kinds of identity in this project:** IAM controls *people and services inside AWS* (you, EC2, Lambda). Cognito controls *users of the app* (staff and students). No access keys exist anywhere in the code.

---

## Step 6: Lambda (event-driven audit log)

1. Go to **Lambda → Create function**. Name: `loan-audit-logger`. Runtime: **Node.js 20.x**. Role: **existing role `CampusKitLambdaRole`**.
2. Replace the sample code with **`index.mjs`** from `lambda/index.mjs` and click **Deploy**.
3. Go to **Configuration → Environment variables** and add `AUDIT_TABLE` = `LoanAudit`.
4. Click **Add trigger → DynamoDB**. Table: `EquipmentLoans`. Batch size: 10. Starting position: **Latest**. 📸

---

## Step 7: Security groups (network)

| Name | Inbound rule | Purpose |
|---|---|---|
| `alb-sg` | HTTP 80 from `0.0.0.0/0` (locked down in Step 13) | Load balancer |
| `app-sg` | Custom TCP **3000** from **source = `alb-sg`** | EC2 instances |

> There is no SSH port. EC2 can only be reached through the load balancer. 📸

---

## Step 8: Target group and Application Load Balancer

1. Go to **EC2 → Target Groups → Create**. Type: **Instances**. Name: `campuskit-tg`. HTTP port **3000**. Health check path: `/health`. Click **Create** without registering targets.
2. Go to **EC2 → Load Balancers → Create → Application Load Balancer**. Name: `campuskit-alb`. Scheme: **Internet-facing**. Choose **2+ Availability Zones** and security group `alb-sg`. Listener: HTTP 80 → `campuskit-tg`. 📸

---

## Step 9: EC2 launch template and Auto Scaling group

Check that all **four** values at the top of `scripts/ec2-user-data.sh` are filled in: `REPO_URL`, `AMPLIFY_URL`, `COGNITO_POOL_ID` and `COGNITO_CLIENT_ID`. Also change the region if you aren't using `eu-west-2`.

**Launch template** `campuskit-template`
- AMI: **Amazon Linux 2023**. Type: **t3.micro**. Key pair: **Don't include**. Security group: `app-sg`.
- Advanced details: IAM instance profile `CampusKitEC2Role`. Metadata **V2 only**. **User data**: paste `scripts/ec2-user-data.sh`. 📸

**Auto Scaling group** `campuskit-asg`
- Use the same subnets as the load balancer. **Attach to existing load balancer → `campuskit-tg`**. Turn on **ELB health checks**.
- Desired **2**, Min **1**, Max **3**. Target tracking: CPU **50%**. 📸

After 3–5 minutes, both targets in `campuskit-tg` should be **healthy**. 📸 Test it: `http://<alb-dns-name>/health` returns `{"status":"ok"}`.

> The app **refuses to start** if the Cognito IDs are missing. This stops it from ever running on AWS without login protection.

---

## Step 10: CloudFront (HTTPS for the API)

1. Go to **CloudFront → Create distribution**. Origin: your **load balancer**, protocol **HTTP only**.
2. Default behavior:
   - **Redirect HTTP to HTTPS**
   - Allowed methods: **GET, HEAD, OPTIONS, PUT, POST, PATCH, DELETE**
   - Cache policy: **CachingDisabled**
   - Origin request policy: **AllViewerExceptHostHeader** (this passes the `Authorization` and `Origin` headers through)
3. WAF: **Do not enable**. Mention it as an improvement in your report.
4. Wait for **Deployed**, then copy the domain, for example `https://d1234abcd.cloudfront.net`.
5. Test: `https://d1234abcd.cloudfront.net/api/loans` should return `{"error":"Please log in."}`. That proves the API is protected. 📸

---

## Step 11: Connect Amplify to the API and Cognito

1. Go to **Amplify → campus-kit-loans → Hosting → Environment variables → Manage variables** and add:

   | Variable | Value |
   |---|---|
   | `API_BASE_URL` | `https://d1234abcd.cloudfront.net` |
   | `COGNITO_DOMAIN` | `https://eu-west-2abc123.auth.eu-west-2.amazoncognito.com` |
   | `COGNITO_CLIENT_ID` | `1abc2defgh3ijk4lmnop5qrst` |

2. Click **Save**. Then go to the **main** branch and click **Redeploy this version**. 📸
3. Open the Amplify URL. You'll see **Log in with Amazon Cognito**. 📸

---

## Step 12: Test the deployed app (Task 3)

**As staff**
1. Log in with your **staff** user. The header shows your email and a **Staff** badge. 📸
2. Create a loan (Create), see it in **All loans** (Read), **Edit** it and **Mark returned** (Update), then **Delete** it. Take a 📸 at each step.
3. The **Recent activity** panel shows the Lambda audit entries. 📸

**As a student**
1. Log out, then log in with the **student** user. The header shows a **Student** badge.
2. You see **My loans** only. You get a **Request equipment** form with your email filled in and locked. There are no Edit or Delete buttons and no activity log. 📸
3. Request a loan. Then log back in as staff: the request appears in **All loans**. 📸

**Behind the scenes**
- **DynamoDB → Explore items → EquipmentLoans / LoanAudit** 📸
- **Lambda → Monitor → View CloudWatch logs** shows lines like `Logged INSERT for loan …` 📸
- **Cognito → Users** shows your users and the `Staff` group 📸
- Refresh the page a few times. The footer `Served by: ip-172-…` changes between the two EC2 instances. 📸

**Automated test** (CRUD + security checks)
1. Logged in as **staff** on the Amplify site, press **F12 → Console** and run `sessionStorage.getItem('idToken')`. Copy the long value (without the quotes).
2. In PowerShell, in the `app` folder:
   ```powershell
   $env:STAFF_TOKEN = "paste-the-staff-token-here"
   ```
   ```powershell
   node test/crud-test.js https://d1234abcd.cloudfront.net
   ```
3. Optional: log in as the **student**, copy that token into `$env:STUDENT_TOKEN`, and run the test again. It adds the role checks: a student cannot delete, cannot see other students' loans and cannot see the audit log. 📸

> Tokens expire after 1 hour. Treat them like a password: don't paste them into your report or into GitHub.

**Optional fault-tolerance test:** terminate one EC2 instance. The app keeps working, and Auto Scaling replaces it. 📸

---

## Step 13: Lock the load balancer down

1. Go to **EC2 → Security Groups → `alb-sg` → Edit inbound rules**. Delete the `0.0.0.0/0` rule.
2. Add HTTP 80 from the prefix list **`com.amazonaws.global.cloudfront.origin-facing`**. Save. 📸

---

## Step 14: Monitoring

- **Amplify → Monitoring:** web page requests and errors.
- **Cognito → User pool → Overview / Users:** sign-ins and users.
- **CloudWatch → Metrics:** EC2 CPU, ALB `RequestCount` and `HealthyHostCount`, Lambda `Invocations` and `Errors`.
- **Optional alarm:** ALB `HealthyHostCount < 1` → email. 📸
- **App logs:** **EC2 → instance → Connect → Session Manager**, then run `sudo journalctl -u campus-kit -n 50`.

---

## Updating the app later (automated deployment)

| What changed | What to do |
|---|---|
| Web page (`app/public/…`) | **Push to GitHub.** Amplify rebuilds automatically (CI/CD) 📸 |
| API (`app/*.js`) | Push to GitHub, then go to **EC2 → Auto Scaling Groups → campuskit-asg → Instance refresh** |
| Lambda | Paste the new code into the Lambda console and click **Deploy** |

---

## Troubleshooting

| Problem | Check |
|---|---|
| Cognito page says **redirect_mismatch** | The callback URL in Cognito must be **exactly** your Amplify URL **with a `/` at the end** |
| Cognito page says **login pages unavailable** | Go to **Branding → Managed login** and create a style for the app client |
| After login it says **"Login failed"** | Is `COGNITO_CLIENT_ID` correct in Amplify? Is **Authorization code grant** ticked? Does the app client have **no secret**? |
| Logged in, but every request says **"log in again"** | The User pool ID and Client ID in the EC2 user data must match Cognito. Check `sudo journalctl -u campus-kit` |
| Logged in as staff but the badge says **Student** | Is the user in a group named exactly `Staff`? Log out and log back in after adding them |
| Amplify shows **"Server not reachable"** | Is `API_BASE_URL` set, and did you redeploy? Open `<amplify-url>/config.js` to check |
| **CORS error** in the browser console (F12) | `AMPLIFY_URL` in the user data must match exactly (`https://`, no `/` at the end). Is the CloudFront origin request policy **AllViewerExceptHostHeader**? After fixing, create a new launch template version and run an **Instance refresh** |
| Targets **unhealthy** | Check that `app-sg` allows port 3000 from `alb-sg`. With Session Manager, read `sudo cat /var/log/cloud-init-output.log`. The app also stops if the Cognito IDs are missing |
| Error 500 when loading data | Is the EC2 role attached? Is the account ID right in the policy? Is the region `eu-west-2`? |
| Recent activity stays empty | Is the DynamoDB stream on? Is the Lambda trigger enabled? Check the Lambda logs |

---

## Clean up when you finish (to avoid charges)

Delete these in this order:

1. Amplify app
2. CloudFront distribution (disable it first)
3. Auto Scaling group
4. Load balancer
5. Target group
6. Launch template
7. Lambda function
8. DynamoDB tables
9. Cognito user pool
10. IAM roles and policies
11. Security groups

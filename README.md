# Campus Kit Loans: Cloud-Native App on AWS

A simple app for lending campus equipment (laptops, cameras, tripods, VR headsets and more), built for SWE 5308, Assignment 2. Users log in with **Amazon Cognito**. **Staff** can create, view, update and delete all loans, mark kit as returned, and see overdue items. **Students** can only see and request their own loans. The data is stored in **DynamoDB**. A **Lambda** function records every change in an audit log.

## Architecture

```mermaid
flowchart LR
    GH[GitHub repo] -->|auto build on push| AMP
    U[User's browser] -->|1. loads web page| AMP[AWS Amplify Hosting<br/>HTML / CSS / JS]
    U -->|2. log in| COG[Amazon Cognito<br/>login + Staff group]
    COG -->|ID token| U
    U -->|3. API calls + token, HTTPS| CF[Amazon CloudFront<br/>HTTPS for the API]
    CF -->|HTTP| ALB[Application Load Balancer]
    ALB --> EC2a[EC2 instance A<br/>Node.js app]
    ALB --> EC2b[EC2 instance B<br/>Node.js app]
    EC2a -. verifies token .-> COG
    EC2a -->|IAM role| DDB[(DynamoDB<br/>EquipmentLoans)]
    EC2b -->|IAM role| DDB
    DDB -->|DynamoDB Stream| L[AWS Lambda<br/>loan-audit-logger]
    L -->|IAM role| AUD[(DynamoDB<br/>LoanAudit)]
    EC2a -. reads activity .-> AUD
    L --> CW[CloudWatch Logs]
```

**Request flow:** the browser loads the web page from Amplify. The user logs in on the Cognito page and comes back with a signed ID token. The page then calls the API through CloudFront, sending the token with each request. The API checks the token and the user's role. CloudFront forwards the request to the Load Balancer, which sends it to a healthy EC2 instance. The app on EC2 reads or writes the `EquipmentLoans` table. Each change goes into the DynamoDB Stream, which triggers Lambda. Lambda then writes a row to the `LoanAudit` table.

## What each AWS service does

| Service | Role in this app | Why it was chosen |
|---|---|---|
| **Amplify Hosting** | Hosts the web page and rebuilds it automatically on every GitHub push | Managed static hosting with HTTPS and CI/CD built in. No server needed for the front end |
| **EC2** | Runs the Node.js web server (API and web pages) | Full control of the server. Easy to explain and compare with a private-cloud VM (VMware or OpenStack) |
| **Application Load Balancer** | Shares traffic across 2 EC2 instances and checks `/health` | If one instance fails the app stays up. Needed for scaling (for example, a rush at the start of term) |
| **Auto Scaling group** | Keeps 2 instances running and replaces unhealthy ones | Elasticity and self-healing |
| **DynamoDB** | Stores loans and the audit log | Serverless NoSQL with no server to manage. Encrypted by default. Pay per request |
| **Lambda** | Runs on every loan change and writes the audit log | Event-driven. Costs nothing when idle. Separate from the web server |
| **CloudFront** | HTTPS entry point for the API, in front of the load balancer | Free HTTPS (browsers block an HTTPS page from calling an HTTP API), edge network, hides the load balancer |
| **Cognito** | Login for app users. The `Staff` group gives full access, everyone else is a student | Managed sign-up, sign-in, password policy and MFA. The app never handles passwords |
| **IAM** | MFA-protected admin login to the AWS console, plus least-privilege roles for EC2 and Lambda | No access keys in code. Each part can only do its own job |
| **CloudWatch** | Lambda logs, EC2 and ALB metrics | Monitoring and troubleshooting |

## Data stored for each loan

`id`, `studentName`, `studentId`, `email`, `equipment`, `borrowDate`, `returnDate`, `status` (On loan / Returned), `notes`, `createdAt`, `updatedAt`.

A loan shows as **Overdue** when its status is still "On loan" and the return date has passed.

## Project structure

```
amplify.yml            Amplify build settings (hosts app/public, writes the API and Cognito settings)
app/
  server.js            Express REST API (CRUD) that runs on EC2
  auth.js              Checks the Cognito login token and the Staff role
  db.js                DynamoDB access (or in-memory when run locally)
  public/              Web page hosted on Amplify (index.html, style.css, app.js, config.js)
  test/crud-test.js    Automated CRUD and security test for evidence (Task 3)
lambda/
  index.mjs            Lambda audit logger (triggered by the DynamoDB Stream)
iam/
  ec2-app-policy.json        Least-privilege policy for the EC2 role
  lambda-audit-policy.json   Least-privilege policy for the Lambda role
scripts/
  ec2-user-data.sh     Automatic EC2 setup (installs and starts the app)
DEPLOY-GUIDE.md        Step-by-step AWS Console instructions
```

## API

| Method | URL | Staff | Student |
|---|---|---|---|
| GET | `/api/me` | Who is logged in | Who is logged in |
| GET | `/api/loans` | All loans | Own loans only |
| GET | `/api/loans/:id` | Any loan | Own loan only |
| POST | `/api/loans` | Create for anyone | Request for themselves |
| PUT | `/api/loans/:id` | Update | 403 Forbidden |
| DELETE | `/api/loans/:id` | Delete | 403 Forbidden |
| GET | `/api/activity` | Audit log (written by Lambda) | 403 Forbidden |
| GET | `/health`, `/api/info` | Public | Public |

Every `/api` route except `/api/info` needs a valid Cognito token. Without one, the API returns 401.

## Run it locally (no AWS needed)

```powershell
cd app
npm install
npm start
```

Open http://localhost:3000. Locally the same server serves both the page and the API, and the data is kept in memory. Because Cognito isn't set up locally, a **local test login** lets you choose Staff or Student. The app refuses to use this test login when it runs against DynamoDB. On AWS the app uses DynamoDB automatically, because the `LOANS_TABLE` variable is set.

Run the CRUD test from a second terminal:

```powershell
cd app
npm test
```

## Security summary

- **User login (Cognito).** Passwords are typed only on Cognito's page. The API verifies the token's signature, expiry and app client on every request. Roles come from the Cognito `Staff` group (role-based access control).
- **AWS console login (IAM).** An IAM admin user with MFA is used instead of the root account.
- **No credentials in code.** EC2 and Lambda get temporary credentials from IAM roles.
- **Least privilege.** EC2 can only do CRUD on `EquipmentLoans` and read `LoanAudit`. Lambda can only read the stream and write to `LoanAudit`.
- **CORS.** The API only accepts browser calls from the Amplify domain (`ALLOWED_ORIGIN`).
- **Encryption.** HTTPS on Amplify and CloudFront. DynamoDB is encrypted at rest.
- **Network.** EC2 accepts traffic only from the load balancer's security group. The load balancer accepts traffic only from CloudFront. No SSH port is open (use Session Manager instead).
- **Backup.** DynamoDB Point-in-Time Recovery (35 days).
- **Input validation** on the server, for example checking the student ID format and that the return date is not before the borrow date. The browser shows data with `textContent`, which blocks script injection.
- **Privacy (student data).** The audit log does not store email addresses or student IDs, and entries are deleted automatically after 90 days (DynamoDB TTL).

#!/bin/bash
# EC2 "User data" script - runs automatically the first time the instance starts.
# Paste this into: EC2 > Launch template > Advanced details > User data.
# It installs Node.js, downloads the app, and runs it as a service on port 3000.
#
# >>> CHANGE these four values <<<
#   REPO_URL           = your GitHub repository
#   AMPLIFY_URL        = your Amplify app address (Amplify > your app > Domain), no "/" at the end
#   COGNITO_POOL_ID    = Cognito > User pools > your pool > "User pool ID"
#   COGNITO_CLIENT_ID  = Cognito > your pool > App clients > "Client ID"
# None of these are secrets (no passwords or keys).

set -e
export HOME=/root   # npm needs HOME; user data runs without one
REPO_URL="https://github.com/YOUR-USERNAME/YOUR-REPO.git"
AMPLIFY_URL="https://main.dXXXXXXXXXXXX.amplifyapp.com"
COGNITO_POOL_ID="eu-west-2_XXXXXXXXX"
COGNITO_CLIENT_ID="XXXXXXXXXXXXXXXXXXXXXXXXXX"

dnf update -y
dnf install -y nodejs git

# Download the app
git clone "$REPO_URL" /opt/campus-kit
cd /opt/campus-kit/app
npm install --omit=dev

# Run the app as a system service (restarts automatically if it crashes or the VM reboots).
# No AWS keys here: the SDK gets temporary credentials from the EC2 IAM role.
cat > /etc/systemd/system/campus-kit.service <<EOF
[Unit]
Description=Campus Kit Loans
After=network.target

[Service]
WorkingDirectory=/opt/campus-kit/app
ExecStart=/usr/bin/node server.js
Restart=always
User=ec2-user
Environment=PORT=3000
Environment=AWS_REGION=eu-west-2
Environment=LOANS_TABLE=EquipmentLoans
Environment=AUDIT_TABLE=LoanAudit
Environment=ALLOWED_ORIGIN=$AMPLIFY_URL
Environment=COGNITO_USER_POOL_ID=$COGNITO_POOL_ID
Environment=COGNITO_CLIENT_ID=$COGNITO_CLIENT_ID

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable --now campus-kit
